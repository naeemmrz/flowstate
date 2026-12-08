//! k-nearest-neighbour graphs over row-major `f32` data (euclidean distance).
//!
//! `knn` is exact up to [`EXACT_LIMIT`] points (cache-blocked brute force with early abandon) and uses
//! random-projection-forest-seeded NN-descent above it. Everything is single-threaded and seeded, so
//! results are bit-identical across runs, thread counts and wasm vs native.

#![forbid(unsafe_code)]

use rand_chacha::ChaCha8Rng;
use rand_chacha::rand_core::{RngCore, SeedableRng};

/// Above this many points `knn` switches from exact search to NN-descent.
pub const EXACT_LIMIT: usize = 20_000;

/// Neighbour lists. Row `i` holds the `k` nearest points to `i` (excluding `i`), ascending distance,
/// ties broken by index. `dist` is euclidean (not squared).
#[derive(Debug, Clone, PartialEq)]
pub struct KnnGraph {
    pub n: usize,
    pub k: usize,
    pub idx: Vec<u32>,
    pub dist: Vec<f32>,
}

impl KnnGraph {
    pub fn neighbours(&self, i: usize) -> &[u32] {
        &self.idx[i * self.k..(i + 1) * self.k]
    }
    pub fn distances(&self, i: usize) -> &[f32] {
        &self.dist[i * self.k..(i + 1) * self.k]
    }
}

/// Squared euclidean distance with 8 independent accumulators (vectorises, fixed summation order).
#[inline]
pub fn sq_dist(a: &[f32], b: &[f32]) -> f32 {
    let (ac, ar) = a.as_chunks::<8>();
    let (bc, br) = b.as_chunks::<8>();
    let mut acc = [0f32; 8];
    for (x, y) in ac.iter().zip(bc) {
        for l in 0..8 {
            let d = x[l] - y[l];
            acc[l] += d * d;
        }
    }
    let mut s = ((acc[0] + acc[4]) + (acc[1] + acc[5])) + ((acc[2] + acc[6]) + (acc[3] + acc[7]));
    for (x, y) in ar.iter().zip(br) {
        let d = x - y;
        s += d * d;
    }
    s
}

/// Squared distance that gives up (returning a value `>= bound`) once the partial sum exceeds `bound`.
#[inline]
fn sq_dist_bounded(a: &[f32], b: &[f32], bound: f32) -> f32 {
    let mut s = 0f32;
    let mut i = 0;
    while i < a.len() {
        let end = (i + 16).min(a.len());
        s += sq_dist(&a[i..end], &b[i..end]);
        if s > bound {
            return s;
        }
        i = end;
    }
    s
}

/// Build the kNN graph. `k` is clamped to `n - 1`.
pub fn knn(data: &[f32], n: usize, d: usize, k: usize, seed: u64) -> KnnGraph {
    knn_with_progress(data, n, d, k, seed, &mut |_| true).expect("never cancelled")
}

/// [`knn`] reporting progress in 0..1 between blocks / passes; `progress` returning `false`
/// cancels (`None`). Results are identical to [`knn`].
pub fn knn_with_progress(
    data: &[f32],
    n: usize,
    d: usize,
    k: usize,
    seed: u64,
    progress: &mut dyn FnMut(f32) -> bool,
) -> Option<KnnGraph> {
    if n <= EXACT_LIMIT {
        exact(data, n, d, k, progress)
    } else {
        approx(data, n, d, k, seed, progress)
    }
}

fn clamp_k(n: usize, k: usize) -> usize {
    k.min(n.saturating_sub(1))
}

fn finish(n: usize, k: usize, idx: Vec<u32>, mut dist: Vec<f32>) -> KnnGraph {
    for v in &mut dist {
        *v = v.sqrt();
    }
    KnnGraph { n, k, idx, dist }
}

/// Fixed-size sorted candidate list used by both searches.
struct Lists {
    k: usize,
    ids: Vec<u32>,
    d2: Vec<f32>,
    new: Vec<bool>,
}

