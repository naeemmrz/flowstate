#![allow(dead_code)]
use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;

pub fn normal(r: &mut ChaCha8Rng) -> f32 {
    let u1: f64 = r.random_range(1e-12..1.0);
    let u2: f64 = r.random_range(0.0..1.0);
    ((-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos()) as f32
}

/// `n` events in `d` dims from `k` well-separated Gaussian blobs; returns (row-major data, truth).
pub fn blobs(n: usize, d: usize, k: usize, sd: f32, sep: f32, seed: u64) -> (Vec<f32>, Vec<u32>) {
    let mut r = ChaCha8Rng::seed_from_u64(seed);
    let centers: Vec<Vec<f32>> = (0..k)
        .map(|c| {
            (0..d)
                .map(|j| if (c >> (j % 4)) & 1 == 1 { sep } else { 0.0 } + (c as f32) * 0.37 * sep / 4.0)
                .collect()
        })
        .collect();
    let mut data = Vec::with_capacity(n * d);
    let mut truth = Vec::with_capacity(n);
    for i in 0..n {
        let c = i % k;
        truth.push(c as u32);
        for m in &centers[c] {
            data.push(m + sd * normal(&mut r));
        }
    }
    (data, truth)
}

pub fn no_progress() -> impl FnMut(f32) -> bool {
    |_| true
}
