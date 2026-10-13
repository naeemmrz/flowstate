//! Clustering algorithms over row-major `n x d` `f32` matrices.
//!
//! Every algorithm is deterministic for a given `seed` (ChaCha8, single-threaded, fixed iteration
//! order), so results are byte-identical across runs, thread counts and wasm vs native. Long
//! running functions take `progress: &mut dyn FnMut(f32) -> bool`: it receives a fraction in
//! `0..=1` and returns `false` to cancel, which surfaces as [`ClusterError::Cancelled`].

#![forbid(unsafe_code)]

mod error;
mod flowsom;
mod hac;
mod kmeans;
mod knn;
mod louvain;
mod phenograph;
mod summary;
mod util;

pub use error::ClusterError;
pub use flowsom::{FlowSom, FlowSomParams, MstEdge, flowsom};
pub use hac::{ConsensusParams, hac_average, metacluster_consensus, metacluster_hac};
pub use kmeans::{KMeans, kmeans, kmeans_full};
pub use knn::knn_brute;
pub use louvain::{Graph, louvain, modularity};
pub use phenograph::{PhenoGraphParams, PhenoGraphResult, phenograph, phenograph_from_knn};
pub use summary::{ClusterSummary, MemScores, adjusted_rand_index, cluster_medians, mem_scores};

/// Progress/cancel callback: receives a fraction in `0..=1`, returns `false` to cancel.
pub type Progress<'a> = &'a mut dyn FnMut(f32) -> bool;