impl Lists {
    fn new(n: usize, k: usize) -> Self {
        Self {
            k,
            ids: vec![u32::MAX; n * k],
            d2: vec![f32::INFINITY; n * k],
            new: vec![true; n * k],
        }
    }
    #[inline]
    fn worst(&self, i: usize) -> f32 {
        self.d2[i * self.k + self.k - 1]
    }
    /// Insert `(d2, j)` into row `i` if it beats the current worst and is not present. Ties by index.
    fn insert(&mut self, i: usize, j: u32, d2: f32) -> bool {
        let k = self.k;
        let base = i * k;
        let w = self.d2[base + k - 1];
        let wid = self.ids[base + k - 1];
        if d2 > w || (d2 == w && j >= wid) {
            return false;
        }
        let row = &mut self.ids[base..base + k];
        if row.contains(&j) {
            return false;
        }
        let drow = &mut self.d2[base..base + k];
        let nrow = &mut self.new[base..base + k];
        let mut p = k - 1;
        while p > 0 && (drow[p - 1] > d2 || (drow[p - 1] == d2 && row[p - 1] > j)) {
            row[p] = row[p - 1];
            drow[p] = drow[p - 1];
            nrow[p] = nrow[p - 1];
            p -= 1;
        }
        row[p] = j;
        drow[p] = d2;
        nrow[p] = true;
        true
    }
}

/// Exact search: blocked brute force with early abandon.
pub fn knn_exact(data: &[f32], n: usize, d: usize, k: usize) -> KnnGraph {
    exact(data, n, d, k, &mut |_| true).expect("never cancelled")
}

fn exact(
    data: &[f32],
    n: usize,
    d: usize,
    k: usize,
    progress: &mut dyn FnMut(f32) -> bool,
) -> Option<KnnGraph> {
    let k = clamp_k(n, k);
    if k == 0 || d == 0 {
        return Some(KnnGraph {
            n,
            k,
            idx: vec![0; n * k],
            dist: vec![0.0; n * k],
        });
    }
    let mut lists = Lists::new(n, k);
    const BLOCK: usize = 256;
    for jb in (0..n).step_by(BLOCK) {
        if (jb / BLOCK).is_multiple_of(4) && !progress(jb as f32 / n as f32) {
            return None;
        }
        let jend = (jb + BLOCK).min(n);
        for i in 0..n {
            let a = &data[i * d..(i + 1) * d];
            for j in jb..jend {
                if j == i {
                    continue;
                }
                let bound = lists.worst(i);
                let dd = sq_dist_bounded(a, &data[j * d..(j + 1) * d], bound);
                if dd <= bound {
                    lists.insert(i, j as u32, dd);
                }
            }
        }
    }
    Some(finish(n, k, lists.ids, lists.d2))
}

fn below(rng: &mut ChaCha8Rng, n: usize) -> usize {
    ((rng.next_u64() >> 11) as f64 / (1u64 << 53) as f64 * n as f64) as usize % n.max(1)
}

/// Random-projection tree: split each node by the hyperplane bisecting two random points.
fn rp_leaves(
    data: &[f32],
    d: usize,
    ids: &mut [u32],
    leaf: usize,
    rng: &mut ChaCha8Rng,
    out: &mut Vec<Vec<u32>>,
    depth: usize,
) {
    if ids.len() <= leaf || depth > 64 {
        out.push(ids.to_vec());
        return;
    }
    let a = ids[below(rng, ids.len())] as usize;
    let mut b = ids[below(rng, ids.len())] as usize;
    if a == b {
        b = ids[(below(rng, ids.len()) + 1) % ids.len()] as usize;
    }
    let (pa, pb) = (&data[a * d..(a + 1) * d], &data[b * d..(b + 1) * d]);
    let normal: Vec<f32> = pa.iter().zip(pb).map(|(x, y)| x - y).collect();
    let mid: f32 = pa
        .iter()
        .zip(pb)
        .zip(&normal)
        .map(|((x, y), w)| 0.5 * (x + y) * w)
        .sum();
    let side = |i: u32| -> bool {
        let p = &data[i as usize * d..(i as usize + 1) * d];
        let s: f32 = p.iter().zip(&normal).map(|(x, w)| x * w).sum();
        s > mid
    };
    // Stable partition so the result depends only on the data and rng stream.
    let mut left: Vec<u32> = Vec::new();
    let mut right: Vec<u32> = Vec::new();
    for &i in ids.iter() {
        if side(i) {
            right.push(i);
        } else {
            left.push(i);
        }
    }
    if left.is_empty() || right.is_empty() {
        // Degenerate split (duplicates): split by position.
        let h = ids.len() / 2;
        let (l, r) = ids.split_at_mut(h);
        rp_leaves(data, d, l, leaf, rng, out, depth + 1);
        rp_leaves(data, d, r, leaf, rng, out, depth + 1);
        return;
    }
    rp_leaves(data, d, &mut left, leaf, rng, out, depth + 1);
    rp_leaves(data, d, &mut right, leaf, rng, out, depth + 1);
}

