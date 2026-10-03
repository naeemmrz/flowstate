//! Thin Tauri transport over `flowstate-core`. Heavy work stays native; the webview only renders.

#[tauri::command]
fn engine_version() -> String {
    flowstate_core::ENGINE_VERSION.to_string()
}

#[tauri::command]
fn hello(name: String) -> String {
    flowstate_core::hello(&name)
}

#[tauri::command]
fn summarize_fcs(bytes: Vec<u8>) -> Result<flowstate_core::FcsSummary, String> {
    flowstate_core::summarize_fcs(&bytes).map_err(|e| e.to_string())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            engine_version,
            hello,
            summarize_fcs
        ])
        .run(tauri::generate_context!())
        .expect("error while running FlowState");
}
