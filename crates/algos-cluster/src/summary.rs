use crate::ClusterError;
use crate::util::check_data;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClusterSummary {
    pub n_clusters: usize,
    pub counts: Vec<u32>,
    /// `n_clusters * d` per-cluster medians; empty clusters hold 0.
    pub medians: Vec<f32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemScores {
    pub n_clusters: usize,
    /// `n_clusters * d` marker enrichment scores in `[-10, 10]`.
    pub scores: Vec<f32>,
}

fn check_labels(labels: &[u32], n: usize) -> Result<usize, ClusterError> {
    if labels.len() != n {
        return Err(ClusterError::Shape {
            expected: n,
            got: labels.len(),
        });
    }
    Ok(labels.iter().copied().max().map_or(0, |m| m as usize + 1))
}

fn median_in_place(v: &mut [f32]) -> f32 {
    if v.is_empty() {
        return 0.0;
    }
    let mid = v.len() / 2;
    v.select_nth_unstable_by(mid, f32::total_cmp);
    let hi = v[mid];
    if v.len() % 2 == 1 {
        hi
    } else {
        let lo = v[..mid].iter().copied().fold(f32::NEG_INFINITY, f32::max);
        (lo + hi) / 2.0
    }
}

/// Linear-interpolated quantile (numpy default, R type 7) of a sorted slice.
fn quantile_sorted(v: &[f32], q: f64) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    let pos = q * (v.len() - 1) as f64;
    let (lo, hi) = (pos.floor() as usize, pos.ceil() as usize);
    v[lo] as f64 + (v[hi] as f64 - v[lo] as f64) * (pos - lo as f64)
}

/// Per-cluster, per-marker medians and counts.
pub fn cluster_medians(
    data: &[f32],
    n: usize,
    d: usize,
    labels: &[u32],
) -> Result<ClusterSummary, ClusterError> {
    check_data(data, n, d)?;
    let nc = check_labels(labels, n)?;
    let mut members: Vec<Vec<usize>> = vec![Vec::new(); nc];
    for (i, &l) in labels.iter().enumerate() {
        members[l as usize].push(i);
    }
    let mut medians = vec![0f32; nc * d];
    let mut buf: Vec<f32> = Vec::new();
    for (c, rows) in members.iter().enumerate() {
        for j in 0..d {
            buf.clear();
            buf.extend(rows.iter().map(|&i| data[i * d + j]));
            medians[c * d + j] = median_in_place(&mut buf);
        }
    }
    Ok(ClusterSummary {
        n_clusters: nc,
        counts: members.iter().map(|m| m.len() as u32).collect(),
        medians,
    })
}

/// cytoMEM's default IQR threshold (`IQR.thresh = NULL` -> 0.5, on the asinh scale).
pub const MEM_IQR_FLOOR: f64 = 0.5;

/// Marker Enrichment Modeling, as in cytoMEM's `MEM()` with its defaults (Diggins et al. 2017).
/// Each cluster (pop) is compared with all other events (ref). MAG is the absolute median, IQR the
/// type-7 interquartile range; both IQRs are raised to [`MEM_IQR_FLOOR`]. Then
/// `MEM = |MAG_pop - MAG_ref| + max(IQR_ref / IQR_pop - 1, 0)`, negated when `MAG_pop < MAG_ref`,
/// and scaled by `10 / max |MEM|` over the whole matrix, giving `[-10, 10]` (unrounded; cytoMEM
/// rounds only for heatmap labels). Feed it asinh(x / cofactor) of compensated values (cofactor
/// 150 fluorescence, 5 mass), the scale the threshold is defined on.
pub fn mem_scores(
    data: &[f32],
    n: usize,
    d: usize,
    labels: &[u32],
) -> Result<MemScores, ClusterError> {
    check_data(data, n, d)?;
    let nc = check_labels(labels, n)?;
    // (mag_pop, mag_ref, iqr_pop, iqr_ref) per cluster x marker; None for empty clusters
    let mut stats: Vec<Option<[f64; 4]>> = vec![None; nc * d];
    let mut pairs: Vec<(f32, u32)> = Vec::with_capacity(n);
    let mut pop: Vec<f32> = Vec::new();
    let mut rest: Vec<f32> = Vec::new();
    for j in 0..d {
        // one sort per marker; each cluster and its complement are then sorted subsequences
        pairs.clear();
        pairs.extend((0..n).map(|i| (data[i * d + j], labels[i])));
        pairs.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
        for c in 0..nc {
            pop.clear();
            rest.clear();
            for &(v, l) in &pairs {
                if l as usize == c {
                    pop.push(v);
                } else {
                    rest.push(v);
                }
            }
            if pop.is_empty() {
                continue;
            }
            let r = if rest.is_empty() { &pop } else { &rest };
            let iqr = |v: &[f32]| quantile_sorted(v, 0.75) - quantile_sorted(v, 0.25);
            stats[c * d + j] = Some([
                quantile_sorted(&pop, 0.5).abs(),
                quantile_sorted(r, 0.5).abs(),
                iqr(&pop),
                iqr(r),
            ]);
        }
    }
    let thresh = MEM_IQR_FLOOR;
    let raw: Vec<f64> = stats
        .iter()
        .map(|s| {
            s.map_or(0.0, |[mp, mr, ip, ir]| {
                let iqr_comp = (ir.max(thresh) / ip.max(thresh) - 1.0).max(0.0);
                let m = (mp - mr).abs() + iqr_comp;
                if mp < mr { -m } else { m }
            })
        })
        .collect();
    let max = raw.iter().fold(0f64, |a, v| a.max(v.abs()));
    let scores = raw
        .iter()
        .map(|&v| {
            if max > 0.0 {
                (v * 10.0 / max) as f32
            } else {
                0.0
            }
        })
        .collect();
    Ok(MemScores {
        n_clusters: nc,
        scores,
    })
}

