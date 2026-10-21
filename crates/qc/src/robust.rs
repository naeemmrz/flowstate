//! Robust location/scale helpers shared by the QC detectors. All deterministic.

/// Median of a slice, reordering it. `None` for empty input.
pub(crate) fn median_in_place(v: &mut [f64]) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    let n = v.len();
    let mid = n / 2;
    let (lo, hi, _) = v.select_nth_unstable_by(mid, f64::total_cmp);
    let hi = *hi;
    if n % 2 == 1 {
        Some(hi)
    } else {
        let lo_max = lo.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        Some(0.5 * (lo_max + hi))
    }
}

/// Lower `q`-quantile (nearest rank), reordering the slice. `None` for empty input.
pub(crate) fn quantile_in_place(v: &mut [f64], q: f64) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    let k = ((v.len() - 1) as f64 * q.clamp(0.0, 1.0)).round() as usize;
    let (_, x, _) = v.select_nth_unstable_by(k, f64::total_cmp);
    Some(*x)
}

pub(crate) fn median(v: &[f64]) -> Option<f64> {
    let mut c = v.to_vec();
    median_in_place(&mut c)
}

/// Median and MAD scaled to a normal sigma (x1.4826).
pub(crate) fn median_sigma(v: &[f64]) -> Option<(f64, f64)> {
    let m = median(v)?;
    let mut dev: Vec<f64> = v.iter().map(|x| (x - m).abs()).collect();
    let mad = median_in_place(&mut dev)?;
    Some((m, 1.4826 * mad))
}

/// Iterative robust outlier flags: a value is flagged when it lies more than
/// `k * max(sigma, sigma_floor)` from the median of the currently unflagged values *and*
/// more than `min_abs_dev` away. The median/MAD are recomputed on the survivors until the set
/// is stable (at most 10 passes), so a large anomaly cannot hide itself by inflating the scale.
pub(crate) fn iterative_outliers(
    values: &[f64],
    k: f64,
    sigma_floor: f64,
    min_abs_dev: f64,
    two_sided: bool,
) -> Vec<bool> {
    let n = values.len();
    let mut flagged = vec![false; n];
    for _ in 0..10 {
        let good: Vec<f64> = values
            .iter()
            .zip(&flagged)
            .filter(|&(v, f)| !*f && v.is_finite())
            .map(|(v, _)| *v)
            .collect();
        let Some((med, sigma)) = median_sigma(&good) else {
            break;
        };
        let thr = (k * sigma.max(sigma_floor)).max(min_abs_dev);
        let next: Vec<bool> = values
            .iter()
            .map(|&v| {
                if !v.is_finite() {
                    return false;
                }
                let d = v - med;
                if two_sided { d.abs() > thr } else { d > thr }
            })
            .collect();
        if next == flagged {
            break;
        }
        flagged = next;
    }
    flagged
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn medians() {
        assert_eq!(median(&[3.0, 1.0, 2.0]), Some(2.0));
        assert_eq!(median(&[4.0, 1.0, 2.0, 3.0]), Some(2.5));
        assert_eq!(median(&[]), None);
    }

    #[test]
    fn outliers_found_and_clean_data_untouched() {
        let mut v: Vec<f64> = (0..100).map(|i| 10.0 + (i % 5) as f64 * 0.1).collect();
        assert!(
            iterative_outliers(&v, 4.0, 0.0, 0.0, true)
                .iter()
                .all(|f| !f)
        );
        v[40] = 50.0;
        v[41] = 55.0;
        let f = iterative_outliers(&v, 4.0, 0.0, 0.0, true);
        assert!(f[40] && f[41]);
        assert_eq!(f.iter().filter(|x| **x).count(), 2);
    }
}
