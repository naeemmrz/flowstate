//! The desktop app (native) and the web app (wasm) must give the same numbers. Rust's `f64::exp`,
//! `ln`, `powf`, `sin`... call the platform's maths library (the Windows C runtime, glibc, or a
//! musl port in wasm), and those differ in the last bit; iterative fits such as UMAP and t-SNE turn
//! that into a different picture. Engine code therefore does them through the `libm` crate, the
//! same Rust code on every target. This test keeps a std call from creeping back in.
//!
//! Left alone on purpose: `sqrt`, `abs`, `floor`, `ceil`, `round`, `trunc`, `%` (exact in IEEE 754
//! on every platform) and `powi` (repeated multiplication, or compiler-builtins' `__powidf2` that
//! ships with the Rust toolchain for every target). Test-only code is not checked.

use std::path::{Path, PathBuf};

/// Methods (and `f32::`/`f64::` functions) that reach the platform maths library.
const PLATFORM_MATH: &[&str] = &[
    "exp", "exp2", "exp_m1", "ln", "ln_1p", "log", "log2", "log10", "powf", "cbrt", "hypot", "sin",
    "cos", "tan", "sin_cos", "asin", "acos", "atan", "atan2", "sinh", "cosh", "tanh", "asinh",
    "acosh", "atanh", "gamma", "ln_gamma", "erf", "erfc",
];

fn offending(line: &str) -> Option<&'static str> {
    let code = line.split("//").next().unwrap_or("");
    PLATFORM_MATH.iter().copied().find(|f| {
        [format!(".{f}("), format!("f64::{f}("), format!("f32::{f}(")]
            .iter()
            .any(|p| code.contains(p.as_str()))
    })
}

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() {
            rust_files(&p, out);
        } else if p.extension().is_some_and(|e| e == "rs") {
            out.push(p);
        }
    }
}

/// Non-test code of a source file: it stops at an inline `#[cfg(test)] mod ... {` (kept last by
/// convention); `#[cfg(test)] mod name;` names a whole file of test code, returned in `test_files`.
fn production_lines<'a>(
    path: &Path,
    text: &'a str,
    test_files: &mut Vec<PathBuf>,
) -> Vec<(usize, &'a str)> {
    let mut out = Vec::new();
    let mut lines = text.lines().enumerate();
    while let Some((i, line)) = lines.next() {
        if line.trim_start().starts_with("#[cfg(test)]") {
            let Some((_, item)) = lines.next() else { break };
            let item = item.trim();
            if let Some(name) = item.strip_suffix(';').and_then(|m| m.split("mod ").nth(1)) {
                test_files.push(path.with_file_name(format!("{name}.rs")));
                continue;
            }
            break;
        }
        out.push((i, line));
    }
    out
}

#[test]
fn engine_code_uses_libm_not_platform_maths() {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let mut files = Vec::new();
    for c in std::fs::read_dir(&crates).unwrap() {
        let src = c.unwrap().path().join("src");
        if src.is_dir() {
            rust_files(&src, &mut files);
        }
    }
    files.sort();
    let texts: Vec<String> = files
        .iter()
        .map(|p| std::fs::read_to_string(p).unwrap())
        .collect();
    let mut test_files = Vec::new();
    let code: Vec<_> = files
        .iter()
        .zip(&texts)
        .map(|(p, t)| production_lines(p, t, &mut test_files))
        .collect();
    let mut hits = Vec::new();
    for (p, lines) in files.iter().zip(&code) {
        if test_files.contains(p) {
            continue;
        }
        for &(i, line) in lines {
            if let Some(f) = offending(line) {
                hits.push(format!("{}:{}: `{f}` -> use libm::", p.display(), i + 1));
            }
        }
    }
    assert!(files.len() > 20, "found only {} source files", files.len());
    assert!(
        hits.is_empty(),
        "platform maths in engine code (native and wasm would differ):\n{}",
        hits.join("\n")
    );
}

#[test]
fn the_scan_sees_a_std_call() {
    assert_eq!(offending("let y = (x / c).asinh();"), Some("asinh"));
    assert_eq!(offending("let y = f64::exp(x);"), Some("exp"));
    assert_eq!(offending("let y = libm::exp(x); // not x.exp()"), None);
    assert_eq!(offending("let y = x.sqrt().floor();"), None);
}
