use crate::hac::{ConsensusParams, metacluster_consensus, metacluster_hac};
use crate::util::{check_data, rng, sqdist, tick};
use crate::{ClusterError, Progress};
use rand::Rng;
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FlowSomParams {
    pub xdim: usize,
    pub ydim: usize,
    /// Passes over the data.
    pub rlen: usize,
    /// Learning rate decays linearly from `alpha.0` to `alpha.1` over all steps.
    pub alpha: (f32, f32),
}

impl Default for FlowSomParams {
    fn default() -> Self {
        Self {
            xdim: 10,
            ydim: 10,
            rlen: 10,
            alpha: (0.05, 0.01),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct MstEdge {
    pub a: u32,
    pub b: u32,
    pub weight: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FlowSom {
    pub xdim: usize,
    pub ydim: usize,
    pub d: usize,
    /// `nodes * d` codebook, node index = `y * xdim + x`.
    pub codes: Vec<f32>,
    /// Winning node per event (file order).
    pub assignments: Vec<u32>,
    pub counts: Vec<u32>,
    /// Minimum spanning tree over node codebooks (Euclidean).
    pub mst: Vec<MstEdge>,
    /// Deterministic force-directed layout of the MST, scaled to `[0,1]^2`.
    pub layout: Vec<[f32; 2]>,
}

impl FlowSom {
    pub fn n_nodes(&self) -> usize {
        self.xdim * self.ydim
    }

    /// Cut the codebook into `k` metaclusters (average-linkage HAC).
    pub fn metacluster(&self, k: usize) -> Result<Vec<u32>, ClusterError> {
        metacluster_hac(&self.codes, self.n_nodes(), self.d, k)
    }

    /// ConsensusClusterPlus-style metaclustering of the codebook.
    pub fn metacluster_consensus(
        &self,
        k: usize,
        reps: usize,
        seed: u64,
        progress: Progress<'_>,
    ) -> Result<Vec<u32>, ClusterError> {
        let params = ConsensusParams {
            k,
            reps,
            fraction: 0.9,
            seed,
        };
        metacluster_consensus(&self.codes, self.n_nodes(), self.d, &params, progress)
    }

    /// Metacluster label of every event given per-node metacluster labels.
    pub fn event_labels(&self, node_meta: &[u32]) -> Vec<u32> {
        self.assignments
            .iter()
            .map(|&nd| node_meta.get(nd as usize).copied().unwrap_or(0))
            .collect()
    }
}

/// Train a self-organising map on a grid and summarise it the way the FlowSOM R package does.
///
/// Online training: each step picks the next event of a per-pass seeded permutation, finds the
/// winning node, and moves nodes within the current grid radius toward the event with a Gaussian
/// falloff. The radius decays linearly from the 67th percentile of grid distances to 0.
pub fn flowsom(
    data: &[f32],
    n: usize,
    d: usize,
    params: &FlowSomParams,
    seed: u64,
    progress: Progress<'_>,
) -> Result<FlowSom, ClusterError> {
    check_data(data, n, d)?;
    let (xdim, ydim) = (params.xdim, params.ydim);
    if xdim == 0 || ydim == 0 || params.rlen == 0 {
        return Err(ClusterError::InvalidParam(
            "xdim, ydim and rlen must be positive".into(),
        ));
    }
    let m = xdim * ydim;
    let mut r = rng(seed);
    let row = |i: usize| &data[i * d..(i + 1) * d];

    // Initial codebook: distinct random events (with replacement only when n < nodes).
    let mut codes = vec![0f32; m * d];
    if n >= m {
        let mut idx: Vec<usize> = (0..n).collect();
        let (head, _) = idx.partial_shuffle(&mut r, m);
        for (c, &i) in head.iter().enumerate() {
            codes[c * d..(c + 1) * d].copy_from_slice(row(i));
        }
    } else {
        for c in 0..m {
            codes[c * d..(c + 1) * d].copy_from_slice(row(r.random_range(0..n)));
        }
    }

    // Grid distances and initial radius.
    let gx = |c: usize| (c % xdim) as f32;
    let gy = |c: usize| (c / xdim) as f32;
    let mut gd = vec![0f32; m * m];
    for a in 0..m {
        for b in 0..m {
            let (dx, dy) = (gx(a) - gx(b), gy(a) - gy(b));
            gd[a * m + b] = (dx * dx + dy * dy).sqrt();
        }
    }
    let mut sorted = gd.clone();
    sorted.sort_by(f32::total_cmp);
    let radius0 = sorted[((sorted.len() - 1) as f64 * 0.67) as usize];

    let total_steps = (params.rlen * n) as f64;
    let mut step = 0usize;
    let mut order: Vec<usize> = (0..n).collect();
    let report_every = (n / 50).max(1);
    for pass in 0..params.rlen {
        order.shuffle(&mut r);
        for (pos, &i) in order.iter().enumerate() {
            let frac = (step as f64 / total_steps) as f32;
            let alpha = params.alpha.0 + (params.alpha.1 - params.alpha.0) * frac;
            let radius = radius0 * (1.0 - frac);
            let x = row(i);
            let (mut w, mut bd) = (0usize, f32::INFINITY);
            for c in 0..m {
                let dd = sqdist(x, &codes[c * d..(c + 1) * d]);
                if dd < bd {
                    bd = dd;
                    w = c;
                }
            }
            let sigma2 = (radius * 0.5).max(1e-6).powi(2);
            for c in 0..m {
                let g = gd[w * m + c];
                if g <= radius || c == w {
                    let h = alpha * libm::expf(-(g * g) / (2.0 * sigma2));
                    for (cv, xv) in codes[c * d..(c + 1) * d].iter_mut().zip(x) {
                        *cv += h * (xv - *cv);
                    }
                }
            }
            step += 1;
            if pos % report_every == 0 {
                tick(progress, step as f32 / total_steps as f32 * 0.95)?;
            }
        }
        let _ = pass;
    }

    // Final assignment and counts.
    let mut assignments = vec![0u32; n];
    let mut counts = vec![0u32; m];
    for (i, slot) in assignments.iter_mut().enumerate() {
        let x = row(i);
        let (mut w, mut bd) = (0usize, f32::INFINITY);
        for c in 0..m {
            let dd = sqdist(x, &codes[c * d..(c + 1) * d]);
            if dd < bd {
                bd = dd;
                w = c;
            }
        }
        *slot = w as u32;
        counts[w] += 1;
    }

    let mst = prim_mst(&codes, m, d);
    let layout = mst_layout(&mst, m, xdim);
    tick(progress, 1.0)?;
    Ok(FlowSom {
        xdim,
        ydim,
        d,
        codes,
        assignments,
        counts,
        mst,
        layout,
    })
}

fn prim_mst(codes: &[f32], m: usize, d: usize) -> Vec<MstEdge> {
    if m < 2 {
        return Vec::new();
    }
    let dist =
        |a: usize, b: usize| sqdist(&codes[a * d..(a + 1) * d], &codes[b * d..(b + 1) * d]).sqrt();
    let mut in_tree = vec![false; m];
    let mut best = vec![f32::INFINITY; m];
    let mut from = vec![0usize; m];
    in_tree[0] = true;
    for (j, b) in best.iter_mut().enumerate().skip(1) {
        *b = dist(0, j);
    }
    let mut edges = Vec::with_capacity(m - 1);
    for _ in 1..m {
        let mut v = usize::MAX;
        for j in 0..m {
            if !in_tree[j] && (v == usize::MAX || best[j] < best[v]) {
                v = j;
            }
        }
        in_tree[v] = true;
        edges.push(MstEdge {
            a: from[v] as u32,
            b: v as u32,
            weight: best[v],
        });
        for j in 0..m {
            if !in_tree[j] {
                let dd = dist(v, j);
                if dd < best[j] {
                    best[j] = dd;
                    from[j] = v;
                }
            }
        }
    }
    edges
}

/// Fruchterman-Reingold on the MST, started from the SOM grid so the result is deterministic.
fn mst_layout(mst: &[MstEdge], m: usize, xdim: usize) -> Vec<[f32; 2]> {
    let mut pos: Vec<[f64; 2]> = (0..m)
        .map(|c| [(c % xdim) as f64, (c / xdim) as f64])
        .collect();
    if m < 2 {
        return pos.iter().map(|p| [p[0] as f32, p[1] as f32]).collect();
    }
    let k = (m as f64).sqrt().recip().max(0.01) * (m as f64).sqrt();
    let iters = 300;
    let mut t = (xdim.max(m / xdim.max(1)) as f64) * 0.2;
    for _ in 0..iters {
        let mut disp = vec![[0.0f64; 2]; m];
        for a in 0..m {
            for b in a + 1..m {
                let (dx, dy) = (pos[a][0] - pos[b][0], pos[a][1] - pos[b][1]);
                let dist = (dx * dx + dy * dy).sqrt().max(1e-6);
                let f = k * k / dist;
                let (ux, uy) = (dx / dist * f, dy / dist * f);
                disp[a][0] += ux;
                disp[a][1] += uy;
                disp[b][0] -= ux;
                disp[b][1] -= uy;
            }
        }
        for e in mst {
            let (a, b) = (e.a as usize, e.b as usize);
            let (dx, dy) = (pos[a][0] - pos[b][0], pos[a][1] - pos[b][1]);
            let dist = (dx * dx + dy * dy).sqrt().max(1e-6);
            let f = dist * dist / k;
            let (ux, uy) = (dx / dist * f, dy / dist * f);
            disp[a][0] -= ux;
            disp[a][1] -= uy;
            disp[b][0] += ux;
            disp[b][1] += uy;
        }
        for c in 0..m {
            let len = (disp[c][0].powi(2) + disp[c][1].powi(2)).sqrt().max(1e-9);
            let s = len.min(t) / len;
            pos[c][0] += disp[c][0] * s;
            pos[c][1] += disp[c][1] * s;
        }
        t *= 0.98;
    }
    let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for p in &pos {
        for a in 0..2 {
            lo[a] = lo[a].min(p[a]);
            hi[a] = hi[a].max(p[a]);
        }
    }
    pos.iter()
        .map(|p| {
            let norm = |a: usize| {
                let span = hi[a] - lo[a];
                if span > 0.0 {
                    ((p[a] - lo[a]) / span) as f32
                } else {
                    0.5
                }
            };
            [norm(0), norm(1)]
        })
        .collect()
}
