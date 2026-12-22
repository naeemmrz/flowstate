//! The FlowState windows (tabs) connected to this bridge.

use std::collections::HashMap;
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tungstenite::protocol::{Role, WebSocket, WebSocketConfig};
use tungstenite::{Message, accept_hdr_with_config};

use crate::files::Files;
use crate::{LINK_VERSION, PORTS, VERSION, auth};

/// How long a call waits for a window to connect (windows look for a bridge every few seconds).
const WAIT_FOR_WINDOW: Duration = Duration::from_secs(8);
const MAX_CONNECTIONS: usize = 64;
const MAX_MESSAGE: usize = 64 * 1024 * 1024;

/// What the window sends back for a call.
pub enum Event {
    Progress { value: f64, message: String },
    Done(Value),
}
type Sink = Box<dyn Fn(Event) + Send>;

struct Window {
    /// What Claude calls it (`project` argument).
    id: String,
    /// Name, file, sample count and access, as the window reports them.
    state: Value,
    out: Arc<Mutex<WebSocket<TcpStream>>>,
}

#[derive(Default)]
struct Inner {
    windows: HashMap<u64, Window>,
    /// Calls being run: the window that runs each, and where its answer goes.
    calls: HashMap<u64, (u64, Sink)>,
    problem: Option<String>,
}

#[derive(Default)]
pub struct Hub {
    inner: Mutex<Inner>,
    changed: Condvar,
    next: AtomicU64,
    connections: AtomicUsize,
}

fn text(v: &Value) -> Message {
    Message::text(v.to_string())
}

/// A message with bytes: u32le length of the JSON, the JSON, the bytes.
fn binary(v: &Value, data: &[u8]) -> Message {
    let j = v.to_string();
    let mut b = Vec::with_capacity(4 + j.len() + data.len());
    b.extend_from_slice(&(j.len() as u32).to_le_bytes());
    b.extend_from_slice(j.as_bytes());
    b.extend_from_slice(data);
    Message::binary(b)
}

/// The JSON and the bytes of a message; None for anything else (ping, close).
fn parse(m: &Message) -> Option<(Value, &[u8])> {
    match m {
        Message::Text(t) => Some((serde_json::from_str(t.as_str()).ok()?, &[])),
        Message::Binary(b) => {
            let n = u32::from_le_bytes(b.get(..4)?.try_into().ok()?) as usize;
            let end = n.checked_add(4)?;
            Some((serde_json::from_slice(b.get(4..end)?).ok()?, b.get(end..)?))
        }
        _ => None,
    }
}

impl Hub {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn set_problem(&self, p: String) {
        self.lock().problem = Some(p);
    }

    /// The connected windows, or how to connect one.
    pub fn list(&self) -> Result<Value, String> {
        let inner = self.wait_for_window()?;
        let mut all: Vec<&Window> = inner.windows.values().collect();
        all.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(Value::Array(
            all.iter()
                .map(|w| {
                    let mut v = w.state.clone();
                    v["project"] = json!(w.id);
                    v
                })
                .collect(),
        ))
    }

    fn wait_for_window(&self) -> Result<MutexGuard<'_, Inner>, String> {
        let end = Instant::now() + WAIT_FOR_WINDOW;
        let mut inner = self.lock();
        while inner.windows.is_empty() {
            if let Some(p) = &inner.problem {
                return Err(p.clone());
            }
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(NOT_CONNECTED.into());
            }
            inner = self
                .changed
                .wait_timeout(inner, left)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        Ok(inner)
    }

    /// Send a call to the window called `project` (or the only one). `sink` gets its progress and
    /// its answer. Returns the call's number, for `cancel`.
    pub fn call(
        &self,
        name: &str,
        args: Value,
        project: Option<&str>,
        sink: Sink,
    ) -> Result<u64, String> {
        let mut inner = self.wait_for_window()?;
        let key = pick(&inner.windows, project)?;
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        inner.calls.insert(id, (key, sink));
        let out = inner.windows[&key].out.clone();
        drop(inner);
        let m = json!({ "t": "call", "id": id, "name": name, "args": args });
        if send(&out, text(&m)).is_err() {
            // unless the closed connection has answered it already
            if self.lock().calls.remove(&id).is_some() {
                return Err(GONE.into());
            }
        }
        Ok(id)
    }

    /// Tell the window to stop a call; nobody waits for its answer any more.
    pub fn cancel(&self, call: u64) {
        let out = {
            let mut inner = self.lock();
            let Some((key, _)) = inner.calls.remove(&call) else {
                return;
            };
            inner.windows.get(&key).map(|w| w.out.clone())
        };
        if let Some(out) = out {
            let _ = send(&out, text(&json!({ "t": "cancel", "id": call })));
        }
    }

    fn event(&self, m: &Value) {
        let Some(id) = m["id"].as_u64() else { return };
        if m["t"] == "progress" {
            if let Some((_, sink)) = self.lock().calls.get(&id) {
                sink(Event::Progress {
                    value: m["value"].as_f64().unwrap_or(0.0),
                    message: m["message"].as_str().unwrap_or("").into(),
                });
            }
        } else {
            let call = self.lock().calls.remove(&id);
            if let Some((_, sink)) = call {
                sink(Event::Done(
                    json!({ "content": m["content"], "isError": m["isError"] == true }),
                ));
            }
        }
    }

    fn remove(&self, key: u64) {
        let lost: Vec<Sink> = {
            let mut inner = self.lock();
            inner.windows.remove(&key);
            let ids: Vec<u64> = inner
                .calls
                .iter()
                .filter(|(_, (k, _))| *k == key)
                .map(|(id, _)| *id)
                .collect();
            ids.iter()
                .filter_map(|id| inner.calls.remove(id).map(|c| c.1))
                .collect()
        };
        for sink in lost {
            sink(Event::Done(error(GONE)));
        }
    }
}

