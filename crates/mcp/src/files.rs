//! The files a tool call names: cytometry files are read for the window, exports are written for it.
//! A browser page cannot do either by path. Only the file types listed here are touched, and an
//! existing file is replaced only when the call says so.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

const READ: &[&str] = &["fcs", "lmd", "wsp", "xml", "flowstate"];
const WRITE: &[&str] = &[
    "csv",
    "tsv",
    "xlsx",
    "png",
    "pdf",
    "svg",
    "fcs",
    "xml",
    "flowstate",
];
/// Largest piece read or written at once.
const CHUNK: u64 = 8 * 1024 * 1024;

fn ext(p: &Path) -> String {
    p.extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn allowed(p: &Path, list: &[&str]) -> Result<(), String> {
    if list.contains(&ext(p).as_str()) {
        return Ok(());
    }
    Err(format!(
        "{}: only .{} files are supported here",
        p.display(),
        list.join(", .")
    ))
}

/// The path a call means: `~` is the home folder, relative paths start at Claude Code's project.
fn resolve(path: &str) -> PathBuf {
    let home = || std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\"))
        && let Some(h) = home()
    {
        return PathBuf::from(h).join(rest);
    }
    let base = std::env::var_os("CLAUDE_PROJECT_DIR")
        .map(PathBuf::from)
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_default();
    base.join(path)
}

/// A file being written: the pieces go to a file beside it, renamed when all have arrived.
struct Partial {
    tmp: PathBuf,
    file: File,
    overwrite: bool,
}

/// Files being written for one window; unfinished ones are removed when it disconnects.
#[derive(Default)]
pub struct Files {
    open: HashMap<PathBuf, Partial>,
}

impl Drop for Files {
    fn drop(&mut self) {
        for (_, p) in self.open.drain() {
            drop(p.file);
            let _ = std::fs::remove_file(&p.tmp);
        }
    }
}

impl Files {
    /// Answer one request of the window: the reply and, for a read, the bytes.
    pub fn request(&mut self, m: &Value, data: &[u8]) -> Result<(Value, Vec<u8>), String> {
        let path = || {
            m["path"]
                .as_str()
                .filter(|p| !p.is_empty())
                .map(resolve)
                .ok_or("A file path is needed")
        };
        match m["op"].as_str() {
            Some("list") => list(m).map(|v| (v, vec![])),
            Some("read") => read(&path()?, m["offset"].as_u64().unwrap_or(0)),
            Some("write") => self
                .write(
                    path()?,
                    m["offset"].as_u64().unwrap_or(0),
                    m["done"] == true,
                    m["overwrite"] == true,
                    data,
                )
                .map(|v| (v, vec![])),
            _ => Err("Unknown file request".into()),
        }
    }

    fn write(
        &mut self,
        path: PathBuf,
        offset: u64,
        done: bool,
        overwrite: bool,
        data: &[u8],
    ) -> Result<Value, String> {
        allowed(&path, WRITE)?;
        let fail = |e: std::io::Error| format!("{} cannot be written: {e}", path.display());
        if offset == 0 {
            if path.is_dir() {
                return Err(format!("{} is a folder", path.display()));
            }
            if path.exists() && !overwrite {
                return Err(exists(&path));
            }
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            let tmp = path.with_file_name(format!(".{name}.{}.part", crate::auth::nonce()?));
            let file = File::create_new(&tmp).map_err(fail)?;
            let old = self.open.insert(
                path.clone(),
                Partial {
                    tmp,
                    file,
                    overwrite,
                },
            );
            if let Some(o) = old {
                drop(o.file);
                let _ = std::fs::remove_file(&o.tmp);
            }
        }
        let part = self
            .open
            .get_mut(&path)
            .ok_or("This file is not being written")?;
        part.file.seek(SeekFrom::Start(offset)).map_err(fail)?;
        part.file.write_all(data).map_err(fail)?;
        if done {
            part.file.sync_all().map_err(fail)?;
            let Some(p) = self.open.remove(&path) else {
                return Err("This file is not being written".into());
            };
            drop(p.file);
            let moved = if path.exists() && !p.overwrite {
                Err(exists(&path))
            } else {
                std::fs::rename(&p.tmp, &path).map_err(fail)
            };
            if moved.is_err() {
                let _ = std::fs::remove_file(&p.tmp);
            }
            moved?;
        }
        Ok(json!({ "path": path.display().to_string() }))
    }
}

fn exists(p: &Path) -> String {
    format!(
        "{} exists already; choose another name, or set overwrite to replace it",
        p.display()
    )
}

/// The files behind `paths`: files as given, folders as the FCS files directly inside them.
fn list(m: &Value) -> Result<Value, String> {
    let mut out: Vec<PathBuf> = vec![];
    for p in m["paths"].as_array().into_iter().flatten() {
        let p = resolve(p.as_str().ok_or("Paths must be text")?);
        if p.is_dir() {
            let mut inside: Vec<PathBuf> = std::fs::read_dir(&p)
                .map_err(|e| format!("{} cannot be read: {e}", p.display()))?
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|f| f.is_file() && ["fcs", "lmd"].contains(&ext(f).as_str()))
                .collect();
            if inside.is_empty() {
                return Err(format!("{} holds no FCS files", p.display()));
            }
            inside.sort();
            out.append(&mut inside);
        } else {
            out.push(p);
        }
    }
    let files = out
        .iter()
        .map(|p| {
            allowed(p, READ)?;
            let meta =
                std::fs::metadata(p).map_err(|e| format!("{} cannot be read: {e}", p.display()))?;
            Ok(json!({
                "path": p.display().to_string(),
                "name": p.file_name().unwrap_or_default().to_string_lossy(),
                "size": meta.len(),
            }))
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(json!({ "files": files }))
}

fn read(path: &Path, offset: u64) -> Result<(Value, Vec<u8>), String> {
    allowed(path, READ)?;
    let fail = |e: std::io::Error| format!("{} cannot be read: {e}", path.display());
    let mut f = File::open(path).map_err(fail)?;
    f.seek(SeekFrom::Start(offset)).map_err(fail)?;
    let mut buf = vec![];
    f.take(CHUNK).read_to_end(&mut buf).map_err(fail)?;
    Ok((json!({}), buf))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "flowstate-mcp-{name}-{}",
            crate::auth::nonce().unwrap()
        ));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn writes_in_pieces_and_never_replaces_by_accident() {
        let d = dir("write");
        let p = d.join("a.csv").display().to_string();
        let mut f = Files::default();
        let w = |offset: u64, done: bool, over: bool| json!({ "op": "write", "path": p, "offset": offset, "done": done, "overwrite": over });
        f.request(&w(0, false, false), b"one,").unwrap();
        assert!(!Path::new(&p).exists());
        f.request(&w(4, true, false), b"two").unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "one,two");
        assert!(
            f.request(&w(0, true, false), b"x")
                .unwrap_err()
                .contains("exists already")
        );
        f.request(&w(0, true, true), b"new").unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "new");
        // an unfinished file leaves nothing behind
        let q = d.join("b.csv").display().to_string();
        f.request(&json!({ "op": "write", "path": q, "offset": 0 }), b"x")
            .unwrap();
        drop(f);
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn only_known_file_types() {
        let d = dir("types");
        std::fs::write(d.join("secret.txt"), "x").unwrap();
        std::fs::write(d.join("b.fcs"), "FCS").unwrap();
        std::fs::write(d.join("a.FCS"), "FCS").unwrap();
        let mut f = Files::default();
        let txt = d.join("secret.txt").display().to_string();
        assert!(
            f.request(&json!({ "op": "read", "path": txt }), &[])
                .is_err()
        );
        assert!(
            f.request(&json!({ "op": "list", "paths": [txt] }), &[])
                .is_err()
        );
        let sh = d.join("run.sh").display().to_string();
        assert!(
            f.request(&json!({ "op": "write", "path": sh, "done": true }), b"x")
                .is_err()
        );
        let (v, _) = f
            .request(
                &json!({ "op": "list", "paths": [d.display().to_string()] }),
                &[],
            )
            .unwrap();
        let names: Vec<_> = v["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["name"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(names, ["a.FCS", "b.fcs"]);
        std::fs::remove_dir_all(&d).unwrap();
    }
}