/// Approximate search: random-projection forest seeding followed by NN-descent (Dong et al. 2011).
pub fn knn_approx(data: &[f32], n: usize, d: usize, k: usize, seed: u64) -> KnnGraph {
    approx(data, n, d, k, seed, &mut |_| true).expect("never cancelled")
}

fn approx(
    data: &[f32],
    n: usize,
    d: usize,
    k: usize,
    seed: u64,
    progress: &mut dyn FnMut(f32) -> bool,
) -> Option<KnnGraph> {
    let k = clamp_k(n, k);
    if k == 0 || d == 0 {
        return Some(KnnGraph {
            n,
            k,
            idx: vec![0; n * k],
            dist: vec![0.0; n * k],
        });
    }
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x6b6e_6e5f_7365_6564);
    let mut lists = Lists::new(n, k);
    let row = |i: usize| &data[i * d..(i + 1) * d];

    // 1. forest seeding
    let trees = 8 + libm::log2(n as f64) as usize / 3;
    let leaf = (2 * k).max(24);
    for t in 0..trees {
        if !progress(0.3 * t as f32 / trees as f32) {
            return None;
        }
        let mut ids: Vec<u32> = (0..n as u32).collect();
        let mut leaves = Vec::new();
        rp_leaves(data, d, &mut ids, leaf, &mut rng, &mut leaves, 0);
        for l in &leaves {
            for (a, &i) in l.iter().enumerate() {
                for &j in &l[a + 1..] {
                    let dd = sq_dist_bounded(row(i as usize), row(j as usize), f32::INFINITY);
                    lists.insert(i as usize, j, dd);
                    lists.insert(j as usize, i, dd);
                }
            }
        }
    }
    // 2. fill any rows still short (tiny clusters) with random points
    for i in 0..n {
        let mut guard = 0;
        while lists.ids[i * k + k - 1] == u32::MAX && guard < 4 * k {
            let j = below(&mut rng, n);
            if j != i {
                let dd = sq_dist(row(i), row(j));
                lists.insert(i, j as u32, dd);
            }
            guard += 1;
        }
    }

    // 3. NN-descent
    let rho = 0.5f64;
    let sample = ((rho * k as f64).ceil() as usize).max(4);
    // Progress: the larger of the iteration share and how far the update count has fallen
    // (roughly geometrically) from the first pass towards the stopping threshold, so an early
    // convergence doesn't jump from a third of the way to done.
    let stop = 0.001 * (n * k) as f64;
    let mut first: Option<f64> = None;
    let mut frac = 0f32;
    for iter in 0..14 {
        if !progress(0.3 + 0.7 * frac) {
            return None;
        }
        let mut new_c: Vec<Vec<u32>> = vec![Vec::new(); n];
        let mut old_c: Vec<Vec<u32>> = vec![Vec::new(); n];
        for i in 0..n {
            let mut taken = 0;
            for s in 0..k {
                let j = lists.ids[i * k + s];
                if j == u32::MAX {
                    continue;
                }
                if lists.new[i * k + s] {
                    if taken < sample {
                        new_c[i].push(j);
                        new_c[j as usize].push(i as u32);
                        lists.new[i * k + s] = false;
                        taken += 1;
                    }
                } else {
                    old_c[i].push(j);
                    old_c[j as usize].push(i as u32);
                }
            }
        }
        let mut updates = 0usize;
        for i in 0..n {
            for c in [&mut new_c[i], &mut old_c[i]] {
                c.sort_unstable();
                c.dedup();
                if c.len() > 2 * sample {
                    // Deterministic thinning by a seeded shuffle prefix.
                    for t in 0..2 * sample {
                        let r = t + below(&mut rng, c.len() - t);
                        c.swap(t, r);
                    }
                    c.truncate(2 * sample);
                }
            }
            let (nc, oc) = (&new_c[i], &old_c[i]);
            for (a, &u) in nc.iter().enumerate() {
                for &v in nc[a + 1..].iter().chain(oc.iter()) {
                    if u == v {
                        continue;
                    }
                    let bound = lists.worst(u as usize).max(lists.worst(v as usize));
                    let dd = sq_dist_bounded(row(u as usize), row(v as usize), bound);
                    if dd <= bound {
                        if lists.insert(u as usize, v, dd) {
                            updates += 1;
                        }
                        if lists.insert(v as usize, u, dd) {
                            updates += 1;
                        }
                    }
                }
            }
        }
        if (updates as f64) < stop {
            break;
        }
        let u = (updates as f64).max(stop);
        let u0 = *first.get_or_insert(u.max(stop * 10.0));
        let conv = (libm::log(u0 / u) / libm::log(u0 / stop)).clamp(0.0, 0.95) as f32;
        frac = ((iter + 1) as f32 / 14.0).max(conv).max(frac);
    }
    Some(finish(n, k, lists.ids, lists.d2))
}

