//! Thin Tauri transport over `flowstate-core`. Heavy work stays native; the webview only renders.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use flowstate_core::rpc::Session;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{Emitter, Manager};

/// Engine state per page: each of FlowState's tabs names its own session (`x-session`), so tabs
/// never share samples and one tab's long run doesn't hold up another's plots.
#[derive(Default)]
struct Engines(Mutex<HashMap<String, Arc<Mutex<Session>>>>);

impl Engines {
    fn session(&self, name: &str) -> Result<Arc<Mutex<Session>>, String> {
        let mut map = self
            .0
            .lock()
            .map_err(|_| "engine lock poisoned".to_string())?;
        Ok(map
            .entry(name.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(Session::new())))
            .clone())
    }
}

/// A tab was closed: drop its samples and runs.
#[tauri::command]
fn close_session(state: tauri::State<'_, Engines>, session: String) {
    if let Ok(mut map) = state.0.lock() {
        map.remove(&session);
    }
}

#[tauri::command]
fn engine_version() -> String {
    flowstate_core::ENGINE_VERSION.to_string()
}

/// Memory and CPU use of this app and the computer, for the status bar.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Resources {
    /// Resident memory of this process, bytes.
    app_bytes: u64,
    /// Total and available memory of the computer, bytes.
    total_bytes: u64,
    available_bytes: u64,
    /// CPU use of this process, percent of the whole computer (0 to 100).
    app_cpu: f32,
    /// CPU use of the whole computer, percent.
    system_cpu: f32,
}

#[tauri::command]
async fn resource_usage() -> Resources {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    static SYS: Mutex<Option<System>> = Mutex::new(None);
    let mut guard = SYS.lock().unwrap_or_else(|e| e.into_inner());
    let sys = guard.get_or_insert_with(System::new);
    sys.refresh_memory();
    sys.refresh_cpu_usage();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_cpu().with_memory(),
    );
    let cores = sys.cpus().len().max(1) as f32;
    // This process and everything it started: the window (WebView2 and WebKit run as child processes).
    let me = sysinfo::get_current_pid().ok();
    let mut mine: Vec<Pid> = me.into_iter().collect();
    let mut i = 0;
    while i < mine.len() {
        let parent = mine[i];
        for (pid, p) in sys.processes() {
            if p.parent() == Some(parent) && !mine.contains(pid) {
                mine.push(*pid);
            }
        }
        i += 1;
    }
    let (app_bytes, cpu) = mine
        .iter()
        .filter_map(|p| sys.process(*p))
        .fold((0u64, 0f32), |(m, c), p| {
            (m + p.memory(), c + p.cpu_usage())
        });
    Resources {
        app_bytes,
        total_bytes: sys.total_memory(),
        available_bytes: sys.available_memory(),
        app_cpu: (cpu / cores).min(100.0),
        system_cpu: sys.global_cpu_usage(),
    }
}

/// The first `.flowstate` path among command-line arguments (double-clicked project file).
fn project_arg(args: &[String]) -> Option<String> {
    args.iter()
        .skip(1)
        .find(|a| a.to_lowercase().ends_with(".flowstate"))
        .cloned()
}

/// The project file the app was launched with; handed out once so a reload doesn't reopen it.
#[tauri::command]
fn initial_file() -> Option<String> {
    static TAKEN: AtomicBool = AtomicBool::new(false);
    if TAKEN.swap(true, Ordering::SeqCst) {
        return None;
    }
    project_arg(&std::env::args().collect::<Vec<_>>())
}

/// Request body frame: u32le json length, json, binary. Response uses the same frame.
fn unframe(body: &[u8]) -> Result<(&str, &[u8]), String> {
    let head = body.get(..4).ok_or("short frame")?;
    let n = u32::from_le_bytes([head[0], head[1], head[2], head[3]]) as usize;
    let json = body.get(4..4 + n).ok_or("truncated frame")?;
    let bin = body.get(4 + n..).unwrap_or(&[]);
    Ok((std::str::from_utf8(json).map_err(|e| e.to_string())?, bin))
}

#[tauri::command]
async fn rpc(state: tauri::State<'_, Engines>, request: Request<'_>) -> Result<Response, String> {
    let method = request
        .headers()
        .get("x-method")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing x-method header")?
        .to_string();
    let session = request
        .headers()
        .get("x-session")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("main")
        .to_string();
    let InvokeBody::Raw(body) = request.body() else {
        return Err("expected a raw body".into());
    };
    let (json, bin) = unframe(body)?;
    let engine = state.session(&session)?;
    let out = engine
        .lock()
        .map_err(|_| "engine lock poisoned".to_string())?
        .call(&method, json, bin)
        .map_err(|e| e.to_string())?;
    let mut framed = Vec::with_capacity(4 + out.json.len() + out.bin.len());
    framed.extend_from_slice(&(out.json.len() as u32).to_le_bytes());
    framed.extend_from_slice(out.json.as_bytes());
    framed.extend_from_slice(&out.bin);
    Ok(Response::new(framed))
}

pub fn run() {
    tauri::Builder::default()
        // Must be registered first: a second launch hands its file to this window and exits.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(path) = project_arg(&argv) {
                // only the first window opens files handed over by a second launch
                let _ = app.emit_to("main", "open-file", path);
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .manage(Engines::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            close_session,
            engine_version,
            initial_file,
            rpc,
            resource_usage
        ])
        .run(tauri::generate_context!())
        .expect("error while running FlowState");
}
