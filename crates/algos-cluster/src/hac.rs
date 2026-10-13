use crate::util::{check_data, relabel_first_appearance, rng, sqdist, tick};
use crate::{ClusterError, Progress};
use rand::seq::SliceRandom;

/// Average-linkage agglomerative clustering on a symmetric `m x m` distance matrix, cut at `k`
/// clusters. O(m^3); intended for FlowSOM codebooks (m in the hundreds). Labels follow first appearance.
pub fn hac_average(dist: &[f64], m: usize, k: usize) -> Vec<u32> {
    let k = k.clamp(1, m.max(1));
    let mut d = dist.to_vec();
    let mut size = vec![1.0f64; m];
    let mut active: Vec<bool> = vec![true; m];
    let mut label: Vec<u32> = (0..m as u32).collect();
    let mut n_active = m;
    while n_active > k {
        let (mut bi, mut bj, mut bd) = (0, 0, f64::INFINITY);
        for i in 0..m {
            if !active[i] {
                continue;
            }
            for j in i + 1..m {
                if active[j] && d[i * m + j] < bd {
                    bd = d[i * m + j];
                    bi = i;
                    bj = j;
                }
            }
        }
        for x in 0..m {
            if active[x] && x != bi && x != bj {
                let v =
                    (size[bi] * d[bi * m + x] + size[bj] * d[bj * m + x]) / (size[bi] + size[bj]);
                d[bi * m + x] = v;
                d[x * m + bi] = v;
            }
        }
        size[bi] += size[bj];
        active[bj] = false;
        for l in label.iter_mut() {
            if *l == bj as u32 {
                *l = bi as u32;
            }
        }
        n_active -= 1;
    }
    relabel_first_appearance(&label)
}

fn euclid_matrix(codes: &[f32], m: usize, d: usize) -> Vec<f64> {
    let mut out = vec![0.0; m * m];
    for i in 0..m {
        for j in i + 1..m {
            let v = (sqdist(&codes[i * d..(i + 1) * d], &codes[j * d..(j + 1) * d]) as f64).sqrt();
            out[i * m + j] = v;
            out[j * m + i] = v;
        }
    }
    out
}

/// Metaclustering of node codebooks by average-linkage HAC on Euclidean distance.
pub fn metacluster_hac(
    codes: &[f32],
    m: usize,
    d: usize,
    k: usize,
) -> Result<Vec<u32>, ClusterError> {
    check_data(codes, m, d)?;
    if k == 0 {
        return Err(ClusterError::InvalidParam("k must be at least 1".into()));
    }
    Ok(hac_average(&euclid_matrix(codes, m, d), m, k))
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ConsensusParams {
    pub k: usize,
    pub reps: usize,
    /// Fraction of nodes drawn per resample, in `(0, 1]` (ConsensusClusterPlus uses 0.8-0.9).
    pub fraction: f64,
    pub seed: u64,
}

/// ConsensusClusterPlus-style metaclustering: `reps` resamples of a `fraction` of the nodes are each
/// cut into `k` HAC clusters, co-membership frequencies form a consensus matrix, and a final HAC
/// on `1 - consensus` gives the labels.
pub fn metacluster_consensus(
    codes: &[f32],
    m: usize,
    d: usize,
    params: &ConsensusParams,
    progress: Progress<'_>,
) -> Result<Vec<u32>, ClusterError> {
    let ConsensusParams {
        k,
        reps,
        fraction,
        seed,
    } = *params;
    check_data(codes, m, d)?;
    if k == 0 || reps == 0 || !(fraction > 0.0 && fraction <= 1.0) {
        return Err(ClusterError::InvalidParam(
            "need k >= 1, reps >= 1, 0 < fraction <= 1".into(),
        ));
    }
    let full = euclid_matrix(codes, m, d);
    let mut r = rng(seed);
    let take = ((m as f64 * fraction).ceil() as usize).clamp(k.min(m), m);
    let mut together = vec![0f64; m * m];
    let mut sampled = vec![0f64; m * m];
    let mut idx: Vec<usize> = (0..m).collect();
    for rep in 0..reps {
        tick(progress, rep as f32 / reps as f32)?;
        idx.shuffle(&mut r);
        let mut sub: Vec<usize> = idx[..take].to_vec();
        sub.sort_unstable();
        let s = sub.len();
        let mut dm = vec![0.0; s * s];
        for (a, &i) in sub.iter().enumerate() {
            for (b, &j) in sub.iter().enumerate() {
                dm[a * s + b] = full[i * m + j];
            }
        }
        let lab = hac_average(&dm, s, k);
        for a in 0..s {
            for b in 0..s {
                sampled[sub[a] * m + sub[b]] += 1.0;
                if lab[a] == lab[b] {
                    together[sub[a] * m + sub[b]] += 1.0;
                }
            }
        }
    }
    let mut dist = vec![0.0; m * m];
    for i in 0..m {
        for j in 0..m {
            if i != j {
                let c = if sampled[i * m + j] > 0.0 {
                    together[i * m + j] / sampled[i * m + j]
                } else {
                    0.0
                };
                dist[i * m + j] = 1.0 - c;
            }
        }
    }
    tick(progress, 1.0)?;
    Ok(hac_average(&dist, m, k))
}
