use crate::util::{check_data, rng, sqdist, tick};
use crate::{ClusterError, Progress};
use rand::Rng;

#[derive(Debug, Clone, PartialEq)]
pub struct KMeans {
    pub labels: Vec<u32>,
    /// `k * d` row-major centres.
    pub centers: Vec<f32>,
    /// Effective k (clamped to `n`).
    pub k: usize,
    pub iterations: usize,
    pub inertia: f64,
}

/// Lloyd's k-means with k-means++ seeding. `k > n` is clamped to `n`.
pub fn kmeans(
    data: &[f32],
    n: usize,
    d: usize,
    k: usize,
    seed: u64,
    max_iter: usize,
    progress: Progress<'_>,
) -> Result<Vec<u32>, ClusterError> {
    Ok(kmeans_full(data, n, d, k, seed, max_iter, progress)?.labels)
}

/// Independent k-means++ restarts; the run with the lowest inertia wins (like scikit-learn `n_init`).
const RESTARTS: u64 = 5;
/// Above this many events a single run is used (sklearn `n_init='auto'` logic): restarts matter little
/// on large data and cost a multiple of the runtime.
const SINGLE_RUN_ABOVE: usize = 50_000;
/// Stop Lloyd iterations once at most this fraction of events changed cluster.
const STOP_FRACTION: f64 = 0.001;

pub fn kmeans_full(
    data: &[f32],
    n: usize,
    d: usize,
    k: usize,
    seed: u64,
    max_iter: usize,
    progress: Progress<'_>,
) -> Result<KMeans, ClusterError> {
    check_data(data, n, d)?;
    if k == 0 {
        return Err(ClusterError::InvalidParam("k must be at least 1".into()));
    }
    let mut best: Option<KMeans> = None;
    let restarts = if n > SINGLE_RUN_ABOVE { 1 } else { RESTARTS };
    for restart in 0..restarts {
        let mut sub = |f: f32| progress((restart as f32 + f) / restarts as f32);
        let run = lloyd(
            data,
            n,
            d,
            k,
            seed.wrapping_add(restart.wrapping_mul(0x9E37_79B9_7F4A_7C15)),
            max_iter,
            &mut sub,
        )?;
        if best.as_ref().is_none_or(|b| run.inertia < b.inertia) {
            best = Some(run);
        }
    }
    best.ok_or_else(|| ClusterError::InvalidParam("no restarts".into()))
}

fn lloyd(
    data: &[f32],
    n: usize,
    d: usize,
    k: usize,
    seed: u64,
    max_iter: usize,
    progress: Progress<'_>,
) -> Result<KMeans, ClusterError> {
    let k = k.min(n);
    let mut r = rng(seed);
    let row = |i: usize| &data[i * d..(i + 1) * d];

    // k-means++ seeding (D^2 sampling), f64 weights for stable cumulative sums.
    let mut chosen: Vec<usize> = Vec::with_capacity(k);
    chosen.push(r.random_range(0..n));
    let mut mind: Vec<f64> = (0..n)
        .map(|i| sqdist(row(i), row(chosen[0])) as f64)
        .collect();
    while chosen.len() < k {
        let total: f64 = mind.iter().sum();
        let next = if total > 0.0 {
            let target = r.random_range(0.0..total);
            let mut acc = 0.0;
            let mut pick = n - 1;
            for (i, &w) in mind.iter().enumerate() {
                acc += w;
                if acc > target {
                    pick = i;
                    break;
                }
            }
            pick
        } else {
            // All remaining points coincide with a centre: take the first unused index.
            (0..n).find(|i| !chosen.contains(i)).unwrap_or(0)
        };
        chosen.push(next);
        for (i, m) in mind.iter_mut().enumerate() {
            let dd = sqdist(row(i), row(next)) as f64;
            if dd < *m {
                *m = dd;
            }
        }
    }
    let mut centers: Vec<f32> = chosen.iter().flat_map(|&i| row(i).to_vec()).collect();
    let mut labels = vec![u32::MAX; n];
    let mut dist_to_center = vec![0f32; n];
    let mut iterations = 0;
    for it in 0..max_iter.max(1) {
        iterations = it + 1;
        tick(progress, it as f32 / max_iter.max(1) as f32)?;
        let mut changed = 0usize;
        for (i, slot) in labels.iter_mut().enumerate() {
            let x = row(i);
            let (mut best, mut bd) = (0usize, f32::INFINITY);
            for c in 0..k {
                let dd = sqdist(x, &centers[c * d..(c + 1) * d]);
                if dd < bd {
                    bd = dd;
                    best = c;
                }
            }
            if *slot != best as u32 {
                *slot = best as u32;
                changed += 1;
            }
            dist_to_center[i] = bd;
        }
        if it > 0 && (changed as f64) <= STOP_FRACTION * n as f64 {
            break;
        }
        let mut sums = vec![0f64; k * d];
        let mut counts = vec![0usize; k];
        for (i, &lab) in labels.iter().enumerate() {
            let c = lab as usize;
            counts[c] += 1;
            for (s, v) in sums[c * d..(c + 1) * d].iter_mut().zip(row(i)) {
                *s += *v as f64;
            }
        }
        for c in 0..k {
            if counts[c] > 0 {
                for j in 0..d {
                    centers[c * d + j] = (sums[c * d + j] / counts[c] as f64) as f32;
                }
            } else {
                // Empty cluster: move it onto the point farthest from its centre.
                let far = (0..n)
                    .max_by(|&a, &b| dist_to_center[a].total_cmp(&dist_to_center[b]))
                    .unwrap_or(0);
                centers[c * d..(c + 1) * d].copy_from_slice(row(far));
                dist_to_center[far] = 0.0;
                changed += 1;
            }
        }
        if changed == 0 {
            break;
        }
    }
    let inertia = (0..n)
        .map(|i| {
            sqdist(
                row(i),
                &centers[labels[i] as usize * d..(labels[i] as usize + 1) * d],
            ) as f64
        })
        .sum();
    tick(progress, 1.0)?;
    Ok(KMeans {
        labels,
        centers,
        k,
        iterations,
        inertia,
    })
}
