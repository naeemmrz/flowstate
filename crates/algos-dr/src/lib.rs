//! Dimensionality reduction for cytometry embeddings: PCA, Barnes-Hut t-SNE and UMAP.
//!
//! All algorithms are single-threaded, seeded (ChaCha8) and deterministic: the same inputs and seed give
//! bit-identical output regardless of platform thread count. Long-running routines take a progress
//! callback `FnMut(f32) -> bool` (fraction in `0..=1`; return `false` to cancel).

#![forbid(unsafe_code)]

mod pca;
mod tsne;
mod umap;

pub use pca::{Pca, pca};
pub use tsne::{Schedule, TsneInit, TsneParams, tsne};
pub use umap::{UmapParams, fit_ab, umap};

/// Progress sink: receives the completed fraction and returns whether to continue.
pub type Progress<'a> = &'a mut dyn FnMut(f32) -> bool;

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum DrError {
    #[error("cancelled")]
    Cancelled,
    #[error("invalid input: {0}")]
    Invalid(String),
}

pub(crate) fn check_shape(data: &[f32], n: usize, d: usize) -> Result<(), DrError> {
    if data.len() != n * d {
        return Err(DrError::Invalid(format!(
            "data has {} values, expected n*d = {}",
            data.len(),
            n * d
        )));
    }
    if data.iter().any(|v| !v.is_finite()) {
        return Err(DrError::Invalid("data contains NaN or infinite values".into()));
    }
    Ok(())
}

/// Standard-normal sample from two uniforms (Box-Muller), deterministic given the rng stream.
pub(crate) fn gaussian(rng: &mut rand_chacha::ChaCha8Rng) -> f64 {
    use rand_chacha::rand_core::RngCore;
    let u1 = ((rng.next_u64() >> 11) as f64 + 1.0) / (1u64 << 53) as f64;
    let u2 = (rng.next_u64() >> 11) as f64 / (1u64 << 53) as f64;
    (-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos()
}

pub(crate) fn uniform(rng: &mut rand_chacha::ChaCha8Rng) -> f64 {
    use rand_chacha::rand_core::RngCore;
    (rng.next_u64() >> 11) as f64 / (1u64 << 53) as f64
}

#[cfg(test)]
pub(crate) mod testutil;