/// Fraction of true neighbours recovered (both graphs must share `n` and `k`).
pub fn recall(truth: &KnnGraph, approx: &KnnGraph) -> f64 {
    let mut hit = 0usize;
    for i in 0..truth.n {
        let t = truth.neighbours(i);
        hit += approx
            .neighbours(i)
            .iter()
            .filter(|j| t.contains(j))
            .count();
    }
    hit as f64 / (truth.n * truth.k).max(1) as f64
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::{Rng, SeedableRng};

    fn blobs(n: usize, d: usize, seed: u64) -> Vec<f32> {
        let mut r = rand::rngs::StdRng::seed_from_u64(seed);
        let centres: Vec<Vec<f32>> = (0..8)
            .map(|_| (0..d).map(|_| r.random_range(-6.0..6.0)).collect())
            .collect();
        (0..n)
            .flat_map(|i| {
                let c = centres[i % 8].clone();
                let noise: Vec<f32> = (0..d).map(|_| r.random_range(-1.0..1.0)).collect();
                c.into_iter()
                    .zip(noise)
                    .map(|(a, b)| a + b)
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    #[test]
    fn exact_matches_naive() {
        let (n, d, k) = (300, 7, 5);
        let x = blobs(n, d, 1);
        let g = knn_exact(&x, n, d, k);
        for i in (0..n).step_by(17) {
            let mut all: Vec<(f32, u32)> = (0..n)
                .filter(|&j| j != i)
                .map(|j| {
                    (
                        sq_dist(&x[i * d..(i + 1) * d], &x[j * d..(j + 1) * d]),
                        j as u32,
                    )
                })
                .collect();
            all.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let want: Vec<u32> = all.iter().take(k).map(|p| p.1).collect();
            assert_eq!(g.neighbours(i), want.as_slice());
            assert!(g.distances(i).windows(2).all(|w| w[0] <= w[1]));
        }
    }

    #[test]
    fn approx_recall_and_determinism() {
        let (n, d, k) = (5000, 20, 15);
        let x = blobs(n, d, 2);
        let truth = knn_exact(&x, n, d, k);
        let a = knn_approx(&x, n, d, k, 7);
        let r = recall(&truth, &a);
        assert!(r >= 0.95, "recall {r}");
        assert_eq!(a, knn_approx(&x, n, d, k, 7));
    }

    #[test]
    fn progress_is_reported_identical_and_cancellable() {
        for n in [3000, 25_000] {
            let (d, k) = (8, 10);
            let x = blobs(n, d, 3);
            let mut seen = Vec::new();
            let g = knn_with_progress(&x, n, d, k, 5, &mut |f| {
                seen.push(f);
                true
            })
            .unwrap();
            assert_eq!(g, knn(&x, n, d, k, 5));
            assert!(
                seen.len() >= 3 && seen.windows(2).all(|w| w[0] <= w[1]),
                "{seen:?}"
            );
            assert!(seen.iter().all(|f| (0.0..1.0).contains(f)));
            let mut calls = 0;
            let stop = knn_with_progress(&x, n, d, k, 5, &mut |_| {
                calls += 1;
                calls < 2
            });
            assert!(stop.is_none());
        }
    }

    #[test]
    fn tiny_inputs() {
        assert_eq!(knn(&[], 0, 3, 5, 0).k, 0);
        let g = knn(&[0.0, 1.0, 5.0], 3, 1, 10, 0);
        assert_eq!(g.k, 2);
        assert_eq!(g.neighbours(0), &[1, 2]);
        let dup = knn(&[1.0; 8], 8, 1, 3, 0);
        assert!(dup.dist.iter().all(|&v| v == 0.0));
    }
}
