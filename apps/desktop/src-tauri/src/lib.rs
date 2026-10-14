//! Thin Tauri transport over `flowstate-core`. Heavy work stays native; the webview only renders.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use flowstate_core::rpc::Session;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{Emitter, Manager};

struct Engine(Mutex<Session>);

#[tauri::command]
fn engine_version() -> String {
    flowstate_core::ENGINE_VERSION.to_string()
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
async fn rpc(state: tauri::State<'_, Engine>, request: Request<'_>) -> Result<Response, String> {
    let method = request
        .headers()
        .get("x-method")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing x-method header")?
        .to_string();
    let InvokeBody::Raw(body) = request.body() else {
        return Err("expected a raw body".into());
    };
    let (json, bin) = unframe(body)?;
    let out = state
        .0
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
                let _ = app.emit("open-file", path);
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .manage(Engine(Mutex::new(Session::new())))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![engine_version, initial_file, rpc])
        .run(tauri::generate_context!())
        .expect("error while running FlowState");
}
