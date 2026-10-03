use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen]
pub fn engine_version() -> String {
    flowstate_core::ENGINE_VERSION.to_string()
}

#[wasm_bindgen]
pub fn hello(name: &str) -> String {
    flowstate_core::hello(name)
}

/// Parse HEADER + TEXT of an FCS file and return a JS object summary.
#[wasm_bindgen]
pub fn summarize_fcs(bytes: &[u8]) -> Result<JsValue, JsError> {
    let s = flowstate_core::summarize_fcs(bytes).map_err(|e| JsError::new(&e.to_string()))?;
    serde_wasm_bindgen::to_value(&s).map_err(|e| JsError::new(&e.to_string()))
}
