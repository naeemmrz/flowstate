//! Helios Gaussian-parameter and `Event_length` filters, and the `Time` unit hint.

use flowstate_frame::{EventFrame, bitset::Bitset};
use serde::{Deserialize, Serialize};

use crate::CytofError;
use crate::linalg::median;

/// Inclusive `[lo, hi]` bounds per parameter; `None` leaves the parameter unconstrained.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct GaussianFilter {
    pub event_length: Option<[f32; 2]>,
    pub center: Option<[f32; 2]>,
    pub offset: Option<[f32; 2]>,
    pub width: Option<[f32; 2]>,
    pub residual: Option<[f32; 2]>,
}

const NAMES: [&str; 5] = ["Event_length", "Center", "Offset", "Width", "Residual"];

fn bounds(f: &GaussianFilter) -> [Option<[f32; 2]>; 5] {
    [f.event_length, f.center, f.offset, f.width, f.residual]
}

/// Lower-case ASCII letters and digits only, so `Event_length`, `Event Length` and `EventLength` match.
fn norm(name: &str) -> String {
    name.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn column<'a>(frame: &'a EventFrame, name: &str) -> Option<&'a [f32]> {
    let want = norm(name);
    frame
        .columns()
        .iter()
        .find(|c| norm(&c.meta.name) == want)
        .map(|c| c.data.as_slice())
}

/// Helios pulse parameters the Gaussian filter needs that the frame lacks (empty = all present).
pub fn missing_gaussian_params(frame: &EventFrame) -> Vec<&'static str> {
    NAMES
        .iter()
        .copied()
        .filter(|n| column(frame, n).is_none())
        .collect()
}

/// User-facing refusal for a frame without (some of) the Gaussian pulse parameters.
pub fn missing_gaussian_message(missing: &[&str]) -> String {
    format!(
        "The Gaussian filter needs the CyTOF (Helios) pulse parameters Event_length, Center, \
         Offset, Width and Residual. This sample has no {}, so it does not look like a CyTOF file; \
         nothing was filtered.",
        missing.join(", ")
    )
}

/// Events inside every specified bound. NaN values fail a bound that applies to their column.
pub fn gaussian_filter(frame: &EventFrame, f: &GaussianFilter) -> Result<Bitset, CytofError> {
    let n = frame.n_events();
    let mut keep = Bitset::ones(n);
    for (name, b) in NAMES.iter().zip(bounds(f)) {
        let Some([lo, hi]) = b else { continue };
        let col = column(frame, name)
            .ok_or_else(|| CytofError::Invalid(missing_gaussian_message(&[*name])))?;
        for (i, &x) in col.iter().enumerate() {
            if !(x >= lo && x <= hi) {
                keep.clear(i);
            }
        }
    }
    Ok(keep)
}

/// Data-driven bounds: median +- `n_mad` robust SDs per parameter present in the frame; `Residual`
/// is bounded above only (a poor Gaussian fit has a large residual).
pub fn auto_gaussian_filter(frame: &EventFrame, n_mad: f64) -> GaussianFilter {
    let robust = |name: &str, two_sided: bool| -> Option<[f32; 2]> {
        let col = column(frame, name)?;
        let mut v: Vec<f64> = col
            .iter()
            .filter(|x| x.is_finite())
            .map(|&x| x as f64)
            .collect();
        let med = median(&mut v)?;
        let mut dev: Vec<f64> = v.iter().map(|x| (x - med).abs()).collect();
        let mad = median(&mut dev)? * 1.4826;
        let lo = if two_sided {
            (med - n_mad * mad) as f32
        } else {
            f32::NEG_INFINITY
        };
        Some([lo, (med + n_mad * mad) as f32])
    };
    GaussianFilter {
        event_length: robust("Event_length", true),
        center: robust("Center", true),
        offset: robust("Offset", true),
        width: robust("Width", true),
        residual: robust("Residual", false),
    }
}

/// Seconds per `Time` unit, guessed from the largest value: Helios writes milliseconds, older
/// exports seconds. Runs longer than ~28 h in seconds are implausible, so a maximum above 1e5 means ms.
pub fn time_scale_hint(frame: &EventFrame) -> Option<f64> {
    let t = column(frame, "Time")?;
    let max = t
        .iter()
        .copied()
        .filter(|x| x.is_finite())
        .fold(f32::NEG_INFINITY, f32::max);
    if !max.is_finite() {
        return None;
    }
    Some(if max > 1.0e5 { 1.0e-3 } else { 1.0 })
}

#[cfg(test)]
mod tests {
    use super::*;
    use flowstate_frame::ColumnMeta;

    fn frame(cols: &[(&str, Vec<f32>)]) -> EventFrame {
        let mut f = EventFrame::new(cols[0].1.len());
        for (n, d) in cols {
            f.push_column(
                ColumnMeta {
                    name: (*n).into(),
                    stain: None,
                    range: None,
                },
                d.clone(),
            )
            .unwrap();
        }
        f
    }

    #[test]
    fn bounds_and_missing_column() {
        let f = frame(&[
            ("Event_length", vec![10.0, 50.0, 12.0]),
            ("Time", vec![0.0, 1.0, 2.0]),
        ]);
        let k = gaussian_filter(
            &f,
            &GaussianFilter {
                event_length: Some([8.0, 20.0]),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(k.iter_ones().collect::<Vec<_>>(), vec![0, 2]);
        let err = gaussian_filter(
            &f,
            &GaussianFilter {
                width: Some([0.0, 1.0]),
                ..Default::default()
            },
        );
        assert!(matches!(err, Err(CytofError::Invalid(m)) if m.contains("Width")));
        assert_eq!(
            missing_gaussian_params(&f),
            vec!["Center", "Offset", "Width", "Residual"]
        );
        let g = frame(&[
            ("Event Length", vec![1.0]),
            ("center", vec![1.0]),
            ("Offset", vec![1.0]),
            ("WIDTH", vec![1.0]),
            ("Residual", vec![1.0]),
        ]);
        assert!(missing_gaussian_params(&g).is_empty());
    }

    #[test]
    fn auto_bounds_drop_outliers_and_time_hint() {
        let mut len: Vec<f32> = (0..200).map(|i| 20.0 + (i % 5) as f32).collect();
        len[7] = 500.0;
        let mut res: Vec<f32> = (0..200).map(|i| 1.0 + (i % 3) as f32 * 0.1).collect();
        res[9] = 90.0;
        let f = frame(&[
            ("Event_length", len),
            ("Residual", res),
            ("Time", (0..200).map(|i| i as f32 * 4000.0).collect()),
        ]);
        let g = auto_gaussian_filter(&f, 4.0);
        let keep = gaussian_filter(&f, &g).unwrap();
        assert!(!keep.get(7) && !keep.get(9));
        assert_eq!(keep.count(), 198);
        assert_eq!(time_scale_hint(&f), Some(1.0e-3));
    }
}