const NOT_CONNECTED: &str = "No FlowState window is connected. Ask the user to open FlowState and \
turn on Settings > Claude Code (Read only, or Read and edit). The browser version also asks for the \
connection code there; the user gets it by running this bridge's `code` command in a terminal of \
their own. FlowState connects within a few seconds; then try again.";
const GONE: &str = "The FlowState window was closed, reloaded or disconnected before it answered. \
Check the project's state before repeating a change.";

/// A tool result that says what went wrong.
pub fn error(message: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": message }], "isError": true })
}

fn send(out: &Mutex<WebSocket<TcpStream>>, m: Message) -> tungstenite::Result<()> {
    out.lock().unwrap_or_else(|e| e.into_inner()).send(m)
}

/// The window a call is for. With several open the call must name one: guessing could change the
/// wrong project.
fn pick(windows: &HashMap<u64, Window>, project: Option<&str>) -> Result<u64, String> {
    let name = |w: &Window| w.state["name"].as_str().unwrap_or("").to_string();
    let listed = || {
        let mut l: Vec<String> = windows
            .values()
            .map(|w| format!("{} ({})", w.id, name(w)))
            .collect();
        l.sort();
        l.join(", ")
    };
    let Some(want) = project.filter(|p| !p.is_empty()) else {
        let mut keys = windows.keys();
        return match (keys.next(), keys.next()) {
            (Some(k), None) => Ok(*k),
            _ => Err(format!(
                "Several FlowState projects are open; set `project` to one of: {}",
                listed()
            )),
        };
    };
    if let Some((k, _)) = windows.iter().find(|(_, w)| w.id == want) {
        return Ok(*k);
    }
    let named: Vec<u64> = windows
        .iter()
        .filter(|(_, w)| name(w).eq_ignore_ascii_case(want))
        .map(|(k, _)| *k)
        .collect();
    match named[..] {
        [k] => Ok(k),
        [] => Err(format!(
            "No open project is called {want}; open are: {}",
            listed()
        )),
        _ => Err(format!(
            "Several open projects are called {want}; use the id: {}",
            listed()
        )),
    }
}

