use std::cell::RefCell;

use flowstate_core::rpc::Session;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

thread_local! {
    static SESSION: RefCell<Session> = RefCell::new(Session::new());
}

#[wasm_bindgen]
pub fn engine_version() -> String {
    flowstate_core::ENGINE_VERSION.to_string()
}

/// Result of one engine call: a JSON document plus an optional binary payload.
#[wasm_bindgen]
pub struct RpcResult {
    json: String,
    bin: Vec<u8>,
}

#[wasm_bindgen]
impl RpcResult {
    #[wasm_bindgen(getter)]
    pub fn json(&self) -> String {
        self.json.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn bin(&self) -> Vec<u8> {
        self.bin.clone()
    }
}

/// The single engine entry point; see docs/engineering/engine-api.md.
#[wasm_bindgen]
pub fn rpc(method: &str, json: &str, bin: &[u8]) -> Result<RpcResult, JsError> {
    SESSION.with(|s| {
        let mut s = s
            .try_borrow_mut()
            .map_err(|_| JsError::new("engine is busy (re-entrant call)"))?;
        s.call(method, json, bin)
            .map(|o| RpcResult {
                json: o.json,
                bin: o.bin,
            })
            .map_err(|e| JsError::new(&e.to_string()))
    })
}
