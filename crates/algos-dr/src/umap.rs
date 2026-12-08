//! UMAP (McInnes, Healy, Melville 2018), following the reference implementation's structure:
//! smooth-kNN fuzzy simplicial set, fuzzy-union symmetrisation, spectral initialisation (random when the
//! graph is disconnected), and negative-sampling SGD with the fitted a/b curve.
//!
//! Differences from umap-learn are listed in docs/engineering/algorithms/dr.md.

use crate::{DrError, Progress, check_shape, gaussian, pca::jacobi_eigen, uniform};
use flowstate_knn::knn_with_progress;
use rand_chacha::ChaCha8Rng;
use rand_chacha::rand_core::{RngCore, SeedableRng};

#[derive(Debug, Clone)]
pub struct UmapParams {
    /// Neighbourhood size including the point itself, as in umap-learn.
    pub n_neighbors: usize,
    pub min_dist: f64,
    pub spread: f64,
    /// `None` = 500 for n <= 10 000, else 200.
    pub n_epochs: Option<usize>,
    pub negative_sample_rate: usize,
    pub learning_rate: f64,
    pub repulsion_strength: f64,
    pub seed: u64,
}

impl Default for UmapParams {
    fn default() -> Self {
        Self {
            n_neighbors: 15,
            min_dist: 0.1,
            spread: 1.0,
            n_epochs: None,
            negative_sample_rate: 5,
            learning_rate: 1.0,
            repulsion_strength: 1.0,
            seed: 42,
        }
    }
}

/// Fit `1 / (1 + a x^(2b))` to the target membership curve by Levenberg-Marquardt.
pub fn fit_ab(spread: f64, min_dist: f64) -> (f64, f64) {
    let m = 300;
    let xs: Vec<f64> = (1..m)
        .map(|i| 3.0 * spread * i as f64 / (m - 1) as f64)
        .collect();
    let ys: Vec<f64> = xs
        .iter()
        .map(|&x| {
            if x <= min_dist {
                1.0
            } else {
                libm::exp(-(x - min_dist) / spread)
            }
        })
        .collect();
    let cost = |a: f64, b: f64| -> f64 {
        xs.iter()
            .zip(&ys)
            .map(|(&x, &y)| {
                let f = 1.0 / (1.0 + a * libm::pow(x, 2.0 * b));
                (f - y) * (f - y)
            })
            .sum()
    };
    let (mut a, mut b) = (1.0f64, 1.0f64);
    let mut lambda = 1e-3;
    let mut c0 = cost(a, b);
    for _ in 0..300 {
        let (mut jtj, mut jtr) = ([0.0f64; 3], [0.0f64; 2]);
        for (&x, &y) in xs.iter().zip(&ys) {
            let p = libm::pow(x, 2.0 * b);
            let den = 1.0 + a * p;
            let f = 1.0 / den;
            let r = f - y;
            let da = -p / (den * den);
            let db = -a * p * 2.0 * libm::log(x) / (den * den);
            jtj[0] += da * da;
            jtj[1] += da * db;
            jtj[2] += db * db;
            jtr[0] += da * r;
            jtr[1] += db * r;
        }
        let mut improved = false;
        for _ in 0..20 {
            let h00 = jtj[0] * (1.0 + lambda);
            let h11 = jtj[2] * (1.0 + lambda);
            let det = h00 * h11 - jtj[1] * jtj[1];
            if det.abs() < 1e-300 {
                lambda *= 10.0;
                continue;
            }
            let da = -(h11 * jtr[0] - jtj[1] * jtr[1]) / det;
            let db = -(-jtj[1] * jtr[0] + h00 * jtr[1]) / det;
            let (na, nb) = (a + da, (b + db).max(1e-3));
            let c1 = cost(na, nb);
            if c1.is_finite() && c1 < c0 {
                let done = (c0 - c1).abs() < 1e-14 * c0.max(1e-30) || (da.abs() + db.abs()) < 1e-12;
                a = na;
                b = nb;
                c0 = c1;
                lambda = (lambda * 0.3).max(1e-12);
                improved = true;
                if done {
                    return (a, b);
                }
                break;
            }
            lambda *= 4.0;
        }
        if !improved {
            break;
        }
    }
    (a, b)
}

struct Graph {
    /// Directed edges of the symmetric fuzzy graph: (head, tail, weight).
    head: Vec<u32>,
    tail: Vec<u32>,
    weight: Vec<f32>,
}

