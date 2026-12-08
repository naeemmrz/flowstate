//! FlowJo-style axis ticks. All tick values are in scale space; labels are in raw units.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Tick {
    pub value: f64,
    pub label: String,
    pub major: bool,
}

const SUPERSCRIPT: [char; 10] = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'];

pub fn pow10_label(k: i32, negative: bool) -> String {
    let sign = if negative { "-" } else { "" };
    match k {
        0 => format!("{sign}1"),
        1 => format!("{sign}10"),
        _ => {
            let sup: String = k
                .to_string()
                .chars()
                .map(|c| match c {
                    '-' => '⁻',
                    d => SUPERSCRIPT[d.to_digit(10).unwrap_or(0) as usize],
                })
                .collect();
            format!("{sign}10{sup}")
        }
    }
}

/// Ticks for log-like scales (logicle, biex, log, asinh): `0`, `±10^k` majors, `m·10^k` minors.
pub fn decade_ticks(
    apply: &dyn Fn(f64) -> f64,
    invert: &dyn Fn(f64) -> f64,
    lo: f64,
    hi: f64,
    kmax: i32,
    include_zero: bool,
    include_negative: bool,
) -> Vec<Tick> {
    let span = hi - lo;
    if span.is_nan() || span <= 0.0 || !span.is_finite() {
        return Vec::new();
    }
    let inside = |s: f64| s.is_finite() && s >= lo - 1e-12 && s <= hi + 1e-12;
    let mut out = Vec::new();
    let zero_s = apply(0.0);
    if include_zero && inside(zero_s) {
        out.push(Tick {
            value: zero_s,
            label: "0".into(),
            major: true,
        });
    }
    let faithful = |v: f64, s: f64| (invert(s) - v).abs() <= 1e-6 * v.abs() + 1e-9;
    for sign in [1.0f64, -1.0] {
        if sign < 0.0 && !include_negative {
            continue;
        }
        let mut last = zero_s;
        for k in 0..=kmax {
            let v = sign * 10f64.powi(k);
            let s = apply(v);
            if !s.is_finite() || !faithful(v, s) {
                continue;
            }
            let next = apply(sign * 10f64.powi(k + 1));
            let decade_px = (next - s).abs() / span;
            let moved = (s - last).abs() / span;
            let is_major = moved >= 0.045 && inside(s) && (k >= 1 || sign > 0.0);
            if is_major {
                out.push(Tick {
                    value: s,
                    label: pow10_label(k, sign < 0.0),
                    major: true,
                });
                last = s;
            }
            if decade_px >= 0.06 {
                for m in 2..=9 {
                    let vm = sign * m as f64 * 10f64.powi(k);
                    let sm = apply(vm);
                    if faithful(vm, sm) && inside(sm) && (sm - zero_s).abs() / span > 0.01 {
                        out.push(Tick {
                            value: sm,
                            label: String::new(),
                            major: false,
                        });
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| a.value.total_cmp(&b.value));
    out.dedup_by(|a, b| (a.value - b.value).abs() < 1e-9);
    out
}

pub fn si_label(v: f64) -> String {
    if v == 0.0 {
        return "0".into();
    }
    let a = v.abs();
    let (scaled, suffix) = if a >= 1e6 {
        (v / 1e6, "M")
    } else if a >= 1e3 {
        (v / 1e3, "K")
    } else {
        (v, "")
    };
    let mut s = format!("{scaled:.3}");
    if s.contains('.') {
        s = s.trim_end_matches('0').trim_end_matches('.').to_string();
    }
    format!("{s}{suffix}")
}

/// 1-2-5 ticks for a linear scale; majors ~every `step`, minors at step/5 (or step/2 for 5·10^k).
pub fn linear_ticks(lo: f64, hi: f64) -> Vec<Tick> {
    let span = hi - lo;
    if span.is_nan() || span <= 0.0 || !span.is_finite() {
        return Vec::new();
    }
    let raw = span / 6.0;
    let mag = libm::pow(10.0, libm::log10(raw).floor());
    let norm = raw / mag;
    let step = mag
        * if norm < 1.5 {
            1.0
        } else if norm < 3.5 {
            2.0
        } else if norm < 7.5 {
            5.0
        } else {
            10.0
        };
    let minor_div = if (step / mag - 5.0).abs() < 1e-9 || (step / mag - 1.0).abs() < 1e-9 {
        5.0
    } else {
        4.0
    };
    let minor = step / minor_div;
    let mut out = Vec::new();
    let first = (lo / minor).ceil() as i64;
    let last = (hi / minor).floor() as i64;
    for i in first..=last {
        let v = i as f64 * minor;
        let major = ((v / step).round() * step - v).abs() < step * 1e-9;
        out.push(Tick {
            value: v,
            label: if major { si_label(v) } else { String::new() },
            major,
        });
    }
    out
}
