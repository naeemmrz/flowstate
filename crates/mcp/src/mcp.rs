//! MCP over stdio: the current revision (each request names its version, no handshake) and the
//! earlier ones that begin with `initialize`.

use std::collections::HashMap;
use std::io::Write;
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};

use crate::VERSION;
use crate::hub::{Event, Hub, error};

const MODERN: &str = "2026-07-28";
/// Revisions with an `initialize` handshake, newest first.
const LEGACY: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const META_VERSION: &str = "io.modelcontextprotocol/protocolVersion";

/// The tools, shared with the window (packages/ui/src/claude), which runs them.
const TOOLS: &str = include_str!("../tools.json");
const INSTRUCTIONS: &str = include_str!("../instructions.md");

/// Check a value against the parts of JSON Schema that tools.json uses.
fn check(schema: &Value, v: &Value, at: &str) -> Result<(), String> {
    let name = if at.is_empty() { "arguments" } else { at };
    let is = |t: &str| match t {
        "string" => v.is_string(),
        "number" => v.is_number(),
        "integer" => v.as_f64().is_some_and(|n| n.fract() == 0.0),
        "boolean" => v.is_boolean(),
        "array" => v.is_array(),
        "object" => v.is_object(),
        "null" => v.is_null(),
        _ => true,
    };
    let types: Vec<&str> = match &schema["type"] {
        Value::String(t) => vec![t],
        Value::Array(t) => t.iter().filter_map(Value::as_str).collect(),
        _ => vec![],
    };
    if !types.is_empty() && !types.iter().any(|t| is(t)) {
        return Err(format!("`{name}` must be of type {}", types.join(" or ")));
    }
    if let Some(all) = schema["enum"].as_array()
        && !all.contains(v)
    {
        return Err(format!("`{name}` must be one of {}", schema["enum"]));
    }
    if let Some(n) = v.as_f64() {
        if schema["minimum"].as_f64().is_some_and(|m| n < m) {
            return Err(format!("`{name}` must be at least {}", schema["minimum"]));
        }
        if schema["maximum"].as_f64().is_some_and(|m| n > m) {
            return Err(format!("`{name}` must be at most {}", schema["maximum"]));
        }
    }
    if let Some(items) = v.as_array() {
        let n = items.len() as u64;
        if schema["minItems"].as_u64().is_some_and(|m| n < m) {
            return Err(format!(
                "`{name}` needs at least {} items",
                schema["minItems"]
            ));
        }
        if schema["maxItems"].as_u64().is_some_and(|m| n > m) {
            return Err(format!(
                "`{name}` takes at most {} items",
                schema["maxItems"]
            ));
        }
        for (i, item) in items.iter().enumerate() {
            check(&schema["items"], item, &format!("{name}[{i}]"))?;
        }
    }
    if let Some(o) = v.as_object() {
        let inside = |k: &str| match at {
            "" => k.to_string(),
            _ => format!("{at}.{k}"),
        };
        for k in schema["required"].as_array().into_iter().flatten() {
            let k = k.as_str().unwrap_or_default();
            if !o.contains_key(k) {
                return Err(format!("`{}` is missing", inside(k)));
            }
        }
        for (k, item) in o {
            match (schema["properties"].get(k), &schema["additionalProperties"]) {
                (Some(s), _) => check(s, item, &inside(k))?,
                (None, Value::Bool(false)) => {
                    let known: Vec<&String> = schema["properties"]
                        .as_object()
                        .map(|p| p.keys().collect())
                        .unwrap_or_default();
                    return Err(format!(
                        "Unknown argument `{}`. Known: {known:?}",
                        inside(k)
                    ));
                }
                (None, s) => check(s, item, &inside(k))?,
            }
        }
    }
    Ok(())
}

pub struct Server {
    hub: Arc<Hub>,
    out: Mutex<Box<dyn Write + Send>>,
    tools: Value,
    /// Requests being run, by their JSON-RPC id (as text), with the call's number in the hub (None
    /// until it is sent).
    running: Mutex<HashMap<String, Option<u64>>>,
}