/// Adjusted Rand index between two labellings of the same events (1 = identical partitions).
pub fn adjusted_rand_index(a: &[u32], b: &[u32]) -> f64 {
    assert_eq!(a.len(), b.len(), "label vectors must have equal length");
    let n = a.len() as f64;
    if a.len() < 2 {
        return 1.0;
    }
    let mut table: std::collections::HashMap<(u32, u32), f64> = Default::default();
    let mut ra: std::collections::HashMap<u32, f64> = Default::default();
    let mut rb: std::collections::HashMap<u32, f64> = Default::default();
    for (&x, &y) in a.iter().zip(b) {
        *table.entry((x, y)).or_default() += 1.0;
        *ra.entry(x).or_default() += 1.0;
        *rb.entry(y).or_default() += 1.0;
    }
    let c2 = |v: f64| v * (v - 1.0) / 2.0;
    let sum_ij: f64 = table.values().map(|&v| c2(v)).sum();
    let sum_a: f64 = ra.values().map(|&v| c2(v)).sum();
    let sum_b: f64 = rb.values().map(|&v| c2(v)).sum();
    let expected = sum_a * sum_b / c2(n);
    let max = 0.5 * (sum_a + sum_b);
    if (max - expected).abs() < f64::EPSILON {
        return 1.0;
    }
    (sum_ij - expected) / (max - expected)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mem_matches_hand_computed_reference() {
        // Marker 0: pop = {4, 5, 6, 7} (median 5.5, IQR 1.5), other = {0, 1, 2, 3} (median 1.5,
        // IQR 1.5): MEM(c0) = |5.5 - 1.5| + 1.5 / 1.5 - 1 = 4; MEM(c1) = -4.
        // Marker 1: c0 = {0, 0, 0, 0.4} (median 0, IQR 0.1 -> floor 0.5), c1 = {0, 1, 2, 3}
        // (median 1.5, IQR 1.5). c0: -(|0 - 1.5| + 1.5 / 0.5 - 1) = -3.5;
        // c1: |1.5 - 0| + max(0.5 / 1.5 - 1, 0) = 1.5 (cytoMEM clips a negative IQR term to 0).
        let x0 = [4.0, 5.0, 6.0, 7.0, 0.0, 1.0, 2.0, 3.0];
        let x1 = [0.0, 0.0, 0.0, 0.4, 0.0, 1.0, 2.0, 3.0];
        let data: Vec<f32> = x0.iter().zip(&x1).flat_map(|(&a, &b)| [a, b]).collect();
        let labels = [0, 0, 0, 0, 1, 1, 1, 1];
        let m = mem_scores(&data, 8, 2, &labels).unwrap();
        let raw = [4.0, -3.5, -4.0, 1.5];
        for (got, want) in m.scores.iter().zip(raw) {
            assert!(
                (*got as f64 - want * 10.0 / 4.0).abs() < 1e-5,
                "{got} vs {want}"
            );
        }
        assert_eq!(m.scores[0], 10.0);
    }

    #[test]
    fn mem_on_asinh_scale_hand_computed() {
        // Raw fluorescence, asinh(x / 150): pop = 150 * sinh({3, 4, 5}), other = 150 * sinh({0, 0.2, 0.4}).
        // pop: median 4, IQR 1 (4.5 - 3.5); other: median 0.2, IQR 0.2 -> floor 0.5.
        // MEM(pop) = |4 - 0.2| + max(0.5 / 1 - 1, 0) = 3.8; MEM(other) = -(3.8 + 1 / 0.5 - 1) = -4.8.
        let raw: Vec<f32> = [3.0f32, 4.0, 5.0, 0.0, 0.2, 0.4]
            .iter()
            .map(|v| 150.0 * v.sinh())
            .collect();
        let t: Vec<f32> = raw.iter().map(|x| (x / 150.0).asinh()).collect();
        let m = mem_scores(&t, 6, 1, &[0, 0, 0, 1, 1, 1]).unwrap();
        let (a, b) = (3.8f64, -4.8f64);
        assert!(
            (m.scores[0] as f64 - a * 10.0 / 4.8).abs() < 1e-4,
            "{:?}",
            m.scores
        );
        assert!(
            (m.scores[1] as f64 - b * 10.0 / 4.8).abs() < 1e-4,
            "{:?}",
            m.scores
        );
    }

    #[test]
    fn mem_uses_absolute_medians_like_cytomem() {
        // cytoMEM takes MAG = |median|. Marker values: pop {-3, -2, -1} (|median| 2, IQR 1),
        // other {0, 0.1, 0.2} (|median| 0.1, IQR 0.1 -> 0.5).
        // pop: |2 - 0.1| + max(0.5 / 1 - 1, 0) = 1.9; other: -(1.9 + 1 / 0.5 - 1) = -2.9.
        let t = [-3.0f32, -2.0, -1.0, 0.0, 0.1, 0.2];
        let m = mem_scores(&t, 6, 1, &[0, 0, 0, 1, 1, 1]).unwrap();
        assert!(
            (m.scores[0] as f64 - 1.9 * 10.0 / 2.9).abs() < 1e-4,
            "{:?}",
            m.scores
        );
        assert!((m.scores[1] as f64 + 10.0).abs() < 1e-4, "{:?}", m.scores);
    }
}