fn fuzzy_graph(
    data: &[f32],
    n: usize,
    d: usize,
    n_neighbors: usize,
    seed: u64,
    progress: Progress<'_>,
) -> Result<Graph, DrError> {
    let k = (n_neighbors - 1).clamp(1, n - 1);
    let g = knn_with_progress(data, n, d, k, seed, progress).ok_or(DrError::Cancelled)?;
    let k = g.k;
    let target = libm::log2(n_neighbors as f64);
    let mean_all: f64 = g.dist.iter().map(|&v| v as f64).sum::<f64>() / g.dist.len().max(1) as f64;
    let mut directed: Vec<(u32, u32, f64)> = Vec::with_capacity(n * k);
    for i in 0..n {
        let dists: Vec<f64> = g.distances(i).iter().map(|&v| v as f64).collect();
        let rho = dists.iter().copied().find(|&v| v > 0.0).unwrap_or(0.0);
        let (mut lo, mut hi, mut mid) = (0.0f64, f64::INFINITY, 1.0f64);
        for _ in 0..64 {
            let psum: f64 = dists
                .iter()
                .map(|&v| {
                    if v - rho > 0.0 {
                        libm::exp(-(v - rho) / mid)
                    } else {
                        1.0
                    }
                })
                .sum();
            if (psum - target).abs() < 1e-5 {
                break;
            }
            if psum > target {
                hi = mid;
                mid = 0.5 * (lo + hi);
            } else {
                lo = mid;
                mid = if hi.is_infinite() {
                    mid * 2.0
                } else {
                    0.5 * (lo + hi)
                };
            }
        }
        let mean_i = dists.iter().sum::<f64>() / dists.len() as f64;
        let floor = 1e-3 * if rho > 0.0 { mean_i } else { mean_all };
        let sigma = mid.max(floor).max(1e-12);
        for (s, &j) in g.neighbours(i).iter().enumerate() {
            let w = if dists[s] - rho <= 0.0 {
                1.0
            } else {
                libm::exp(-(dists[s] - rho) / sigma)
            };
            directed.push((i as u32, j, w));
        }
    }
    // Fuzzy union: w = a + b - a*b over the two directions of each pair.
    let mut keyed: Vec<(u32, u32, u8, f64)> = directed
        .iter()
        .map(|&(i, j, w)| {
            if i < j {
                (i, j, 0u8, w)
            } else {
                (j, i, 1u8, w)
            }
        })
        .collect();
    keyed.sort_unstable_by_key(|t| (t.0, t.1, t.2));
    let mut head = Vec::new();
    let mut tail = Vec::new();
    let mut weight = Vec::new();
    let mut idx = 0;
    while idx < keyed.len() {
        let (lo, hi, _, _) = keyed[idx];
        let (mut a, mut b) = (0.0, 0.0);
        while idx < keyed.len() && keyed[idx].0 == lo && keyed[idx].1 == hi {
            if keyed[idx].2 == 0 {
                a = keyed[idx].3;
            } else {
                b = keyed[idx].3;
            }
            idx += 1;
        }
        let w = (a + b - a * b) as f32;
        if w > 0.0 {
            head.push(lo);
            tail.push(hi);
            weight.push(w);
            head.push(hi);
            tail.push(lo);
            weight.push(w);
        }
    }
    Ok(Graph { head, tail, weight })
}

fn components(n: usize, g: &Graph) -> usize {
    let mut parent: Vec<u32> = (0..n as u32).collect();
    fn find(p: &mut [u32], mut x: u32) -> u32 {
        while p[x as usize] != x {
            p[x as usize] = p[p[x as usize] as usize];
            x = p[x as usize];
        }
        x
    }
    for (&h, &t) in g.head.iter().zip(&g.tail) {
        let (a, b) = (find(&mut parent, h), find(&mut parent, t));
        if a != b {
            parent[a.max(b) as usize] = a.min(b);
        }
    }
    (0..n as u32).filter(|&i| find(&mut parent, i) == i).count()
}

