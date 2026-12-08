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
        return Err(DrError::Invalid(
            "data contains NaN or infinite values".into(),
        ));
    }
    Ok(())
}

/// Standard-normal sample from two uniforms (Box-Muller), deterministic given the rng stream.
pub(crate) fn gaussian(rng: &mut rand_chacha::ChaCha8Rng) -> f64 {
    use rand_chacha::rand_core::RngCore;
    let u1 = ((rng.next_u64() >> 11) as f64 + 1.0) / (1u64 << 53) as f64;
    let u2 = (rng.next_u64() >> 11) as f64 / (1u64 << 53) as f64;
    (-2.0 * libm::log(u1)).sqrt() * libm::cos(std::f64::consts::TAU * u2)
}

pub(crate) fn uniform(rng: &mut rand_chacha::ChaCha8Rng) -> f64 {
    use rand_chacha::rand_core::RngCore;
    (rng.next_u64() >> 11) as f64 / (1u64 << 53) as f64
}

#[cfg(test)]
pub(crate) mod testutil;

#[cfg(test)]
mod quality {
    use super::*;
    use crate::testutil::{blobs, silhouette, trustworthiness};

    const N: usize = 3000;
    const D: usize = 10;

    fn run_umap(seed: u64) -> Vec<f32> {
        let (x, _) = blobs(N, D, 3, 11);
        let p = UmapParams {
            seed,
            ..UmapParams::default()
        };
        umap(&x, N, D, &p, &mut |_| true).unwrap()
    }

    #[test]
    fn umap_separates_clusters_and_preserves_neighbours() {
        let (x, labels) = blobs(N, D, 3, 11);
        let y = run_umap(1);
        assert!(silhouette(&y, &labels, 3) > 0.5);
        assert!(trustworthiness(&x, D, &y, N, 10) >= 0.9);
    }

    #[test]
    fn tsne_separates_clusters_and_preserves_neighbours() {
        let (x, labels) = blobs(N, D, 3, 11);
        let p = TsneParams {
            n_iter: 500,
            ..TsneParams::default()
        };
        let y = tsne(&x, N, D, &p, &mut |_| true).unwrap();
        assert!(silhouette(&y, &labels, 3) > 0.5);
        assert!(trustworthiness(&x, D, &y, N, 10) >= 0.9);
    }

    #[test]
    fn optsne_schedule_also_works() {
        let (x, labels) = blobs(N, D, 3, 11);
        let p = TsneParams {
            n_iter: 500,
            schedule: Schedule::OptSne,
            ..TsneParams::default()
        };
        let y = tsne(&x, N, D, &p, &mut |_| true).unwrap();
        assert!(silhouette(&y, &labels, 3) > 0.5);
        assert!(trustworthiness(&x, D, &y, N, 10) >= 0.9);
    }

    #[test]
    fn deterministic_and_cancellable() {
        assert_eq!(run_umap(3), run_umap(3));
        let (x, _) = blobs(300, D, 3, 5);
        let mut calls = 0;
        let r = tsne(&x, 300, D, &TsneParams::default(), &mut |_| {
            calls += 1;
            calls < 3
        });
        assert_eq!(r, Err(DrError::Cancelled));
        let r = umap(&x, 300, D, &UmapParams::default(), &mut |_| false);
        assert_eq!(r, Err(DrError::Cancelled));
    }

    #[test]
    fn progress_moves_through_the_neighbour_stage() {
        // above the exact kNN limit, so the search reports passes
        let n = 25_000;
        let (x, _) = blobs(n, D, 3, 7);
        let p = UmapParams {
            n_epochs: Some(20),
            ..UmapParams::default()
        };
        for (name, run) in [
            (
                "umap",
                Box::new(|f: &mut dyn FnMut(f32) -> bool| umap(&x, n, D, &p, f).map(|_| ()))
                    as Box<dyn Fn(&mut dyn FnMut(f32) -> bool) -> Result<(), DrError>>,
            ),
            (
                "tsne",
                Box::new(|f: &mut dyn FnMut(f32) -> bool| {
                    let tp = TsneParams {
                        n_iter: 250,
                        ..TsneParams::default()
                    };
                    tsne(&x[..3000 * D], 3000, D, &tp, f).map(|_| ())
                }),
            ),
        ] {
            let mut seen = Vec::new();
            run(&mut |f| {
                seen.push(f);
                true
            })
            .unwrap();
            assert!(seen.windows(2).all(|w| w[0] <= w[1]), "{name}: {seen:?}");
            // several reports before the first-stage boundary: it moves from the start
            let early = seen.iter().filter(|&&f| f > 0.0 && f < 0.15).count();
            assert!(early >= 2, "{name}: {seen:?}");
            assert_eq!(seen.last(), Some(&1.0));
        }
    }

    #[test]
    fn ab_matches_reference_values() {
        let (a, b) = fit_ab(1.0, 0.1);
        assert!(
            (a - 1.577).abs() < 0.02 && (b - 0.895).abs() < 0.01,
            "{a} {b}"
        );
    }
}
