//! Adding FlowState to the Claude programs on this computer, so nobody has to edit their settings
//! by hand: Claude Desktop (its settings file) and Claude Code (its own `claude mcp` command).

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::{Map, Value, json};

const NAME: &str = "flowstate";
const FILE: &str = "claude_desktop_config.json";

fn var(k: &str) -> Option<PathBuf> {
    std::env::var_os(k)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

fn user_home() -> Option<PathBuf> {
    var(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
}

/// The settings folders of Claude Desktop that exist. The packaged Windows version keeps its own
/// copy of AppData, so there can be two, and only one of them is read.
fn desktop_folders() -> Vec<PathBuf> {
    let mut all = vec![];
    if cfg!(windows) {
        all.extend(var("APPDATA").map(|p| p.join("Claude")));
        let packages = var("LOCALAPPDATA").map(|p| p.join("Packages"));
        for e in packages
            .and_then(|p| std::fs::read_dir(p).ok())
            .into_iter()
            .flatten()
            .flatten()
        {
            if e.file_name().to_string_lossy().starts_with("Claude_") {
                all.push(e.path().join("LocalCache").join("Roaming").join("Claude"));
            }
        }
    } else if cfg!(target_os = "macos") {
        all.extend(user_home().map(|p| p.join("Library/Application Support/Claude")));
    } else {
        all.extend(user_home().map(|p| p.join(".config/Claude")));
    }
    all.retain(|p| p.is_dir());
    all
}

/// The settings in a file; empty when there is no file yet.
fn load(path: &Path) -> Result<Value, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("{} cannot be read: {e}", path.display())),
    };
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(json!({}));
    }
    match serde_json::from_str(text) {
        Ok(v @ Value::Object(_)) => Ok(v),
        // never replaced: the user's other settings are in it
        _ => Err(format!(
            "{} is not valid JSON, so it was left as it is. Correct it, then try again",
            path.display()
        )),
    }
}

/// Put `entry` under our name (None takes it away). Every other setting stays, and the file as it
/// was is kept beside it.
fn edit(path: &Path, entry: Option<&Value>) -> Result<(), String> {
    // a settings file kept elsewhere through a link stays there
    let path = &std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let mut all = load(path)?;
    let had = all["mcpServers"].get(NAME).cloned();
    if had.as_ref() == entry {
        return Ok(());
    }
    if all["mcpServers"].is_null() {
        all["mcpServers"] = Value::Object(Map::new());
    }
    let Some(servers) = all["mcpServers"].as_object_mut() else {
        return Err(format!(
            "`mcpServers` in {} is not what Claude Desktop writes, so it was left as it is",
            path.display()
        ));
    };
    match entry {
        Some(e) => servers.insert(NAME.into(), e.clone()),
        None => servers.remove(NAME),
    };
    let fail = |e: std::io::Error| format!("{} cannot be written: {e}", path.display());
    if path.exists() {
        std::fs::copy(path, path.with_extension("json.before-flowstate")).map_err(fail)?;
    }
    let text = serde_json::to_string_pretty(&all).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.flowstate-part");
    std::fs::write(&tmp, text + "\n").map_err(fail)?;
    if let Ok(m) = std::fs::metadata(path) {
        let _ = std::fs::set_permissions(&tmp, m.permissions());
    }
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        fail(e)
    })
}

fn entry(exe: &Path, args: &[&str]) -> Value {
    json!({ "command": exe.to_string_lossy(), "args": args })
}

/// Is this entry the program at `exe`?
fn is_ours(e: &Value, exe: &Path) -> bool {
    e["command"].as_str() == Some(&*exe.to_string_lossy())
}

/// The `claude` command. A program started from the desktop does not have the terminal's PATH, so
/// the places its installers use are tried too.
fn claude() -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) {
        &["claude.exe", "claude.cmd"]
    } else {
        &["claude"]
    };
    let mut folders: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    if let Some(h) = user_home() {
        folders.push(h.join(".local/bin"));
        folders.push(h.join(".claude/local"));
        folders.push(h.join(".npm-global/bin"));
    }
    folders.extend(var("APPDATA").map(|p| p.join("npm")));
    if cfg!(unix) {
        folders.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    folders
        .iter()
        // never a `claude` from whatever folder is current
        .filter(|f| f.is_absolute())
        .flat_map(|f| names.iter().map(move |n| f.join(n)))
        .find(|p| p.is_file())
}

/// Claude Code's own settings, only ever read here.
fn code_settings() -> Option<PathBuf> {
    var("CLAUDE_CONFIG_DIR")
        .or_else(user_home)
        .map(|p| p.join(".claude.json"))
}

