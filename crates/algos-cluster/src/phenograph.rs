use crate::louvain::{Graph, louvain};
use crate::util::{check_data, tick};
use crate::{ClusterError, Progress};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PhenoGraphParams {
    pub k: usize,
    pub resolution: f64,
}

impl Default for PhenoGraphParams {
    fn default() -> Self {
        Self {
            k: 30,
            resolution: 1.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PhenoGraphResult {
    /// Cluster per event, 0 = largest.
    pub labels: Vec<u32>,
    pub modularity: f64,
    pub n_clusters: usize,
    /// Effective k after clamping to `n - 1`.
    pub k: usize,
}

/// PhenoGraph: kNN (`flowstate-knn`: exact up to 20k events, NN-descent above) -> Jaccard-weighted shared-nearest-neighbour graph -> Louvain.
pub fn phenograph(
    data: &[f32],
    n: usize,
    d: usize,
    params: &PhenoGraphParams,
    seed: u64,
    progress: Progress<'_>,
) -> Result<PhenoGraphResult, ClusterError> {
    check_data(data, n, d)?;
    if params.k == 0 {
        return Err(ClusterError::InvalidParam("k must be at least 1".into()));
    }
    // stages: kNN 0..0.6, Jaccard weights 0.6..0.8, Louvain 0.8..1
    let g =
        flowstate_knn::knn_with_progress(data, n, d, params.k, seed, &mut |f| progress(0.6 * f))
            .ok_or(ClusterError::Cancelled)?;
    let (idx, k) = (g.idx, g.k);
    tick(progress, 0.6)?;
    let mut sub = |f: f32| progress(0.6 + 0.4 * f);
    phenograph_from_knn(&idx, n, k, params.resolution, seed, &mut sub)
}

/// PhenoGraph from a precomputed kNN graph: `idx` holds `n * k` neighbour indices per event,
/// nearest first, self excluded.
pub fn phenograph_from_knn(
    idx: &[u32],
    n: usize,
    k: usize,
    resolution: f64,
    seed: u64,
    progress: Progress<'_>,
) -> Result<PhenoGraphResult, ClusterError> {
    if idx.len() != n * k {
        return Err(ClusterError::Shape {
            expected: n * k,
            got: idx.len(),
        });
    }
    if let Some(&bad) = idx.iter().find(|&&v| v as usize >= n) {
        return Err(ClusterError::InvalidParam(format!(
            "neighbour index {bad} out of range for n = {n}"
        )));
    }
    if n == 0 || k == 0 {
        return Ok(PhenoGraphResult {
            labels: vec![0; n],
            modularity: 0.0,
            n_clusters: usize::from(n > 0),
            k,
        });
    }
    // Jaccard weight of the (self-excluded) neighbour sets, as Rphenograph: |A∩B| / (2k - |A∩B|).
    let mut stamp = vec![u32::MAX; n];
    let mut edges: Vec<(u32, u32, f64)> = Vec::with_capacity(n * k);
    for i in 0..n {
        let ni = &idx[i * k..(i + 1) * k];
        for &j in ni {
            stamp[j as usize] = i as u32;
        }
        for &j in ni {
            if j as usize == i {
                continue;
            }
            let nj = &idx[j as usize * k..(j as usize + 1) * k];
            let inter = nj
                .iter()
                .filter(|&&l| stamp[l as usize] == i as u32)
                .count();
            if inter > 0 {
                edges.push((i as u32, j, inter as f64 / (2 * k - inter) as f64));
            }
        }
        if i % 4096 == 0 {
            tick(progress, i as f32 / n as f32 * 0.5)?;
        }
    }
    let g = Graph::from_edges(n, &edges);
    tick(progress, 0.5)?;
    let mut sub = |f: f32| progress(0.5 + 0.5 * f);
    let (labels, modularity) = louvain(&g, resolution, seed, &mut sub)?;
    let n_clusters = labels.iter().copied().max().map_or(0, |m| m as usize + 1);
    Ok(PhenoGraphResult {
        labels,
        modularity,
        n_clusters,
        k,
    })
}
