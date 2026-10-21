use crate::util::{relabel_by_size, rng, tick};
use crate::{ClusterError, Progress};
use rand::seq::SliceRandom;

/// Undirected weighted graph in CSR form. Self-loops are stored separately in `loops` (the weight of
/// the loop edge); a node's degree is the sum of incident weights plus twice its loop weight.
#[derive(Debug, Clone, PartialEq)]
pub struct Graph {
    pub n: usize,
    offsets: Vec<usize>,
    nbrs: Vec<u32>,
    weights: Vec<f64>,
    loops: Vec<f64>,
}

impl Graph {
    /// Build from undirected edges given once each. Duplicate pairs are summed; `a == b` is a loop.
    pub fn from_edges(n: usize, edges: &[(u32, u32, f64)]) -> Graph {
        Self::from_edges_loops(n, edges, vec![0.0; n])
    }

    fn from_edges_loops(n: usize, edges: &[(u32, u32, f64)], mut loops: Vec<f64>) -> Graph {
        let mut canon: Vec<(u32, u32, f64)> = Vec::with_capacity(edges.len());
        for &(a, b, w) in edges {
            if a == b {
                loops[a as usize] += w;
            } else if a < b {
                canon.push((a, b, w));
            } else {
                canon.push((b, a, w));
            }
        }
        canon.sort_by_key(|x| (x.0, x.1));
        let mut merged: Vec<(u32, u32, f64)> = Vec::with_capacity(canon.len());
        for e in canon {
            match merged.last_mut() {
                Some(l) if l.0 == e.0 && l.1 == e.1 => l.2 += e.2,
                _ => merged.push(e),
            }
        }
        let mut deg = vec![0usize; n];
        for e in &merged {
            deg[e.0 as usize] += 1;
            deg[e.1 as usize] += 1;
        }
        let mut offsets = vec![0usize; n + 1];
        for i in 0..n {
            offsets[i + 1] = offsets[i] + deg[i];
        }
        let mut fill = offsets.clone();
        let mut nbrs = vec![0u32; offsets[n]];
        let mut weights = vec![0f64; offsets[n]];
        for &(a, b, w) in &merged {
            nbrs[fill[a as usize]] = b;
            weights[fill[a as usize]] = w;
            fill[a as usize] += 1;
            nbrs[fill[b as usize]] = a;
            weights[fill[b as usize]] = w;
            fill[b as usize] += 1;
        }
        Graph {
            n,
            offsets,
            nbrs,
            weights,
            loops,
        }
    }

    fn adj(&self, i: usize) -> impl Iterator<Item = (usize, f64)> + '_ {
        let r = self.offsets[i]..self.offsets[i + 1];
        self.nbrs[r.clone()]
            .iter()
            .zip(&self.weights[r])
            .map(|(&j, &w)| (j as usize, w))
    }

    fn degree(&self, i: usize) -> f64 {
        self.adj(i).map(|(_, w)| w).sum::<f64>() + 2.0 * self.loops[i]
    }

    /// `2m`: total weight counted from both ends.
    fn total2(&self) -> f64 {
        (0..self.n).map(|i| self.degree(i)).sum()
    }
}

/// Newman modularity with resolution `gamma` of a labelling.
pub fn modularity(g: &Graph, labels: &[u32], gamma: f64) -> f64 {
    let m2 = g.total2();
    if m2 <= 0.0 {
        return 0.0;
    }
    let nc = labels.iter().copied().max().map_or(0, |m| m as usize + 1);
    let mut inside = vec![0f64; nc];
    let mut tot = vec![0f64; nc];
    for i in 0..g.n {
        let c = labels[i] as usize;
        tot[c] += g.degree(i);
        inside[c] += 2.0 * g.loops[i];
        for (j, w) in g.adj(i) {
            if labels[j] as usize == c {
                inside[c] += w;
            }
        }
    }
    (0..nc)
        .map(|c| inside[c] / m2 - gamma * (tot[c] / m2).powi(2))
        .sum()
}