/// Listen for windows on the first free port, on this computer only.
pub fn listen(hub: &Arc<Hub>) -> Result<u16, String> {
    let code = auth::connection_code()?;
    let (port, listener) = PORTS
        .into_iter()
        .find_map(|p| Some((p, TcpListener::bind((Ipv4Addr::LOCALHOST, p)).ok()?)))
        .ok_or_else(|| {
            format!(
                "Ports {} to {} are all in use; close another Claude Code session that uses FlowState",
                PORTS.start(),
                PORTS.end()
            )
        })?;
    let hub = hub.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            if hub.connections.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                hub.connections.fetch_sub(1, Ordering::SeqCst);
                continue;
            }
            let (hub, code) = (hub.clone(), code.clone());
            std::thread::spawn(move || {
                // a window that goes away needs no report
                let _ = connection(&hub, stream, port, &code);
                hub.connections.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    Ok(port)
}

type AnyError = Box<dyn std::error::Error + Send + Sync>;

// the handshake's callback type is tungstenite's
#[allow(clippy::result_large_err)]
fn check_origin(req: &Request, res: Response) -> Result<Response, ErrorResponse> {
    let origin = req.headers().get("origin").and_then(|o| o.to_str().ok());
    if origin.is_some_and(auth::origin_allowed) {
        return Ok(res);
    }
    let mut no = ErrorResponse::new(Some(
        "This page may not connect to FlowState's bridge".into(),
    ));
    *no.status_mut() = tungstenite::http::StatusCode::FORBIDDEN;
    Err(no)
}

/// One window, from its handshake until it disconnects.
fn connection(hub: &Hub, stream: TcpStream, port: u16, code: &str) -> Result<(), AnyError> {
    // an unproven connection is not kept waiting
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(60)))?;
    stream.set_nodelay(true)?;
    let small = WebSocketConfig::default()
        .max_message_size(Some(64 * 1024))
        .max_frame_size(Some(64 * 1024));
    let raw = stream.try_clone()?;
    let mut ws = accept_hdr_with_config(stream, check_origin, Some(small))
        .map_err(|e| format!("handshake: {e}"))?;
    let next = |ws: &mut WebSocket<TcpStream>| -> Result<Value, AnyError> {
        let m = ws.read()?;
        Ok(parse(&m).ok_or("unexpected message")?.0)
    };

    let hello = next(&mut ws)?;
    if hello["t"] != "hello" || hello["v"] != LINK_VERSION {
        let why = "FlowState and its bridge are of different versions: update both";
        ws.send(text(&json!({ "t": "refused", "message": why })))?;
        return Err(why.into());
    }
    let theirs = hello["nonce"].as_str().ok_or("no nonce")?.to_string();
    let ours = auth::nonce()?;
    ws.send(text(&json!({
        "t": "challenge",
        "nonce": ours,
        "proof": auth::proof(code, "bridge", port, &theirs, &ours),
    })))?;
    let answer = next(&mut ws)?;
    let proof = answer["proof"].as_str().unwrap_or("");
    if answer["t"] != "auth"
        || !auth::same(proof, &auth::proof(code, "window", port, &theirs, &ours))
    {
        ws.send(text(
            &json!({ "t": "refused", "message": "Wrong connection code" }),
        ))?;
        return Err("wrong code".into());
    }
    raw.set_read_timeout(None)?;
    ws.set_config(|c| {
        c.max_message_size = Some(MAX_MESSAGE);
        c.max_frame_size = Some(MAX_MESSAGE);
    });
    // Reading blocks, so writing has a WebSocket of its own on the same connection. Browsers send
    // no pings, so the reading side never writes in between (only its answer to a close).
    let out = Arc::new(Mutex::new(WebSocket::from_raw_socket(
        raw.try_clone()?,
        Role::Server,
        None,
    )));
    send(&out, text(&json!({ "t": "ready", "version": VERSION })))?;

    let key = hub.next.fetch_add(1, Ordering::Relaxed);
    {
        let mut inner = hub.lock();
        let base: String = answer["id"]
            .as_str()
            .unwrap_or("window")
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
            .take(24)
            .collect();
        let taken = |id: &str| inner.windows.values().any(|w| w.id == id);
        let mut id = base.clone();
        let mut n = 2;
        while id.is_empty() || taken(&id) {
            id = format!("{base}-{n}");
            n += 1;
        }
        let state = answer["state"].clone();
        let out = out.clone();
        inner.windows.insert(key, Window { id, state, out });
        hub.changed.notify_all();
    }
    let ended = serve(hub, key, &mut ws, &out);
    hub.remove(key);
    let _ = raw.shutdown(Shutdown::Both);
    ended
}

fn serve(
    hub: &Hub,
    key: u64,
    ws: &mut WebSocket<TcpStream>,
    out: &Mutex<WebSocket<TcpStream>>,
) -> Result<(), AnyError> {
    let mut files = Files::default();
    loop {
        let m = ws.read()?;
        let Some((v, data)) = parse(&m) else {
            continue;
        };
        match v["t"].as_str() {
            Some("state") => {
                if let Some(w) = hub.lock().windows.get_mut(&key) {
                    w.state = v["state"].clone();
                }
            }
            Some("progress" | "result") => hub.event(&v),
            Some("file") => {
                let reply = match files.request(&v, data) {
                    Ok((r, bytes)) => {
                        binary(&json!({ "t": "file", "id": v["id"], "ok": r }), &bytes)
                    }
                    Err(e) => text(&json!({ "t": "file", "id": v["id"], "error": e })),
                };
                send(out, reply)?;
            }
            _ => {}
        }
    }
}
