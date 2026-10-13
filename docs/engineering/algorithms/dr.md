# Dimensionality reduction (crates `knn`, `algos-dr`)

All routines are single-threaded, seeded (ChaCha8) and deterministic: identical input and seed give bit-identical
output on every platform. Long runs take a progress callback (`FnMut(f32) -> bool`, return `false` to cancel).

## kNN (`flowstate-knn`)
- `knn(data, n, d, k, seed)`: exact blocked brute force with early-abandon distance up to 20 000 points;
  above that, random-projection-forest seeding followed by NN-descent (Dong, Moses, Li 2011). Recall >= 0.95
  vs exact is tested on 5 000 points (measured well above that). Ties break by index.

## PCA
- Covariance matrix (f64) and cyclic Jacobi eigendecomposition (no external linear-algebra dependency, so it
  builds for wasm32 offline). Sign convention: the largest-magnitude loading of each component is positive.

## t-SNE
- Barnes-Hut (van der Maaten 2014), theta 0.5, perplexity-calibrated sparse affinities from 3 x perplexity
  neighbours, symmetrised P, momentum 0.5 then 0.8, Jacobs gains, PCA init (std 1e-4) or seeded random, optional
  PCA pre-reduction to 50 dimensions. Learning rate defaults to max(n/12, 200).
- `Schedule::OptSne` (Belkina et al. 2019): exaggeration n/10 (capped at 1000), early phase ends adaptively when the
  KL-divergence improvement rate stops increasing (at least 100, at most 750 iterations, never more than half of
  `n_iter`). Deviation: during the early phase the learning rate is limited to n / exaggeration (Linderman et al.
  2019 stability rule), because n/12 with exaggeration n/10 diverged in testing.
- Parity: not bit-comparable to bhtsne/openTSNE (different RNG, tree layout). Validated by trustworthiness
  (k = 10) >= 0.9 and silhouette > 0.5 on synthetic clusters.

## UMAP
- Port of the reference algorithm: smooth-kNN (rho, sigma by 64-step bisection, target log2(n_neighbors)),
  fuzzy-union symmetrisation, a/b by Levenberg-Marquardt (min_dist 0.1, spread 1 gives a = 1.577, b = 0.895),
  spectral initialisation by block orthogonal iteration (random uniform when the graph is disconnected),
  negative-sampling SGD with gradient clipping at 4. Epochs: 500 for n <= 10 000, else 200.
- Differences from umap-learn: no per-component spectral embedding; negative sampling RNG and edge order differ,
  so embeddings are not numerically identical; metric is euclidean only.

## Timings (release, one core, 20 mixed-Gaussian dimensions)
UMAP 20 000 events: ~20 s. t-SNE (1 000 iterations) 10 000 events: ~37 s.
