//! Barnes-Hut t-SNE (van der Maaten 2014) with the opt-SNE exaggeration schedule (Belkina et al. 2019).
//! Deterministic: seeded ChaCha8, fixed traversal order, f64 accumulation.

use crate::{DrError, Progress, check_shape, gaussian, pca::pca};
use flowstate_knn::knn_with_progress;
use rand_chacha::ChaCha8Rng;
use rand_chacha::rand_core::SeedableRng;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TsneInit {
    /// First two principal components scaled to std 1e-4 (stable, global structure preserved).
    Pca,
    Random,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Schedule {
    /// Classic: exaggeration 12 for a fixed 250 iterations.
    Standard,
    /// opt-SNE: exaggeration n/10 (capped) and an adaptive end of the early phase driven by the KL
    /// divergence improvement rate; learning rate n/12.
    OptSne,
}

#[derive(Debug, Clone)]
pub struct TsneParams {
    pub perplexity: f64,
    pub theta: f64,
    pub n_iter: usize,
    pub early_exaggeration: f64,
    pub early_exaggeration_iter: usize,
    /// `None` = max(n/12, 200).
    pub learning_rate: Option<f64>,
    pub init: TsneInit,
    pub schedule: Schedule,
    /// Reduce to this many principal components first when the data has more columns.
    pub pca_dims: Option<usize>,
    pub seed: u64,
}

impl Default for TsneParams {
    fn default() -> Self {
        Self {
            perplexity: 30.0,
            theta: 0.5,
            n_iter: 1000,
            early_exaggeration: 12.0,
            early_exaggeration_iter: 250,
            learning_rate: None,
            init: TsneInit::Pca,
            schedule: Schedule::Standard,
            pca_dims: Some(50),
            seed: 42,
        }
    }
}

/// Sparse symmetric affinity matrix in CSR form.
struct Csr {
    row_ptr: Vec<usize>,
    col: Vec<u32>,
    val: Vec<f64>,
}

/// Progress 0..1 covers the neighbour search (0..0.8) and the perplexity calibration.
fn affinities(
    data: &[f32],
    n: usize,
    d: usize,
    perplexity: f64,
    seed: u64,
    progress: Progress<'_>,
) -> Result<Csr, DrError> {
    let k = ((3.0 * perplexity).floor() as usize).clamp(1, n - 1);
    let g = knn_with_progress(data, n, d, k, seed, &mut |f| progress(0.8 * f))
        .ok_or(DrError::Cancelled)?;
    let k = g.k;
    let target = libm::log(perplexity);
    let mut trip: Vec<(u32, u32, f64)> = Vec::with_capacity(n * k * 2);
    let mut p = vec![0.0f64; k];
    for i in 0..n {
        if i % 8192 == 0 && !progress(0.8 + 0.2 * i as f32 / n as f32) {
            return Err(DrError::Cancelled);
        }
        let d2: Vec<f64> = g
            .distances(i)
            .iter()
            .map(|&x| (x as f64) * (x as f64))
            .collect();
        let (mut lo, mut hi, mut beta) = (0.0f64, f64::INFINITY, 1.0f64);
        // Shift by the nearest squared distance so exp() cannot underflow for tight clusters.
        let shift = d2.first().copied().unwrap_or(0.0);
        for _ in 0..200 {
            let mut sum = 0.0;
            for (pj, &dd) in p.iter_mut().zip(&d2) {
                *pj = libm::exp(-beta * (dd - shift));
                sum += *pj;
            }
            let sum = sum.max(1e-300);
            let mut h = libm::log(sum);
            let mut dp = 0.0;
            for (pj, &dd) in p.iter().zip(&d2) {
                dp += (dd - shift) * pj;
            }
            h += beta * dp / sum;
            let diff = h - target;
            if diff.abs() < 1e-5 {
                break;
            }
            if diff > 0.0 {
                lo = beta;
                beta = if hi.is_finite() {
                    0.5 * (beta + hi)
                } else {
                    beta * 2.0
                };
            } else {
                hi = beta;
                beta = 0.5 * (beta + lo);
            }
        }
        let sum: f64 = p.iter().sum::<f64>().max(1e-300);
        for (s, &j) in g.neighbours(i).iter().enumerate() {
            let v = p[s] / sum;
            trip.push((i as u32, j, v));
            trip.push((j, i as u32, v));
        }
    }
    trip.sort_unstable_by_key(|t| (t.0, t.1));
    let mut row_ptr = vec![0usize; n + 1];
    let mut col: Vec<u32> = Vec::with_capacity(trip.len());
    let mut val: Vec<f64> = Vec::with_capacity(trip.len());
    let norm = 1.0 / (2.0 * n as f64);
    let mut idx = 0;
    while idx < trip.len() {
        let (r, c, mut v) = trip[idx];
        idx += 1;
        while idx < trip.len() && trip[idx].0 == r && trip[idx].1 == c {
            v += trip[idx].2;
            idx += 1;
        }
        col.push(c);
        val.push(v * norm);
        row_ptr[r as usize + 1] += 1;
    }
    for i in 0..n {
        row_ptr[i + 1] += row_ptr[i];
    }
    Ok(Csr { row_ptr, col, val })
}

#[derive(Clone, Copy)]
struct QNode {
    cx: f64,
    cy: f64,
    hw: f64,
    mx: f64,
    my: f64,
    n: u32,
    child: [u32; 4],
    point: u32,
}

struct QuadTree {
    nodes: Vec<QNode>,
}

impl QuadTree {
    fn build(y: &[f64], n: usize) -> Self {
        let (mut x0, mut x1, mut y0, mut y1) = (
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
        );
        for i in 0..n {
            x0 = x0.min(y[2 * i]);
            x1 = x1.max(y[2 * i]);
            y0 = y0.min(y[2 * i + 1]);
            y1 = y1.max(y[2 * i + 1]);
        }
        let hw = (0.5 * (x1 - x0).max(y1 - y0)).max(1e-9) * 1.0001;
        let mut nodes = Vec::with_capacity(n * 2 + 1);
        nodes.push(QNode {
            cx: 0.5 * (x0 + x1),
            cy: 0.5 * (y0 + y1),
            hw,
            mx: 0.0,
            my: 0.0,
            n: 0,
            child: [0; 4],
            point: u32::MAX,
        });
        let mut t = Self { nodes };
        for i in 0..n {
            t.insert(y, i as u32);
        }
        t
    }

    fn quadrant(node: &QNode, x: f64, y: f64) -> usize {
        usize::from(x > node.cx) | (usize::from(y > node.cy) << 1)
    }

    fn make_child(&mut self, parent: usize, q: usize, n: u32, mx: f64, my: f64, point: u32) -> u32 {
        let p = self.nodes[parent];
        let hw = p.hw * 0.5;
        let cx = p.cx + if q & 1 == 1 { hw } else { -hw };
        let cy = p.cy + if q & 2 == 2 { hw } else { -hw };
        self.nodes.push(QNode {
            cx,
            cy,
            hw,
            mx,
            my,
            n,
            child: [0; 4],
            point,
        });
        let id = (self.nodes.len() - 1) as u32;
        self.nodes[parent].child[q] = id;
        id
    }

    fn insert(&mut self, y: &[f64], p: u32) {
        let (x, yy) = (y[2 * p as usize], y[2 * p as usize + 1]);
        let mut cur = 0usize;
        let mut depth = 0;
        loop {
            let nb = self.nodes[cur].n;
            {
                let node = &mut self.nodes[cur];
                let w = 1.0 / (nb as f64 + 1.0);
                node.mx += (x - node.mx) * w;
                node.my += (yy - node.my) * w;
                node.n += 1;
            }
            if nb == 0 {
                self.nodes[cur].point = p;
                return;
            }
            let leaf = self.nodes[cur].child == [0; 4];
            if leaf {
                let q = self.nodes[cur].point;
                let (qx, qy) = (y[2 * q as usize], y[2 * q as usize + 1]);
                if (qx == x && qy == yy) || depth >= 50 {
                    return;
                }
                let qq = Self::quadrant(&self.nodes[cur], qx, qy);
                self.make_child(cur, qq, nb, qx, qy, q);
                self.nodes[cur].point = u32::MAX;
            }
            let qd = Self::quadrant(&self.nodes[cur], x, yy);
            let c = self.nodes[cur].child[qd];
            cur = if c == 0 {
                self.make_child(cur, qd, 0, 0.0, 0.0, u32::MAX) as usize
            } else {
                c as usize
            };
            depth += 1;
        }
    }

    /// Repulsive force on point `i` (unnormalised) and its share of the normalisation sum.
    fn repulsion(&self, y: &[f64], i: usize, theta2: f64, stack: &mut Vec<u32>) -> (f64, f64, f64) {
        let (x, yy) = (y[2 * i], y[2 * i + 1]);
        let (mut fx, mut fy, mut sq) = (0.0, 0.0, 0.0);
        stack.clear();
        stack.push(0);
        while let Some(id) = stack.pop() {
            let nd = &self.nodes[id as usize];
            if nd.n == 0 {
                continue;
            }
            let dx = x - nd.mx;
            let dy = yy - nd.my;
            let d2 = dx * dx + dy * dy;
            let leaf = nd.child == [0; 4];
            let width = 2.0 * nd.hw;
            if leaf || width * width < theta2 * d2 {
                let cnt = if leaf && nd.point == i as u32 {
                    nd.n - 1
                } else {
                    nd.n
                };
                if cnt == 0 {
                    continue;
                }
                let q = 1.0 / (1.0 + d2);
                let c = cnt as f64;
                sq += c * q;
                let m = c * q * q;
                fx += m * dx;
                fy += m * dy;
            } else {
                for &c in &nd.child {
                    if c != 0 {
                        stack.push(c);
                    }
                }
            }
        }
        (fx, fy, sq)
    }
}

/// Embed `n x d` row-major data into 2-D. Returns `n * 2` f32 coordinates.
pub fn tsne(
    data: &[f32],
    n: usize,
    d: usize,
    params: &TsneParams,
    progress: Progress<'_>,
) -> Result<Vec<f32>, DrError> {
    check_shape(data, n, d)?;
    if n < 4 {
        return Err(DrError::Invalid("t-SNE needs at least 4 events".into()));
    }
    if params.perplexity.is_nan() || params.perplexity < 1.0 || params.perplexity >= n as f64 {
        return Err(DrError::Invalid(format!(
            "perplexity {} must be in [1, n)",
            params.perplexity
        )));
    }
    if !progress(0.0) {
        return Err(DrError::Cancelled);
    }
    // Optional PCA pre-reduction.
    let reduced;
    let (xs, xd): (&[f32], usize) = match params.pca_dims {
        Some(p) if d > p && n > p => {
            reduced = pca(data, n, d, p)?.scores;
            (&reduced, p)
        }
        _ => (data, d),
    };
    // stages: affinities (neighbours + calibration) 0..AFF, gradient iterations AFF..1
    const AFF: f32 = 0.15;
    let p = affinities(xs, n, xd, params.perplexity, params.seed, &mut |f| {
        progress(AFF * f)
    })?;

    let mut rng = ChaCha8Rng::seed_from_u64(params.seed);
    let mut y = vec![0.0f64; n * 2];
    let mut init_done = false;
    if params.init == TsneInit::Pca && d >= 2 {
        let pc = pca(data, n, d, 2)?;
        let first: Vec<f64> = (0..n).map(|i| pc.scores[2 * i] as f64).collect();
        let m = first.iter().sum::<f64>() / n as f64;
        let sd = (first.iter().map(|v| (v - m).powi(2)).sum::<f64>() / n as f64).sqrt();
        if sd > 0.0 && sd.is_finite() {
            for i in 0..n {
                y[2 * i] = pc.scores[2 * i] as f64 / sd * 1e-4;
                y[2 * i + 1] = pc.scores[2 * i + 1] as f64 / sd * 1e-4;
            }
            init_done = true;
        }
    }
    if !init_done {
        for v in y.iter_mut() {
            *v = gaussian(&mut rng) * 1e-4;
        }
    }

    let opt = params.schedule == Schedule::OptSne;
    let lr = params
        .learning_rate
        .unwrap_or_else(|| (n as f64 / 12.0).max(200.0));
    let exag_factor = if opt {
        (n as f64 / 10.0).clamp(params.early_exaggeration, 1000.0)
    } else {
        params.early_exaggeration
    };
    let (ee_min, ee_max) = if opt {
        (100usize, 750usize)
    } else {
        (
            params.early_exaggeration_iter,
            params.early_exaggeration_iter,
        )
    };
    // Always leave at least half the iterations for the relaxation phase.
    let ee_max = ee_max.min(params.n_iter / 2);
    let ee_min = ee_min.min(ee_max);

    let theta2 = params.theta * params.theta;
    let mut update = vec![0.0f64; n * 2];
    let mut gains = vec![1.0f64; n * 2];
    let mut grad = vec![0.0f64; n * 2];
    let mut neg = vec![0.0f64; n * 2];
    let mut stack: Vec<u32> = Vec::with_capacity(256);
    let mut in_ee = true;
    let mut kl_hist: Vec<f64> = Vec::new();
    let mut last_rate = f64::NEG_INFINITY;

    for iter in 0..params.n_iter {
        if in_ee && iter >= ee_max {
            in_ee = false;
        }
        let exag = if in_ee { exag_factor } else { 1.0 };
        // Keep lr * exaggeration <= n during the early phase (Linderman et al. 2019) so large factors stay stable.
        let lr = if in_ee {
            lr.min(n as f64 / exag_factor.max(1.0))
        } else {
            lr
        };
        let momentum = if in_ee { 0.5 } else { 0.8 };
        let want_kl = opt && in_ee && iter % 10 == 0;

        let tree = QuadTree::build(&y, n);
        let mut z = 0.0;
        for i in 0..n {
            let (fx, fy, sq) = tree.repulsion(&y, i, theta2, &mut stack);
            neg[2 * i] = fx;
            neg[2 * i + 1] = fy;
            z += sq;
        }
        let z = z.max(1e-300);
        let mut kl = 0.0;
        for i in 0..n {
            let (mut gx, mut gy) = (0.0, 0.0);
            for e in p.row_ptr[i]..p.row_ptr[i + 1] {
                let j = p.col[e] as usize;
                let dx = y[2 * i] - y[2 * j];
                let dy = y[2 * i + 1] - y[2 * j + 1];
                let q = 1.0 / (1.0 + dx * dx + dy * dy);
                let pv = p.val[e];
                gx += pv * q * dx;
                gy += pv * q * dy;
                if want_kl && pv > 0.0 {
                    kl += pv * libm::log(pv / (q / z).max(1e-300));
                }
            }
            grad[2 * i] = exag * gx - neg[2 * i] / z;
            grad[2 * i + 1] = exag * gy - neg[2 * i + 1] / z;
        }
        for k in 0..2 * n {
            let same = (grad[k] > 0.0) == (update[k] > 0.0);
            gains[k] = if same { gains[k] * 0.8 } else { gains[k] + 0.2 };
            gains[k] = gains[k].max(0.01);
            update[k] = momentum * update[k] - lr * gains[k] * grad[k];
            y[k] += update[k];
        }
        let (mx, my) = (
            (0..n).map(|i| y[2 * i]).sum::<f64>() / n as f64,
            (0..n).map(|i| y[2 * i + 1]).sum::<f64>() / n as f64,
        );
        for i in 0..n {
            y[2 * i] -= mx;
            y[2 * i + 1] -= my;
        }

        if want_kl {
            kl_hist.push(kl);
            // Compare improvement over the last 50 iterations; the early phase ends once it stops accelerating.
            if kl_hist.len() > 5 {
                let prev = kl_hist[kl_hist.len() - 6];
                let rate = (prev - kl) / prev.abs().max(1e-12);
                if iter >= ee_min && rate < last_rate {
                    in_ee = false;
                }
                last_rate = last_rate.max(rate);
            }
        }
        if iter % 10 == 0 && !progress(AFF + (1.0 - AFF) * iter as f32 / params.n_iter as f32) {
            return Err(DrError::Cancelled);
        }
    }
    progress(1.0);
    Ok(y.iter().map(|&v| v as f32).collect())
}
