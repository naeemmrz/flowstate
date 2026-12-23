//! FCS 3.1 writer (float32, little-endian, list mode) and CSV export.

use crate::{Keywords, ParamMeta};
use flowstate_frame::EventFrame;

const DELIMS: &[u8; 8] = b"/|!~#^%@";

fn is_structural(key: &str) -> bool {
    let up = key.to_ascii_uppercase();
    if matches!(
        up.as_str(),
        "$BEGINDATA"
            | "$ENDDATA"
            | "$BEGINANALYSIS"
            | "$ENDANALYSIS"
            | "$BEGINSTEXT"
            | "$ENDSTEXT"
            | "$NEXTDATA"
            | "$BYTEORD"
            | "$DATATYPE"
            | "$MODE"
            | "$PAR"
            | "$TOT"
    ) {
        return true;
    }
    param_key(&up).is_some()
}

/// `$P12N` -> Some((12, 'N')) for `$Pn<letters>` keys.
fn param_key(up: &str) -> Option<(usize, String)> {
    let rest = up.strip_prefix("$P")?;
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let n = rest[..digits].parse().ok()?;
    Some((n, rest[digits..].to_string()))
}

/// Serialise `frame` as FCS 3.1. Keywords in `keywords` are kept verbatim except the structural
/// ones (offsets, `$PAR`, `$TOT`, `$DATATYPE`, `$BYTEORD`, `$MODE`, `$PnN/B/E/G`, `$PnDATATYPE`), which are regenerated or dropped.
/// `params[i]` describes column `i`; missing entries fall back to the frame's column metadata.
pub fn write_fcs(frame: &EventFrame, params: &[ParamMeta], keywords: &Keywords) -> Vec<u8> {
    let n_par = frame.n_columns();
    let n_tot = frame.n_events();

    let mut tail: Vec<(String, String)> = Vec::new();
    let mut have_range = vec![false; n_par + 1];
    for (k, v) in keywords.iter() {
        let up = k.to_ascii_uppercase();
        if v.is_empty() || k.is_empty() {
            continue;
        }
        if let Some((n, suffix)) = param_key(&up) {
            if n == 0 || n > n_par {
                continue;
            }
            match suffix.as_str() {
                "N" | "B" | "E" | "G" | "DATATYPE" => continue,
                "R" => have_range[n] = true,
                _ => {}
            }
        } else if is_structural(k) {
            continue;
        }
        tail.push((k.to_string(), v.to_string()));
    }

    let mut per_param: Vec<(String, String)> = Vec::new();
    for (i, col) in frame.columns().iter().enumerate() {
        let n = i + 1;
        per_param.push((format!("$P{n}B"), "32".into()));
        per_param.push((format!("$P{n}E"), "0,0".into()));
        per_param.push((format!("$P{n}N"), col.meta.name.clone()));
        if !have_range[n] {
            let r = params
                .get(i)
                .map(|p| p.range)
                .filter(|r| *r > 0.0)
                .or(col.meta.range)
                .unwrap_or_else(|| {
                    let max = col.data.iter().copied().fold(0.0f32, f32::max);
                    (max.max(1.0) as f64 + 1.0).ceil()
                });
            per_param.push((format!("$P{n}R"), format!("{}", r as u64)));
        }
        let stain = params
            .get(i)
            .and_then(|p| p.stain.clone())
            .or_else(|| col.meta.stain.clone());
        if let Some(s) = stain.filter(|s| !s.is_empty())
            && !tail
                .iter()
                .any(|(k, _)| k.eq_ignore_ascii_case(&format!("$P{n}S")))
        {
            per_param.push((format!("$P{n}S"), s));
        }
    }

    let delim = DELIMS
        .iter()
        .copied()
        .find(|d| {
            let c = *d as char;
            ![&tail, &per_param]
                .iter()
                .any(|set| set.iter().any(|(k, v)| k.contains(c) || v.contains(c)))
        })
        .unwrap_or(b'/');

    let build_text = |begin_data: usize, end_data: usize| -> Vec<u8> {
        let mut t = vec![delim];
        let mut push = |k: &str, v: &str| {
            t.extend_from_slice(k.as_bytes());
            t.push(delim);
            t.extend_from_slice(v.as_bytes());
            t.push(delim);
        };
        push("$BEGINANALYSIS", "0");
        push("$ENDANALYSIS", "0");
        push("$BEGINSTEXT", "0");
        push("$ENDSTEXT", "0");
        push("$BEGINDATA", &begin_data.to_string());
        push("$ENDDATA", &end_data.to_string());
        push("$BYTEORD", "1,2,3,4");
        push("$DATATYPE", "F");
        push("$MODE", "L");
        push("$NEXTDATA", "0");
        push("$PAR", &n_par.to_string());
        push("$TOT", &n_tot.to_string());
        for (k, v) in per_param.iter().chain(tail.iter()) {
            push(k, v);
        }
        t
    };

    let data_len = n_tot * n_par * 4;
    let (mut b, mut e) = (0usize, 0usize);
    let mut text = build_text(b, e);
    for _ in 0..6 {
        let nb = 58 + text.len();
        let ne = nb + data_len.saturating_sub(1);
        if (nb, ne) == (b, e) {
            break;
        }
        (b, e) = (nb, ne);
        text = build_text(b, e);
    }

    let field = |v: usize| if v > 99_999_999 { 0 } else { v };
    let header = format!(
        "FCS3.1    {:>8}{:>8}{:>8}{:>8}{:>8}{:>8}",
        58,
        58 + text.len() - 1,
        field(b),
        field(e),
        0,
        0
    );
    let mut out = Vec::with_capacity(58 + text.len() + data_len);
    out.extend_from_slice(header.as_bytes());
    out.extend_from_slice(&text);
    for i in 0..n_tot {
        for c in frame.columns() {
            out.extend_from_slice(&c.data[i].to_le_bytes());
        }
    }
    out
}