impl Server {
    pub fn new(hub: Arc<Hub>, out: Box<dyn Write + Send>) -> Self {
        Server {
            hub,
            out: Mutex::new(out),
            tools: serde_json::from_str(TOOLS).expect("tools.json is valid"),
            running: Mutex::default(),
        }
    }

    fn write(&self, v: &Value) {
        let mut out = self.out.lock().unwrap_or_else(|e| e.into_inner());
        // stdout is gone when Claude Code has quit; stdin ends the program then
        let _ = writeln!(out, "{v}").and_then(|()| out.flush());
    }

    fn reply(&self, id: &Value, modern: bool, mut result: Value) {
        if modern {
            result["resultType"] = json!("complete");
        }
        self.write(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }

    fn fail(&self, id: &Value, code: i64, message: &str, data: Option<Value>) {
        let mut e = json!({ "code": code, "message": message });
        if let Some(d) = data {
            e["data"] = d;
        }
        self.write(&json!({ "jsonrpc": "2.0", "id": id, "error": e }));
    }

    /// One line from the client.
    pub fn handle(self: Arc<Self>, line: &str) {
        let Ok(m) = serde_json::from_str::<Value>(line) else {
            return self.fail(&Value::Null, -32700, "Parse error", None);
        };
        let Some(method) = m["method"].as_str() else {
            // this server sends no requests, so a response is not for it
            if m.get("result").is_none() && m.get("error").is_none() {
                self.fail(&m["id"], -32600, "Invalid request", None);
            }
            return;
        };
        let params = &m["params"];
        let Some(id) = m.get("id").filter(|i| !i.is_null()).cloned() else {
            if method == "notifications/cancelled" {
                self.cancelled(&params["requestId"]);
            }
            return;
        };
        let version = params["_meta"][META_VERSION].as_str();
        let modern = version == Some(MODERN);
        if let Some(v) = version
            && !modern
            && !LEGACY.contains(&v)
        {
            let mut all = vec![MODERN];
            all.extend(LEGACY);
            let data = json!({ "supported": all, "requested": v });
            return self.fail(&id, -32022, "Unsupported protocol version", Some(data));
        }
        let info = json!({ "name": "flowstate", "title": "FlowState", "version": VERSION });
        match method {
            "server/discover" => {
                let mut all = vec![MODERN];
                all.extend(LEGACY);
                self.reply(
                    &id,
                    true,
                    json!({
                        "supportedVersions": all,
                        "capabilities": { "tools": {} },
                        "instructions": INSTRUCTIONS,
                        "ttlMs": 3_600_000,
                        "cacheScope": "public",
                        "_meta": { "io.modelcontextprotocol/serverInfo": info },
                    }),
                );
            }
            "initialize" => {
                let want = params["protocolVersion"].as_str().unwrap_or("");
                let v = LEGACY.iter().find(|v| **v == want).unwrap_or(&LEGACY[0]);
                self.reply(
                    &id,
                    false,
                    json!({
                        "protocolVersion": v,
                        "capabilities": { "tools": {} },
                        "serverInfo": info,
                        "instructions": INSTRUCTIONS,
                    }),
                );
            }
            "ping" => self.reply(&id, modern, json!({})),
            "tools/list" => {
                let mut r = json!({ "tools": self.tools });
                if modern {
                    r["ttlMs"] = json!(3_600_000);
                    r["cacheScope"] = json!("public");
                }
                self.reply(&id, modern, r);
            }
            "tools/call" => self.call(id, modern, params),
            _ => self.fail(&id, -32601, &format!("Unknown method: {method}"), None),
        }
    }

    fn call(self: Arc<Self>, id: Value, modern: bool, params: &Value) {
        let name = params["name"].as_str().unwrap_or("").to_string();
        let mut all = self.tools.as_array().into_iter().flatten();
        let Some(tool) = all.find(|t| t["name"] == name.as_str()) else {
            return self.fail(&id, -32602, &format!("Unknown tool: {name}"), None);
        };
        let mut args = match &params["arguments"] {
            Value::Null => json!({}),
            a => a.clone(),
        };
        if let Err(e) = check(&tool["inputSchema"], &args, "") {
            // as the tool's own answer, so the model reads it and corrects the call
            return self.reply(&id, modern, error(&e));
        }
        let project = args
            .as_object_mut()
            .and_then(|a| a.remove("project"))
            .and_then(|p| p.as_str().map(str::to_string));
        let token = params["_meta"]["progressToken"].clone();
        let key = id.to_string();
        self.running
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key.clone(), None);
        // waiting for a window must not hold up the next message (it may be a cancel)
        std::thread::spawn(move || {
            if name == "list_projects" {
                let r = match self.hub.list() {
                    Ok(v) => json!({ "content": [{ "type": "text", "text": v.to_string() }] }),
                    Err(e) => error(&e),
                };
                return self.finish(&key, &id, modern, r);
            }
            let (me, k, i) = (self.clone(), key.clone(), id.clone());
            let sink = Box::new(move |e: Event| match e {
                Event::Done(r) => me.finish(&k, &i, modern, r),
                Event::Progress { value, message } if !token.is_null() => me.write(&json!({
                    "jsonrpc": "2.0",
                    "method": "notifications/progress",
                    "params": {
                        "progressToken": token, "progress": value, "total": 1, "message": message
                    },
                })),
                Event::Progress { .. } => {}
            });
            match self.hub.call(&name, args, project.as_deref(), sink) {
                Ok(call) => {
                    let mut running = self.running.lock().unwrap_or_else(|e| e.into_inner());
                    match running.get_mut(&key) {
                        Some(c) => *c = Some(call),
                        // answered already, or cancelled while it was being sent
                        None => {
                            drop(running);
                            self.hub.cancel(call);
                        }
                    }
                }
                Err(e) => self.finish(&key, &id, modern, error(&e)),
            }
        });
    }

