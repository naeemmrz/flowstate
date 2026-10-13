use crate::util::sqdist;

/// Exact k-nearest neighbours, self excluded, ascending distance (ties by index). Returns `n * k`
/// indices row-major with `k` clamped to `n - 1`. O(n^2 d): used when no faster kNN graph is supplied.
pub fn knn_brute(data: &[f32], n: usize, d: usize, k: usize) -> (Vec<u32>, usize) {
    let k = k.min(n.saturating_sub(1));
    let mut out = Vec::with_capacity(n * k);
    let mut buf: Vec<(f32, u32)> = Vec::with_capacity(n);
    for i in 0..n {
        buf.clear();
        let x = &data[i * d..(i + 1) * d];
        for j in 0..n {
            if j != i {
                buf.push((sqdist(x, &data[j * d..(j + 1) * d]), j as u32));
            }
        }
        let cmp = |a: &(f32, u32), b: &(f32, u32)| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1));
        if k > 0 && k < buf.len() {
            buf.select_nth_unstable_by(k - 1, cmp);
            buf.truncate(k);
        }
        buf.sort_by(cmp);
        out.extend(buf.iter().take(k).map(|p| p.1));
    }
    (out, k)
}
