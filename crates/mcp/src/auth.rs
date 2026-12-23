//! The connection code shared by the bridge and the window, and the proofs made with it.
//!
//! On a computer with several users anyone can open a port on 127.0.0.1 or connect to one, so
//! neither side trusts the other until it has shown that it knows the code, which is kept in a file
//! only its owner can read. The code itself is never sent.

use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;

use sha2::{Digest, Sha256};

/// Letters of a code: no 0, 1, I or O.
const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LEN: usize = 24;

/// Folder of the code: `FLOWSTATE_MCP_HOME`, else the user's settings folder.
fn home() -> Result<PathBuf, String> {
    let var = |k: &str| {
        std::env::var_os(k)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    if let Some(p) = var("FLOWSTATE_MCP_HOME") {
        return Ok(p);
    }
    let base = if cfg!(windows) {
        // not AppData: the packaged Claude Desktop gives the programs it starts its own copy of that
        var("USERPROFILE").map(|p| p.join(".flowstate"))
    } else if cfg!(target_os = "macos") {
        var("HOME").map(|p| p.join("Library/Application Support/FlowState"))
    } else {
        var("XDG_CONFIG_HOME")
            .or_else(|| var("HOME").map(|p| p.join(".config")))
            .map(|p| p.join("flowstate"))
    };
    base.ok_or_else(|| "The user's settings folder could not be found".into())
}

fn code_file() -> Result<PathBuf, String> {
    Ok(home()?.join("claude-connection-code"))
}

fn random(n: usize) -> Result<Vec<u8>, String> {
    let mut b = vec![0u8; n];
    getrandom::fill(&mut b).map_err(|e| format!("No random numbers from the system: {e}"))?;
    Ok(b)
}

/// A random value used once, as hex.
pub fn nonce() -> Result<String, String> {
    Ok(hex(&random(16)?))
}

fn fresh_code() -> Result<String, String> {
    let chars: Vec<char> = random(CODE_LEN)?
        .iter()
        .map(|b| ALPHABET[(b & 31) as usize] as char)
        .collect();
    Ok(chars
        .chunks(6)
        .map(|c| c.iter().collect::<String>())
        .collect::<Vec<_>>()
        .join("-"))
}

/// The code without dashes, spaces and case, as both sides use it.
pub fn normal(code: &str) -> String {
    code.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

/// The connection code of this user, made on first use.
pub fn connection_code() -> Result<String, String> {
    let path = code_file()?;
    // another process may be writing it at this moment
    for _ in 0..20 {
        match std::fs::read_to_string(&path) {
            Ok(s) if normal(&s).len() >= CODE_LEN => return Ok(s.trim().to_string()),
            Ok(_) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => match write_code(&path) {
                Ok(code) => return Ok(code),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(format!("{} cannot be written: {e}", path.display())),
            },
            Err(e) => return Err(format!("{} cannot be read: {e}", path.display())),
        }
    }
    Err(format!(
        "{} holds no connection code; run the bridge with `new-code`",
        path.display()
    ))
}

/// Replace the connection code.
pub fn new_connection_code() -> Result<String, String> {
    let path = code_file()?;
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            return Err(format!("{} cannot be replaced: {e}", path.display()));
        }
        _ => {}
    }
    connection_code()
}

/// Write a new code to `path`, readable by its owner only; fails when the file exists.
fn write_code(path: &PathBuf) -> std::io::Result<String> {
    let code = fresh_code().map_err(std::io::Error::other)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    o.open(path)?.write_all(format!("{code}\n").as_bytes())?;
    Ok(code)
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// HMAC-SHA-256 (RFC 2104), as hex.
pub fn hmac(key: &str, message: &str) -> String {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        k[..32].copy_from_slice(&Sha256::digest(key.as_bytes()));
    } else {
        k[..key.len()].copy_from_slice(key.as_bytes());
    }
    let pad = |x: u8| k.map(|b| b ^ x);
    let inner = Sha256::new()
        .chain_update(pad(0x36))
        .chain_update(message.as_bytes())
        .finalize();
    hex(&Sha256::new()
        .chain_update(pad(0x5c))
        .chain_update(inner)
        .finalize())
}

/// Proof that `who` ("bridge" or "window") knows the code. The port is part of it, so another
/// program cannot answer on its own port with proofs it gets from the real bridge.
pub fn proof(code: &str, who: &str, port: u16, window_nonce: &str, bridge_nonce: &str) -> String {
    hmac(
        &normal(code),
        &format!("flowstate:{who}:{port}:{window_nonce}:{bridge_nonce}"),
    )
}

/// Equality that takes the same time wherever the texts differ.
pub fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

/// May a page of this origin connect? FlowState runs in the desktop app's own page or from a local
/// web server; `FLOWSTATE_MCP_ORIGINS` (comma separated) adds the address of another copy.
pub fn origin_allowed(origin: &str) -> bool {
    if matches!(
        origin,
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) {
        return true;
    }
    let local = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"))
        .is_some_and(|rest| {
            ["localhost", "127.0.0.1", "[::1]"].iter().any(|h| {
                rest.strip_prefix(h).is_some_and(|port| {
                    port.is_empty()
                        || port
                            .strip_prefix(':')
                            .is_some_and(|p| p.parse::<u16>().is_ok())
                })
            })
        });
    local
        || std::env::var("FLOWSTATE_MCP_ORIGINS").is_ok_and(|v| {
            v.split(',')
                .any(|o| !o.trim().is_empty() && o.trim() == origin)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_matches_rfc_4231() {
        assert_eq!(
            hmac("Jefe", "what do ya want for nothing?"),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn proofs_differ_by_side_and_port() {
        let p = |who, port| proof("abc-def", who, port, "n1", "n2");
        assert_eq!(p("bridge", 1), proof("ABCDEF", "bridge", 1, "n1", "n2"));
        assert_ne!(p("bridge", 1), p("window", 1));
        assert_ne!(p("bridge", 1), p("bridge", 2));
    }

    #[test]
    fn only_local_pages_may_connect() {
        for ok in [
            "http://localhost:4173",
            "http://127.0.0.1:8080",
            "http://[::1]:80",
            "http://tauri.localhost",
            "tauri://localhost",
        ] {
            assert!(origin_allowed(ok), "{ok}");
        }
        for no in [
            "",
            "null",
            "https://example.com",
            "http://localhost.example.com",
            "http://localhost:80.example.com",
            "http://127.0.0.1.example.com",
            "file://",
        ] {
            assert!(!origin_allowed(no), "{no}");
        }
    }

    #[test]
    fn codes_are_long_and_random() {
        let (a, b) = (fresh_code().unwrap(), fresh_code().unwrap());
        assert_eq!(normal(&a).len(), CODE_LEN);
        assert_ne!(a, b);
    }
}