/// One local-moving phase. Returns the community of each node and whether anything moved.
fn local_move(g: &Graph, gamma: f64, order: &[usize]) -> (Vec<u32>, bool) {
    let n = g.n;
    let m2 = g.total2();
    let mut comm: Vec<u32> = (0..n as u32).collect();
    let deg: Vec<f64> = (0..n).map(|i| g.degree(i)).collect();
    let mut tot = deg.clone();
    let mut w_to = vec![0f64; n];
    let mut touched: Vec<usize> = Vec::new();
    let mut any = false;
    if m2 <= 0.0 {
        return (comm, false);
    }
    for _pass in 0..100 {
        let mut moved = false;
        for &i in order {
            let ci = comm[i] as usize;
            touched.clear();
            for (j, w) in g.adj(i) {
                let cj = comm[j] as usize;
                if w_to[cj] == 0.0 {
                    touched.push(cj);
                }
                w_to[cj] += w;
            }
            tot[ci] -= deg[i];
            let score =
                |c: usize, w_to: &[f64], tot: &[f64]| w_to[c] - gamma * tot[c] * deg[i] / m2;
            let mut best = ci;
            let mut best_score = score(ci, &w_to, &tot);
            for &c in &touched {
                let s = score(c, &w_to, &tot);
                if s > best_score + 1e-12 {
                    best_score = s;
                    best = c;
                }
            }
            tot[best] += deg[i];
            if best != ci {
                comm[i] = best as u32;
                moved = true;
                any = true;
            }
            for &c in &touched {
                w_to[c] = 0.0;
            }
        }
        if !moved {
            break;
        }
    }
    (comm, any)
}

fn renumber(comm: &[u32]) -> (Vec<u32>, usize) {
    let mut map = std::collections::HashMap::new();
    let out: Vec<u32> = comm
        .iter()
        .map(|&c| {
            let next = map.len() as u32;
            *map.entry(c).or_insert(next)
        })
        .collect();
    let k = map.len();
    (out, k)
}

fn aggregate(g: &Graph, comm: &[u32], nc: usize) -> Graph {
    let mut loops = vec![0f64; nc];
    let mut edges: Vec<(u32, u32, f64)> = Vec::new();
    for i in 0..g.n {
        let ci = comm[i];
        loops[ci as usize] += g.loops[i];
        for (j, w) in g.adj(i) {
            let cj = comm[j];
            if ci == cj {
                loops[ci as usize] += w * 0.5;
            } else if ci < cj {
                edges.push((ci, cj, w));
            }
        }
    }
    Graph::from_edges_loops(nc, &edges, loops)
}

/// Louvain community detection. Node visiting order is a seeded shuffle, so results are
/// deterministic. Returns labels (0 = largest community) and the modularity at `gamma`.
pub fn louvain(
    g: &Graph,
    gamma: f64,
    seed: u64,
    progress: Progress<'_>,
) -> Result<(Vec<u32>, f64), ClusterError> {
    if !(gamma > 0.0 && gamma.is_finite()) {
        return Err(ClusterError::InvalidParam(
            "resolution must be positive".into(),
        ));
    }
    let mut r = rng(seed);
    let mut cur = g.clone();
    let mut node2comm: Vec<u32> = (0..g.n as u32).collect();
    for level in 0..64 {
        // the first level does most of the work
        tick(progress, (1.0 - 0.4f32.powi(level)).min(0.99))?;
        let mut order: Vec<usize> = (0..cur.n).collect();
        order.shuffle(&mut r);
        let (comm, moved) = local_move(&cur, gamma, &order);
        if !moved {
            break;
        }
        let (comm, nc) = renumber(&comm);
        for v in node2comm.iter_mut() {
            *v = comm[*v as usize];
        }
        if nc == cur.n {
            break;
        }
        cur = aggregate(&cur, &comm, nc);
    }
    let labels = relabel_by_size(&node2comm);
    let q = modularity(g, &labels, gamma);
    tick(progress, 1.0)?;
    Ok((labels, q))
}
