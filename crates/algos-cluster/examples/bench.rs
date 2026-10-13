//! `cargo run --release -p flowstate-algos-cluster --example bench -- <flowsom_n> <pheno_n>`
use flowstate_algos_cluster::*;
use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;
use std::time::Instant;

fn blobs(n: usize, d: usize, k: usize, seed: u64) -> (Vec<f32>, Vec<u32>) {
    let mut r = ChaCha8Rng::seed_from_u64(seed);
    let mut x = Vec::with_capacity(n * d);
    let mut t = Vec::with_capacity(n);
    for i in 0..n {
        let c = i % k;
        t.push(c as u32);
        for j in 0..d {
            let u1: f64 = r.random_range(1e-12..1.0);
            let u2: f64 = r.random_range(0.0..1.0);
            let z = ((-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos()) as f32;
            x.push(if (c >> (j % 3)) & 1 == 1 { 6.0 } else { 0.0 } + c as f32 * 0.4 + z);
        }
    }
    (x, t)
}

fn main() {
    let a: Vec<usize> = std::env::args()
        .skip(1)
        .filter_map(|s| s.parse().ok())
        .collect();
    let (nf, np) = (
        a.first().copied().unwrap_or(200_000),
        a.get(1).copied().unwrap_or(20_000),
    );
    let d = 15;
    let (x, t) = blobs(nf, d, 8, 1);
    let t0 = Instant::now();
    let som = flowsom(&x, nf, d, &FlowSomParams::default(), 1, &mut |_| true).unwrap();
    let t1 = t0.elapsed();
    let meta = som.metacluster(8).unwrap();
    println!(
        "flowsom n={nf} d={d}: som {:.2?}, +hac ari={:.3} total {:.2?}",
        t1,
        adjusted_rand_index(&som.event_labels(&meta), &t),
        t0.elapsed()
    );
    let t0 = Instant::now();
    let km = kmeans(&x, nf, d, 8, 1, 50, &mut |_| true).unwrap();
    println!(
        "kmeans n={nf}: {:.2?} ari={:.3}",
        t0.elapsed(),
        adjusted_rand_index(&km, &t)
    );
    let (x, t) = blobs(np, d, 8, 2);
    let t0 = Instant::now();
    let r = phenograph(&x, np, d, &PhenoGraphParams::default(), 1, &mut |_| true).unwrap();
    println!(
        "phenograph n={np} d={d}: {:.2?} clusters={} Q={:.3} ari={:.3}",
        t0.elapsed(),
        r.n_clusters,
        r.modularity,
        adjusted_rand_index(&r.labels, &t)
    );
}
