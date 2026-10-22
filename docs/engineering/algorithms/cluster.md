# Clustering (`crates/algos-cluster`)

All routines take row-major `n x d` `f32` data, are single-threaded and seeded (ChaCha8), so output is
byte-identical across runs and between wasm and native. NaN/inf input is rejected with
`ClusterError::NonFinite`; long jobs take a `progress(frac) -> bool` callback (`false` cancels).

| Algorithm | Entry point | Provenance | Differences from the reference |
|---|---|---|---|
| k-means | `kmeans`, `kmeans_full` | Lloyd + k-means++ (Arthur & Vassilvitskii 2007) | 5 restarts up to 50k events, 1 above (sklearn `n_init=auto`), lowest inertia wins; stops when ≤0.1% of events change cluster; `k > n` clamps to `n`; empty clusters re-seeded on the farthest point |
| FlowSOM | `flowsom` | Van Gassen et al. 2015, R package `FlowSOM` | see below |
| Metaclustering | `FlowSom::metacluster`, `metacluster_consensus` | average-linkage HAC; ConsensusClusterPlus (Wilkerson & Hayes 2010) | consensus uses 0.9 subsampling of nodes, HAC on `1 - consensus`; no PAC/CDF plots |
| PhenoGraph | `phenograph`, `phenograph_from_knn` | Levine et al. 2015, `Rphenograph` | see below |
| Louvain | `louvain`, `modularity` | Blondel et al. 2008 | own implementation; resolution `gamma`; seeded node order |
| Summaries | `cluster_medians`, `mem_scores` | MEM: Diggins et al. 2017 | reference population is all other events |
| Agreement | `adjusted_rand_index` | Hubert & Arabie 1985 | |

## FlowSOM differences
- Online SOM over a seeded permutation of the events per pass (R draws samples differently), so results
  are not bit-identical to R for the same seed. Structure agreement is checked with ARI on synthetic and
  Levine-style data, not exact equality.
- Radius decays linearly from the 67th percentile of grid distances to 0 and alpha from 0.05 to 0.01 (as
  in R). Nodes within the radius move with a Gaussian falloff (sigma = radius/2); R applies a flat update
  inside the radius. At radius 0 only the winner moves, as in R.
- The MST layout is a deterministic Fruchterman-Reingold started from the grid, not igraph's layout.
- Metaclustering takes `k` explicitly; no automatic choice of `k`.

## PhenoGraph differences
- kNN excludes the point itself. Edge weight is the Jaccard index of neighbour sets
  `|A∩B| / (2k - |A∩B|)`; zero-weight edges are dropped; mutual neighbours sum (as Rphenograph).
- Louvain runs on the weighted graph with a seeded node order, one run (Rphenograph also runs one).
  Leiden refinement is not implemented.
- kNN comes from `flowstate-knn` (exact up to 20k events, NN-descent above), so clusterings above 20k
  events depend on the approximate graph. Clusters are numbered by descending size.

## MEM
Per cluster and marker: `sign(Δ) * (|Δ| + t)`, `Δ = median_cluster - median_rest`, `t = r - 1` for
`r = IQR_rest / IQR_cluster >= 1`, else `-(1/r - 1)`. Scores are clipped to `[-10, 10]`. Use transformed
data (arcsinh) so markers are comparable.

## Measured (release, 1 core, synthetic 15-D blobs)
| Task | Time |
|---|---|
| FlowSOM 10x10, rlen 10, 200k events | 3.6 s |
| k-means k=8, 200k events, 5 restarts | 2.3 s |
| PhenoGraph k=30, 20k events (exact kNN) | 4.7 s |
