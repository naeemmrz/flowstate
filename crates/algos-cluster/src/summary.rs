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

/// Marker Enrichment Modeling (Diggins et al. 2017). Each cluster is compared with all other
/// events: `sign(Δmedian) * (|Δmedian| + IQR term)`, where the IQR term is `r - 1` for
/// `r = IQR_ref / IQR_pop >= 1` and `-(1/r - 1)` otherwise. Scores are clipped to `[-10, 10]`.
/// Feed it transformed data (e.g. arcsinh) so medians and IQRs are comparable across markers.
pub fn mem_scores(
    data: &[f32],
    n: usize,
    d: usize,
    labels: &[u32],
) -> Result<MemScores, ClusterError> {
    check_data(data, n, d)?;
    let nc = check_labels(labels, n)?;
    let mut scores = vec![0f32; nc * d];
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
            let (mp, mr) = (
                quantile_in_place(&mut pop, 0.5),
                quantile_in_place(&mut rest, 0.5),
            );
            let iqr_p =
                (quantile_in_place(&mut pop, 0.75) - quantile_in_place(&mut pop, 0.25)).max(1e-9);
            let iqr_r =
                (quantile_in_place(&mut rest, 0.75) - quantile_in_place(&mut rest, 0.25)).max(1e-9);
            let ratio = iqr_r / iqr_p;
            let iqr_term = if ratio >= 1.0 {
                ratio - 1.0
            } else {
                -(1.0 / ratio - 1.0)
            };
            let delta = mp - mr;
            let mem = delta.signum() * (delta.abs() + iqr_term);
            scores[c * d + j] = if delta == 0.0 {
                0.0
            } else {
                mem.clamp(-10.0, 10.0) as f32
            };
        }
    }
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
