//! Shared helpers for the quality tests: synthetic clusters, trustworthiness, silhouette.

use flowstate_knn::sq_dist;

/// `clusters` well-separated gaussian blobs in `d` dimensions, `n` points, labels = blob index.
pub fn blobs(n: usize, d: usize, clusters: usize, seed: u64) -> (Vec<f32>, Vec<usize>) {
    let mut s = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut next = move || {
        s ^= s << 13;
        s ^= s >> 7;
        s ^= s << 17;
        (s >> 11) as f64 / (1u64 << 53) as f64
    };
    let mut gauss = move || {
        let u1 = next().max(1e-12);
        let u2 = next();
        (-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos()
    };
    let centres: Vec<Vec<f64>> = (0..clusters)
        .map(|c| {
            (0..d)
                .map(|k| if k % clusters == c { 12.0 } else { 0.0 } + 3.0 * gauss())
                .collect()
        })
        .collect();
    let mut x = Vec::with_capacity(n * d);
    let mut labels = Vec::with_capacity(n);
    for i in 0..n {
        let c = i % clusters;
        labels.push(c);
        for centre in centres[c].iter().take(d) {
            x.push((centre + gauss()) as f32);
        }
    }
    (x, labels)
}

fn ranks_row(x: &[f32], n: usize, d: usize, i: usize) -> Vec<usize> {
    let mut order: Vec<usize> = (0..n).filter(|&j| j != i).collect();
    let xi = &x[i * d..(i + 1) * d];
    order.sort_by(|&a, &b| {
        sq_dist(xi, &x[a * d..(a + 1) * d])
            .partial_cmp(&sq_dist(xi, &x[b * d..(b + 1) * d]))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.cmp(&b))
    });
    order
}

/// Trustworthiness T(k) of embedding `y` (2-D) of high-dimensional `x` (Venna & Kaski 2001).
pub fn trustworthiness(x: &[f32], d: usize, y: &[f32], n: usize, k: usize) -> f64 {
    let mut penalty = 0.0;
    for i in 0..n {
        let orig = ranks_row(x, n, d, i);
        let mut rank = vec![0usize; n];
        for (r, &j) in orig.iter().enumerate() {
            rank[j] = r + 1;
        }
        let emb = ranks_row(y, n, 2, i);
        for &j in emb.iter().take(k) {
            if rank[j] > k {
                penalty += (rank[j] - k) as f64;
            }
        }
    }
    let nf = n as f64;
    let kf = k as f64;
    1.0 - 2.0 / (nf * kf * (2.0 * nf - 3.0 * kf - 1.0)) * penalty
}

/// Mean silhouette of a 2-D embedding under the given labels.
pub fn silhouette(y: &[f32], labels: &[usize], clusters: usize) -> f64 {
    let n = labels.len();
    let mut total = 0.0;
    for i in 0..n {
        let mut sums = vec![0.0f64; clusters];
        let mut cnt = vec![0usize; clusters];
        for j in 0..n {
            if i == j {
                continue;
            }
            sums[labels[j]] += (sq_dist(&y[2 * i..2 * i + 2], &y[2 * j..2 * j + 2]) as f64).sqrt();
            cnt[labels[j]] += 1;
        }
        let a = sums[labels[i]] / cnt[labels[i]].max(1) as f64;
        let b = (0..clusters)
            .filter(|&c| c != labels[i])
            .map(|c| sums[c] / cnt[c].max(1) as f64)
            .fold(f64::INFINITY, f64::min);
        total += (b - a) / a.max(b).max(1e-12);
    }
    total / n as f64
}