/// Two non-trivial eigenvectors of the normalised graph Laplacian by block orthogonal iteration.
fn spectral_init(n: usize, g: &Graph, rng: &mut ChaCha8Rng) -> Option<Vec<f64>> {
    const B: usize = 6;
    if n < 2 * B {
        return None;
    }
    let mut deg = vec![0.0f64; n];
    for (&h, &w) in g.head.iter().zip(&g.weight) {
        deg[h as usize] += w as f64;
    }
    if deg.iter().any(|&v| v <= 0.0) {
        return None;
    }
    let isd: Vec<f64> = deg.iter().map(|v| 1.0 / v.sqrt()).collect();
    let norm0 = deg.iter().sum::<f64>().sqrt();
    let u0: Vec<f64> = deg.iter().map(|v| v.sqrt() / norm0).collect();
    // CSR by head (edges are generated sorted by (head-ish) pairs but not by head; build explicitly).
    let mut ptr = vec![0usize; n + 1];
    for &h in &g.head {
        ptr[h as usize + 1] += 1;
    }
    for i in 0..n {
        ptr[i + 1] += ptr[i];
    }
    let mut fill = ptr.clone();
    let mut col = vec![0u32; g.head.len()];
    let mut val = vec![0.0f64; g.head.len()];
    for e in 0..g.head.len() {
        let h = g.head[e] as usize;
        col[fill[h]] = g.tail[e];
        val[fill[h]] = g.weight[e] as f64 * isd[h] * isd[g.tail[e] as usize];
        fill[h] += 1;
    }
    let mut q: Vec<Vec<f64>> = (0..B)
        .map(|_| (0..n).map(|_| gaussian(rng)).collect())
        .collect();
    let orth = |q: &mut Vec<Vec<f64>>| {
        for c in 0..B {
            let dot: f64 = q[c].iter().zip(&u0).map(|(a, b)| a * b).sum();
            for i in 0..n {
                q[c][i] -= dot * u0[i];
            }
            for p in 0..c {
                let (left, right) = q.split_at_mut(c);
                let dot: f64 = right[0].iter().zip(&left[p]).map(|(a, b)| a * b).sum();
                for i in 0..n {
                    right[0][i] -= dot * left[p][i];
                }
            }
            let nrm = q[c].iter().map(|v| v * v).sum::<f64>().sqrt().max(1e-300);
            for v in q[c].iter_mut() {
                *v /= nrm;
            }
        }
    };
    orth(&mut q);
    let apply = |x: &[f64], out: &mut [f64]| {
        for i in 0..n {
            let mut s = 0.0;
            for e in ptr[i]..ptr[i + 1] {
                s += val[e] * x[col[e] as usize];
            }
            out[i] = 0.5 * (x[i] + s);
        }
    };
    let mut z = vec![vec![0.0f64; n]; B];
    let mut prev_theta = [0.0f64; 2];
    for it in 0..400 {
        for c in 0..B {
            apply(&q[c], &mut z[c]);
        }
        std::mem::swap(&mut q, &mut z);
        orth(&mut q);
        if it % 20 == 19 {
            // Rayleigh quotients of the first two columns as the convergence signal.
            let mut th = [0.0f64; 2];
            let mut tmp = vec![0.0f64; n];
            for c in 0..2 {
                apply(&q[c], &mut tmp);
                th[c] = tmp.iter().zip(&q[c]).map(|(a, b)| a * b).sum();
            }
            if (th[0] - prev_theta[0]).abs() < 1e-9 && (th[1] - prev_theta[1]).abs() < 1e-9 {
                break;
            }
            prev_theta = th;
        }
    }
    // Rayleigh-Ritz rotation, then take the two largest.
    let mut aq = vec![vec![0.0f64; n]; B];
    for c in 0..B {
        apply(&q[c], &mut aq[c]);
    }
    let mut m = vec![0.0f64; B * B];
    for a in 0..B {
        for b in 0..B {
            m[a * B + b] = aq[a].iter().zip(&q[b]).map(|(x, y)| x * y).sum();
        }
    }
    for a in 0..B {
        for b in a + 1..B {
            let s = 0.5 * (m[a * B + b] + m[b * B + a]);
            m[a * B + b] = s;
            m[b * B + a] = s;
        }
    }
    let (vals, vecs) = jacobi_eigen(m, B);
    let mut order: Vec<usize> = (0..B).collect();
    order.sort_by(|&a, &b| {
        vals[b]
            .partial_cmp(&vals[a])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.cmp(&b))
    });
    let mut out = vec![0.0f64; n * 2];
    for (slot, &o) in order.iter().take(2).enumerate() {
        let mut vec_n = vec![0.0f64; n];
        for c in 0..B {
            let coef = vecs[c * B + o];
            for i in 0..n {
                vec_n[i] += coef * q[c][i];
            }
        }
        // Fix the sign deterministically.
        let big = vec_n
            .iter()
            .copied()
            .fold(0.0f64, |m, v| if v.abs() > m.abs() { v } else { m });
        let sgn = if big < 0.0 { -1.0 } else { 1.0 };
        for i in 0..n {
            out[2 * i + slot] = sgn * vec_n[i];
        }
    }
    Some(out)
}

#[inline]
fn bounded(rng: &mut ChaCha8Rng, n: usize) -> usize {
    ((rng.next_u64() as u128 * n as u128) >> 64) as usize
}

#[inline]
fn clip(v: f64) -> f64 {
    v.clamp(-4.0, 4.0)
}

