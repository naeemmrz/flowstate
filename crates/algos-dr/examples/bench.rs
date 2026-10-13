use flowstate_algos_dr::{TsneParams, UmapParams, tsne, umap};
use std::time::Instant;

fn data(n: usize, d: usize) -> Vec<f32> {
    let mut s = 0x1234_5678_9abc_def1u64;
    let mut next = move || {
        s ^= s << 13;
        s ^= s >> 7;
        s ^= s << 17;
        (s >> 11) as f64 / (1u64 << 53) as f64
    };
    let centres: Vec<f64> = (0..10 * d).map(|_| next() * 20.0).collect();
    (0..n * d)
        .map(|i| {
            let (row, k) = (i / d, i % d);
            (centres[(row % 10) * d + k] + (next() + next() + next() - 1.5) * 2.0) as f32
        })
        .collect()
}

fn main() {
    let which = std::env::args().nth(1).unwrap_or_default();
    if which == "umap" || which.is_empty() {
        let (n, d) = (20_000, 20);
        let x = data(n, d);
        let t = Instant::now();
        let y = umap(&x, n, d, &UmapParams::default(), &mut |_| true).expect("umap");
        println!(
            "umap {n}x{d}: {:.1}s ({} coords)",
            t.elapsed().as_secs_f64(),
            y.len()
        );
    }
    if which == "tsne" || which.is_empty() {
        let (n, d) = (10_000, 20);
        let x = data(n, d);
        let t = Instant::now();
        let y = tsne(&x, n, d, &TsneParams::default(), &mut |_| true).expect("tsne");
        println!(
            "tsne {n}x{d}: {:.1}s ({} coords)",
            t.elapsed().as_secs_f64(),
            y.len()
        );
    }
}
