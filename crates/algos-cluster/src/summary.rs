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

/// Linear-interpolated quantile (numpy default) of an unsorted slice; reorders it.
fn quantile_in_place(v: &mut [f32], q: f64) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(f32::total_cmp);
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

/// Marker Enrichment Modeling (Diggins et al. 2017, cytoMEM). Each cluster (pop) is compared with
/// all other events (ref): `MEM = |MAG_pop - MAG_ref| + IQR_ref / IQR_pop - 1`, negated when
/// `MAG_pop < MAG_ref`, where MAG is the median. IQRs below the median population IQR (cytoMEM's
/// automatic threshold) are raised to it so near-constant markers don't explode the ratio. Scores
/// are then scaled by `10 / max |MEM|` over the whole matrix, giving `[-10, 10]`.
/// Feed it transformed data (e.g. arcsinh) so medians and IQRs are comparable across markers.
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
    let mut pop: Vec<f32> = Vec::new();
    let mut rest: Vec<f32> = Vec::new();
    for c in 0..nc {
        for j in 0..d {
            pop.clear();
            rest.clear();
            for i in 0..n {
                let v = data[i * d + j];
                if labels[i] as usize == c {
                    pop.push(v);
                } else {
                    rest.push(v);
                }
            }
            if pop.is_empty() {
                continue;
            }
            if rest.is_empty() {
                rest.extend_from_slice(&pop);
            }
            let mp = quantile_in_place(&mut pop, 0.5);
            let mr = quantile_in_place(&mut rest, 0.5);
            let iqr_p = quantile_in_place(&mut pop, 0.75) - quantile_in_place(&mut pop, 0.25);
            let iqr_r = quantile_in_place(&mut rest, 0.75) - quantile_in_place(&mut rest, 0.25);
            stats[c * d + j] = Some([mp, mr, iqr_p, iqr_r]);
        }
    }
    let mut iqrs: Vec<f32> = stats.iter().flatten().map(|s| s[2] as f32).collect();
    let thresh = quantile_in_place(&mut iqrs, 0.5).max(1e-9);
    let raw: Vec<f64> = stats
        .iter()
        .map(|s| {
            s.map_or(0.0, |[mp, mr, ip, ir]| {
                let m = (mp - mr).abs() + ir.max(thresh) / ip.max(thresh) - 1.0;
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
        // one marker; pop = {4, 5, 6, 7} (median 5.5, IQR 1.5), ref = {0, 1, 2, 3, 4, 5, 6, 7}
        // minus pop = {0, 1, 2, 3} (median 1.5, IQR 1.5). Threshold = median pop IQR over both
        // clusters = 1.5. MEM(pop) = |5.5 - 1.5| + 1.5 / 1.5 - 1 = 4; MEM(ref cluster) = -4.
        // Marker 2: pop = {0, 0, 0, 10} (median 0, IQR 2.5), other = {0, 1, 2, 3} (median 1.5, IQR 1.5).
        let x0 = [4.0, 5.0, 6.0, 7.0, 0.0, 1.0, 2.0, 3.0];
        let x1 = [0.0, 0.0, 0.0, 10.0, 0.0, 1.0, 2.0, 3.0];
        let data: Vec<f32> = x0.iter().zip(&x1).flat_map(|(&a, &b)| [a, b]).collect();
        let labels = [0, 0, 0, 0, 1, 1, 1, 1];
        let m = mem_scores(&data, 8, 2, &labels).unwrap();
        // pop IQRs: c0 = [1.5, 2.5], c1 = [1.5, 1.5] -> threshold (median) 1.5
        // c0,m0: |5.5-1.5| + 1.5/1.5 - 1 = 4
        // c0,m1: -(|0-1.5| + 1.5/2.5 - 1) = -1.1
        // c1,m0: -(4 + 0) = -4
        // c1,m1: 1.5 + 2.5/1.5 - 1 = 2.1667
        let raw = [4.0, -1.1, -4.0, 1.5 + 2.5 / 1.5 - 1.0];
        for (got, want) in m.scores.iter().zip(raw) {
            assert!(
                (*got as f64 - want * 10.0 / 4.0).abs() < 1e-5,
                "{got} vs {want}"
            );
        }
        assert_eq!(m.scores[0], 10.0);
    }
}