/// Embed `n x d` row-major data into 2-D. Returns `n * 2` f32 coordinates.
pub fn umap(
    data: &[f32],
    n: usize,
    d: usize,
    params: &UmapParams,
    progress: Progress<'_>,
) -> Result<Vec<f32>, DrError> {
    check_shape(data, n, d)?;
    if n < 4 || d == 0 {
        return Err(DrError::Invalid(
            "UMAP needs at least 4 events and 1 parameter".into(),
        ));
    }
    if params.n_neighbors < 2 {
        return Err(DrError::Invalid("n_neighbors must be at least 2".into()));
    }
    if params.min_dist < 0.0 || params.spread <= 0.0 || params.min_dist > params.spread {
        return Err(DrError::Invalid("need 0 <= min_dist <= spread".into()));
    }
    if !progress(0.0) {
        return Err(DrError::Cancelled);
    }
    let n_neighbors = params.n_neighbors.min(n);
    // stages: neighbours (fuzzy graph) 0..KNN, embedding epochs KNN..1
    const KNN: f32 = 0.2;
    let graph = fuzzy_graph(data, n, d, n_neighbors, params.seed, &mut |f| {
        progress(KNN * f)
    })?;
    let mut rng = ChaCha8Rng::seed_from_u64(params.seed);
    let (a, b) = fit_ab(params.spread, params.min_dist);

    let mut y = vec![0.0f64; n * 2];
    let spectral = if components(n, &graph) == 1 {
        spectral_init(n, &graph, &mut rng)
    } else {
        None
    };
    match spectral {
        Some(mut e) => {
            let mx = e.iter().fold(0.0f64, |m, v| m.max(v.abs())).max(1e-300);
            for v in e.iter_mut() {
                *v = *v * (10.0 / mx) + gaussian(&mut rng) * 1e-4;
            }
            y = e;
        }
        None => {
            for v in y.iter_mut() {
                *v = uniform(&mut rng) * 20.0 - 10.0;
            }
        }
    }

    let n_epochs = params
        .n_epochs
        .unwrap_or(if n <= 10_000 { 500 } else { 200 });
    let max_w = graph.weight.iter().cloned().fold(0.0f32, f32::max) as f64;
    // Drop edges too weak to be sampled even once.
    let keep: Vec<usize> = (0..graph.weight.len())
        .filter(|&e| graph.weight[e] as f64 >= max_w / n_epochs as f64)
        .collect();
    let eps: Vec<f64> = keep
        .iter()
        .map(|&e| max_w / graph.weight[e] as f64)
        .collect();
    let neg_eps: Vec<f64> = eps
        .iter()
        .map(|v| v / params.negative_sample_rate as f64)
        .collect();
    let mut next_sample = eps.clone();
    let mut next_neg = neg_eps.clone();
    let gamma = params.repulsion_strength;
    let report_every = (n_epochs / 100).max(1);

    for epoch in 0..n_epochs {
        let alpha = params.learning_rate * (1.0 - epoch as f64 / n_epochs as f64);
        let ef = epoch as f64;
        for (slot, &e) in keep.iter().enumerate() {
            if next_sample[slot] > ef {
                continue;
            }
            let j = graph.head[e] as usize;
            let k = graph.tail[e] as usize;
            let (dx, dy) = (y[2 * j] - y[2 * k], y[2 * j + 1] - y[2 * k + 1]);
            let d2 = dx * dx + dy * dy;
            let gc = if d2 > 0.0 {
                -2.0 * a * b * libm::pow(d2, b - 1.0) / (a * libm::pow(d2, b) + 1.0)
            } else {
                0.0
            };
            let (gx, gy) = (clip(gc * dx), clip(gc * dy));
            y[2 * j] += gx * alpha;
            y[2 * j + 1] += gy * alpha;
            y[2 * k] -= gx * alpha;
            y[2 * k + 1] -= gy * alpha;
            next_sample[slot] += eps[slot];

            let n_neg = ((ef - next_neg[slot]) / neg_eps[slot]) as usize;
            for _ in 0..n_neg {
                let r = bounded(&mut rng, n);
                if r == j {
                    continue;
                }
                let (dx, dy) = (y[2 * j] - y[2 * r], y[2 * j + 1] - y[2 * r + 1]);
                let d2 = dx * dx + dy * dy;
                let (gx, gy) = if d2 > 0.0 {
                    let gc = 2.0 * gamma * b / ((0.001 + d2) * (a * libm::pow(d2, b) + 1.0));
                    (clip(gc * dx), clip(gc * dy))
                } else {
                    (4.0, 4.0)
                };
                y[2 * j] += gx * alpha;
                y[2 * j + 1] += gy * alpha;
            }
            next_neg[slot] += n_neg as f64 * neg_eps[slot];
        }
        if epoch % report_every == 0
            && !progress(KNN + (1.0 - KNN) * epoch as f32 / n_epochs as f32)
        {
            return Err(DrError::Cancelled);
        }
    }
    progress(1.0);
    Ok(y.iter().map(|&v| v as f32).collect())
}