/// `%.9g`: nine significant digits (enough to round-trip any f32), trailing zeros dropped, plain
/// notation for 1e-4 <= |x| < 1e9 and `1.5e-7` style otherwise. NaN and infinities as Rust prints them.
pub fn format_g9(x: f64) -> String {
    if !x.is_finite() {
        return x.to_string();
    }
    if x == 0.0 {
        return "0".into();
    }
    let sci = format!("{:.8e}", x.abs());
    let (mant, exp) = sci.split_once('e').unwrap_or((&sci, "0"));
    let exp: i32 = exp.parse().unwrap_or(0);
    let mut d: String = mant.chars().filter(|c| *c != '.').collect();
    while d.len() > 1 && d.ends_with('0') {
        d.pop();
    }
    let sign = if x < 0.0 { "-" } else { "" };
    let body = if (-4..=8).contains(&exp) {
        if exp >= 0 {
            let int_len = exp as usize + 1;
            if d.len() <= int_len {
                format!("{d}{}", "0".repeat(int_len - d.len()))
            } else {
                format!("{}.{}", &d[..int_len], &d[int_len..])
            }
        } else {
            format!("0.{}{d}", "0".repeat((-exp - 1) as usize))
        }
    } else if d.len() == 1 {
        format!("{d}e{exp}")
    } else {
        format!("{}.{}e{exp}", &d[..1], &d[1..])
    };
    format!("{sign}{body}")
}

/// CSV with one header row of `$PnN` names and one row per event; values keep full f32 precision.
pub fn write_csv(frame: &EventFrame) -> String {
    write_csv_with(frame, None)
}

/// As [`write_csv`]; `time` = (name of the Time column, seconds per tick) writes that column in
/// seconds under the header `<name> (s)`.
pub fn write_csv_with(frame: &EventFrame, time: Option<(&str, f64)>) -> String {
    let mut s = String::new();
    let names: Vec<String> = frame
        .columns()
        .iter()
        .map(|c| {
            let n = &match time {
                Some((t, _)) if t == c.meta.name => format!("{} (s)", c.meta.name),
                _ => c.meta.name.clone(),
            };
            // a name a spreadsheet would run as a formula is written as plain text
            let n = if n.starts_with(['=', '+', '-', '@', '\t', '\r']) {
                format!("'{n}")
            } else {
                n.clone()
            };
            if n.contains([',', '"', '\n']) {
                format!("\"{}\"", n.replace('"', "\"\""))
            } else {
                n
            }
        })
        .collect();
    s.push_str(&names.join(","));
    s.push('\n');
    for i in 0..frame.n_events() {
        for (j, c) in frame.columns().iter().enumerate() {
            if j > 0 {
                s.push(',');
            }
            let v = f64::from(c.data[i]);
            match time {
                Some((t, step)) if t == c.meta.name => s.push_str(&format_g9(v * step)),
                _ => s.push_str(&format_g9(v)),
            }
        }
        s.push('\n');
    }
    s
}
