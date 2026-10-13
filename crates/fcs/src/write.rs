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
/// ones (offsets, `$PAR`, `$TOT`, `$DATATYPE`, `$BYTEORD`, `$MODE`, `$PnN/B/E/G`), which are regenerated.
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
                "N" | "B" | "E" | "G" => continue,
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

/// CSV with one header row of `$PnN` names and one row per event.
pub fn write_csv(frame: &EventFrame) -> String {
    let mut s = String::new();
    let names: Vec<String> = frame
        .columns()
        .iter()
        .map(|c| {
            let n = &c.meta.name;
            if n.contains([',', '"', '\n']) {
                format!("\"{}\"", n.replace('"', "\"\""))
            } else {
                n.clone()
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
            s.push_str(&c.data[i].to_string());
        }
        s.push('\n');
    }
    s
}
