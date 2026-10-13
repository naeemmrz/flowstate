//! Pure numeric kernels. Columns are `&[f32]`; membership is a `&[u64]` bitset (bit i of word i/64,
//! LSB first, same layout as `flowstate_frame::Bitset`). Non-finite values are ignored everywhere.
//! Accumulation is f64 with chunked Welford merging so results do not depend on slice length tricks.

#![forbid(unsafe_code)]

mod hist;
mod summary;

pub use hist::{hist1d, hist2d};
pub use summary::{Summary, quantiles, summary};

use rand_chacha::ChaCha8Rng;
use rand_chacha::rand_core::{RngCore, SeedableRng};

/// Call `f(i)` for every selected index `i < len` (all indices when `mask` is `None`).
#[inline]
pub(crate) fn for_each_selected(len: usize, mask: Option<&[u64]>, mut f: impl FnMut(usize)) {
    match mask {
        None => (0..len).for_each(f),
        Some(words) => {
            for (wi, &w) in words.iter().enumerate() {
                let mut bits = w;
                while bits != 0 {
                    let i = wi * 64 + bits.trailing_zeros() as usize;
                    if i >= len {
                        return;
                    }
                    f(i);
                    bits &= bits - 1;
                }
            }
        }
    }
}

/// `k` distinct indices from `0..n`, ascending, deterministic for a seed (selection sampling).
/// Returns every index when `k >= n`.
pub fn subsample_indices(n: usize, k: usize, seed: u64) -> Vec<u32> {
    let n = n.min(u32::MAX as usize);
    if k >= n {
        return (0..n as u32).collect();
    }
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut out = Vec::with_capacity(k);
    let mut need = k as u64;
    for i in 0..n {
        let remaining = (n - i) as u64;
        // Lemire multiply-shift: uniform in 0..remaining without depending on rand's range code.
        let r = ((rng.next_u64() as u128 * remaining as u128) >> 64) as u64;
        if r < need {
            out.push(i as u32);
            need -= 1;
            if need == 0 {
                break;
            }
        }
    }
    out
}