    /// Answer a call, unless it was cancelled.
    fn finish(&self, key: &str, id: &Value, modern: bool, result: Value) {
        let live = self
            .running
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(key);
        if live.is_some() {
            self.reply(id, modern, result);
        }
    }

    fn cancelled(&self, id: &Value) {
        let call = self
            .running
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id.to_string());
        if let Some(Some(call)) = call {
            self.hub.cancel(call);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check_call(tool: &str, args: Value) -> Result<(), String> {
        let tools: Value = serde_json::from_str(TOOLS).unwrap();
        let t = tools.as_array().unwrap().iter().find(|t| t["name"] == tool);
        check(&t.unwrap()["inputSchema"], &args, "")
    }

    #[test]
    fn arguments_are_checked_against_the_schema() {
        assert_eq!(check_call("get_table", json!({ "table": "T" })), Ok(()));
        assert!(
            check_call("get_table", json!({}))
                .unwrap_err()
                .contains("`table` is missing")
        );
        assert!(check_call("get_table", json!({ "table": 3 })).is_err());
        assert!(check_call("get_table", json!({ "table": "T", "colour": 1 })).is_err());
        assert!(check_call("show_plot", json!({ "samples": "a" })).is_err());
        assert!(check_call("show_plot", json!({ "samples": ["a"], "kind": "pie" })).is_err());
        assert!(
            check_call(
                "get_histogram",
                json!({ "sample": "a", "parameter": "b", "bins": 1.5 })
            )
            .is_err()
        );
        let range =
            json!({ "shape": "range", "x": "CD3", "name": "a", "geometry": { "x": [1, null] } });
        assert_eq!(check_call("create_gate", range), Ok(()));
        let tags = json!({ "samples": ["a"], "tags": { "dose": "1", "old": null } });
        assert_eq!(check_call("update_samples", tags), Ok(()));
    }
}
