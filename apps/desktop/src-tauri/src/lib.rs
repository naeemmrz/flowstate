//! Thin Tauri transport over `flowstate-core`. Heavy work stays native; the webview only renders.

use std::any::Any;
use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use flowstate_core::rpc::{RpcOut, Session};
use tauri::ipc::{Channel, InvokeBody, JavaScriptChannelId, Request, Response};
use tauri::{Emitter, Manager};

// An engine panic must fail one call, not close the app: optimised desktop builds use the
// `desktop` profile (panic = "unwind", see the workspace Cargo.toml). `release` aborts on panic
// because the wasm build needs it, and nothing could be caught here.
#[cfg(all(panic = "abort", not(debug_assertions)))]
compile_error!(
    "the desktop app must unwind on panic: build it with `tauri build ... -- --profile desktop`"
);

/// Error prefixes the webview recognises (packages/engine/src/tauri-engine.ts): the call panicked
/// (the tab's engine state was dropped), or it found the state broken by a panic in another call.
const PANICKED: &str = "engine panic: ";
const RESTARTED: &str = "engine restarted: ";

fn panic_text(p: &(dyn Any + Send)) -> String {
    p.downcast_ref::<&str>()
        .map(|s| s.to_string())
        .or_else(|| p.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "unknown panic".into())
}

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
    /// Forget a session a panic left unusable (unless it was already replaced by a fresh one).
    fn drop_broken(&self, name: &str, broken: &Arc<Mutex<Session>>) {
        if let Ok(mut map) = self.0.lock()
            && map.get(name).is_some_and(|s| Arc::ptr_eq(s, broken))
        {
            map.remove(name);
        }
    }
}

/// Cancel flags of the analysis fits running now, by the run id the webview gave (`x-run`).
#[derive(Default)]
struct Fits(Mutex<HashMap<String, Arc<AtomicBool>>>);

impl Fits {
    fn flag(&self, run: &str) -> Arc<AtomicBool> {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(run.to_string()).or_default().clone()
    }
    fn remove(&self, run: &str) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).remove(run);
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
    let called = catch_unwind(AssertUnwindSafe(|| {
        // poisoned: a panic in another call broke this session while this one waited for it
        let mut s = engine.lock().map_err(|_| None)?;
        s.call(&method, json, bin).map_err(|e| Some(e.to_string()))
    }));
    match called {
        Ok(Ok(out)) => Ok(Response::new(framed(out))),
        Ok(Err(Some(e))) => Err(e),
        Ok(Err(None)) => {
            state.drop_broken(&session, &engine);
            Err(format!("{RESTARTED}{method}"))
        }
        // the session may be half-changed: drop it, as the web drops its trapped worker
        Err(p) => {
            state.drop_broken(&session, &engine);
            Err(format!("{PANICKED}{method}: {}", panic_text(p.as_ref())))
        }
    }
}

fn framed(out: RpcOut) -> Vec<u8> {
    let mut framed = Vec::with_capacity(4 + out.json.len() + out.bin.len());
    framed.extend_from_slice(&(out.json.len() as u32).to_le_bytes());
    framed.extend_from_slice(out.json.as_bytes());
    framed.extend_from_slice(&out.bin);
    framed
}

fn header(request: &Request<'_>, name: &str) -> Result<String, String> {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .ok_or_else(|| format!("missing {name} header"))
}

/// Stateless analysis fit (`flowstate_core::runjob::fit_rpc`, the code the web's analysis worker
/// runs), on a thread of its own and outside any session, so the tab keeps drawing during a run.
/// Body: the `analysis_prepare` features, framed like `rpc`. `x-run` names the run for
/// `analysis_cancel`; progress (fraction done) streams over the channel in `x-channel`.
#[tauri::command]
async fn analysis_fit(
    webview: tauri::Webview,
    fits: tauri::State<'_, Fits>,
    request: Request<'_>,
) -> Result<Response, String> {
    let run = header(&request, "x-run")?;
    let channel: Channel<f32> = JavaScriptChannelId::from_str(&header(&request, "x-channel")?)
        .map_err(|e| e.to_string())?
        .channel_on(webview);
    let InvokeBody::Raw(body) = request.body() else {
        return Err("expected a raw body".into());
    };
    // the request is borrowed and the fit runs off this task: it needs its own copy
    let body = body.clone();
    let cancel = fits.flag(&run);
    let fitted = tauri::async_runtime::spawn_blocking(move || {
        let (json, bin) = unframe(&body)?;
        // same throttle as the web's `analysis_fit`; returning false stops the fit
        let mut last = -1.0f32;
        let mut report = |p: f32| {
            if cancel.load(Ordering::Relaxed) {
                return false;
            }
            if p - last >= 0.002 || p >= 1.0 {
                last = p;
                let _ = channel.send(p);
            }
            true
        };
        // stateless: a panic leaves nothing broken behind, the run just fails
        match catch_unwind(AssertUnwindSafe(|| {
            flowstate_core::runjob::fit_rpc(json, bin, &mut report)
        })) {
            Ok(r) => r.map(framed).map_err(|e| e.to_string()),
            Err(p) => Err(format!(
                "{PANICKED}analysis_fit: {}",
                panic_text(p.as_ref())
            )),
        }
    })
    .await;
    fits.remove(&run);
    let out = fitted.map_err(|e| format!("{PANICKED}analysis_fit: {e}"))??;
    Ok(Response::new(out))
}

/// Stop a running `analysis_fit` at its next progress check. A cancel that arrives before its fit
/// leaves the flag set, so that fit stops at its first check.
#[tauri::command]
fn analysis_cancel(fits: tauri::State<'_, Fits>, run: String) {
    fits.flag(&run).store(true, Ordering::Relaxed);
}

/// This program, which is also the bridge (`--mcp`).
fn own_path() -> Result<std::path::PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // an AppImage runs from a temporary mount; its own file is what stays
    Ok(std::env::var_os("APPIMAGE").map_or(exe, Into::into))
}

/// What the settings page needs to connect Claude: the connection code, the path of this program,
/// and which Claude programs are here and have FlowState already.
#[tauri::command(async)]
fn claude_setup() -> Result<serde_json::Value, String> {
    let exe = own_path()?;
    Ok(serde_json::json!({
        "code": flowstate_mcp::auth::connection_code()?,
        "exe": exe.to_string_lossy(),
        "clients": flowstate_mcp::clients::status(&exe),
    }))
}

/// Add FlowState to Claude Desktop or Claude Code, or take it out again.
#[tauri::command(async)]
fn claude_add(client: String, add: bool) -> Result<serde_json::Value, String> {
    let exe = own_path()?;
    flowstate_mcp::clients::set(&client, add, &exe, &["--mcp"])?;
    Ok(flowstate_mcp::clients::status(&exe))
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
        .manage(Fits::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            analysis_cancel,
            analysis_fit,
            claude_add,
            claude_setup,
            close_session,
            engine_version,
            initial_file,
            rpc,
            resource_usage
        ])
        .run(tauri::generate_context!())
        .expect("error while running FlowState");
}