fn run(claude: &Path, args: &[&str]) -> Result<(), String> {
    let mut c = Command::new(claude);
    c.args(args).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    let o = c
        .output()
        .map_err(|e| format!("Claude Code did not start: {e}"))?;
    if o.status.success() {
        return Ok(());
    }
    let say = |b: &[u8]| String::from_utf8_lossy(b).trim().to_string();
    let why = Some(say(&o.stderr)).filter(|s| !s.is_empty());
    Err(format!(
        "Claude Code answered: {}",
        why.unwrap_or_else(|| say(&o.stdout))
    ))
}

/// Which programs are on this computer, and whether FlowState (the program at `exe`) is in them.
pub fn status(exe: &Path) -> Value {
    let folders = desktop_folders();
    let in_all = folders
        .iter()
        .all(|f| load(&f.join(FILE)).is_ok_and(|v| is_ours(&v["mcpServers"][NAME], exe)));
    let code = code_settings()
        .and_then(|p| load(&p).ok())
        .is_some_and(|v| is_ours(&v["mcpServers"][NAME], exe));
    json!({
        "desktop": { "found": !folders.is_empty(), "added": !folders.is_empty() && in_all },
        "code": { "found": claude().is_some(), "added": code },
    })
}

/// Add FlowState to Claude Desktop ("desktop") or Claude Code ("code"), or take it away.
pub fn set(client: &str, add: bool, exe: &Path, args: &[&str]) -> Result<(), String> {
    if add && is_temporary(exe) {
        return Err(
            "Move FlowState to the Applications folder and open it from there, then try again"
                .into(),
        );
    }
    match client {
        "desktop" => {
            let folders = desktop_folders();
            if folders.is_empty() {
                return Err(
                    "Claude Desktop was not found. Install it, start it once, then try again"
                        .into(),
                );
            }
            let e = entry(exe, args);
            for f in folders {
                edit(&f.join(FILE), add.then_some(&e))?;
            }
            Ok(())
        }
        "code" => {
            let claude = claude().ok_or("Claude Code was not found on this computer")?;
            let known = code_settings()
                .and_then(|p| load(&p).ok())
                .is_some_and(|v| v["mcpServers"].get(NAME).is_some());
            if known {
                run(&claude, &["mcp", "remove", "--scope", "user", NAME])?;
            }
            if add {
                let exe = exe.to_string_lossy();
                let mut all = vec!["mcp", "add", "--scope", "user", NAME, "--", &*exe];
                all.extend(args);
                run(&claude, &all)?;
            }
            Ok(())
        }
        _ => Err(format!("Unknown program: {client}")),
    }
}

/// macOS: opened from the disk image, or from the hidden copy made of a downloaded app. Neither
/// path lasts.
fn is_temporary(exe: &Path) -> bool {
    let p = exe.to_string_lossy();
    cfg!(target_os = "macos") && (p.starts_with("/Volumes/") || p.contains("/AppTranslocation/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder() -> PathBuf {
        let d = std::env::temp_dir().join(format!("fs-{}", crate::auth::nonce().unwrap()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn other_settings_survive_adding_and_removing() {
        let d = folder();
        let f = d.join(FILE);
        let before = r#"{"theme":"dark","mcpServers":{"other":{"command":"x","args":[]}}}"#;
        std::fs::write(&f, format!("\u{feff}{before}")).unwrap();
        let exe = Path::new("/apps/Flow State/flowstate");
        edit(&f, Some(&entry(exe, &["--mcp"]))).unwrap();
        let v = load(&f).unwrap();
        assert!(is_ours(&v["mcpServers"][NAME], exe));
        assert_eq!(v["mcpServers"][NAME]["args"], json!(["--mcp"]));
        assert_eq!(v["theme"], "dark");
        edit(&f, None).unwrap();
        let original: Value = serde_json::from_str(before).unwrap();
        assert_eq!(load(&f).unwrap(), original);
        assert!(
            d.join("claude_desktop_config.json.before-flowstate")
                .exists()
        );
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_missing_file_is_made_and_a_broken_one_is_left_alone() {
        let d = folder();
        let f = d.join(FILE);
        edit(&f, None).unwrap();
        assert!(!f.exists());
        edit(&f, Some(&entry(Path::new("/a"), &[]))).unwrap();
        assert!(load(&f).unwrap()["mcpServers"][NAME].is_object());
        for bad in ["{ \"a\": 1,", "[]", "{\"mcpServers\": 3}"] {
            std::fs::write(&f, bad).unwrap();
            assert!(edit(&f, Some(&entry(Path::new("/a"), &[]))).is_err());
            assert_eq!(std::fs::read_to_string(&f).unwrap(), bad);
        }
        std::fs::remove_dir_all(&d).unwrap();
    }
}
