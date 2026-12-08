//! Mass-cytometry (CyTOF / Helios) tools over `&[f32]` columns and `EventFrame`.
//!
//! * [`normalize_beads`]: Finck et al. 2013 bead normalisation (as CATALYST `normCytof`).
//! * [`debarcode`]: Zunder et al. 2015 single-cell debarcoding.
//! * [`gaussian_filter`]: Event_length / Gaussian-parameter debris and doublet filters.
//! * [`nnls_comp`] / [`estimate_spillover`]: CATALYST-style non-negative least-squares compensation.
//!
//! Everything is deterministic (no RNG, no threads) and never panics on user data.

#![forbid(unsafe_code)]

mod debarcode;
mod filters;
mod linalg;
mod nnls;
mod norm;

pub use debarcode::{
    BIMODALITY_THRESHOLD, BarcodeKey, BarcodeQuality, DebarcodeConfig, DebarcodeResult,
    MIN_MEDIAN_SEPARATION, bimodality_coefficient, debarcode, debarcode_columns,
    default_mahal_cutoff,
};
pub use filters::{
    GaussianFilter, auto_gaussian_filter, gaussian_filter, missing_gaussian_message,
    missing_gaussian_params, time_scale_hint,
};
pub use nnls::{SingleStain, Spill, estimate_spillover, nnls, nnls_comp, nnls_gram};
pub use norm::{BeadConfig, NormReport, NormResult, normalize_beads};

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum CytofError {
    #[error("channel {0:?} is not in this sample")]
    MissingChannel(String),
    #[error("{0}")]
    Invalid(String),
    #[error("too few events: {0}")]
    TooFew(String),
    #[error("singular matrix: {0}")]
    Singular(String),
}

/// `asinh(x / cofactor)`; a cofactor of 0 (or less) means "already transformed".
pub fn asinh_cofactor(x: f32, cofactor: f64) -> f64 {
    if cofactor > 0.0 {
        libm::asinh(x as f64 / cofactor)
    } else {
        x as f64
    }
}
