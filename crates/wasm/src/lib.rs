use std::cell::{Cell, RefCell};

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

/// Result of one engine call: a JSON document plus an optional binary payload. Each part is
/// handed over once (moved out, not copied: a payload can be most of the heap).
#[wasm_bindgen]
pub struct RpcResult {
    json: Cell<String>,
    bin: Cell<Vec<u8>>,
}

impl RpcResult {
    fn new(json: String, bin: Vec<u8>) -> Self {
        Self {
            json: Cell::new(json),
            bin: Cell::new(bin),
        }
    }
}

#[wasm_bindgen]
impl RpcResult {
    #[wasm_bindgen(getter)]
    pub fn json(&self) -> String {
        self.json.take()
    }
    #[wasm_bindgen(getter)]
    pub fn bin(&self) -> Vec<u8> {
        self.bin.take()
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
            .map(|o| RpcResult::new(o.json, o.bin))
            .map_err(|e| JsError::new(&e.to_string()))
    })
}

/// Stateless analysis fit for a dedicated worker (see `flowstate_core::runjob`). `progress` receives
/// the fraction done (throttled); the caller cancels by terminating the worker.
#[wasm_bindgen]
pub fn analysis_fit(
    json: &str,
    bin: &[u8],
    progress: &js_sys::Function,
) -> Result<RpcResult, JsError> {
    let mut last = -1.0f32;
    let mut report = |p: f32| {
        if p - last >= 0.002 || p >= 1.0 {
            last = p;
            let _ = progress.call1(&JsValue::NULL, &JsValue::from_f64(p as f64));
        }
        true
    };
    flowstate_core::runjob::fit_rpc(json, bin, &mut report)
        .map(|o| RpcResult::new(o.json, o.bin))
        .map_err(|e| JsError::new(&e.to_string()))
}
