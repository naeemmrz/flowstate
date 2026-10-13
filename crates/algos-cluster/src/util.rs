use crate::ClusterError;
use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;

pub(crate) fn rng(seed: u64) -> ChaCha8Rng {
    ChaCha8Rng::seed_from_u64(seed)
}

pub(crate) fn check_data(data: &[f32], n: usize, d: usize) -> Result<(), ClusterError> {
    if n == 0 || d == 0 {
        return Err(ClusterError::InvalidParam(
            "n and d must be positive".into(),
        ));
    }
    let expected = n
        .checked_mul(d)
        .ok_or_else(|| ClusterError::InvalidParam("n*d overflows".into()))?;
    if data.len() != expected {
        return Err(ClusterError::Shape {
            expected,
            got: data.len(),
        });
    }
    if let Some(p) = data.iter().position(|v| !v.is_finite()) {
        return Err(ClusterError::NonFinite {
            row: p / d,
            col: p % d,
        });
    }
    Ok(())
}

pub(crate) fn tick(p: &mut dyn FnMut(f32) -> bool, frac: f32) -> Result<(), ClusterError> {
    if p(frac.clamp(0.0, 1.0)) {
        Ok(())
    } else {
        Err(ClusterError::Cancelled)
    }
}

#[inline]
pub(crate) fn sqdist(a: &[f32], b: &[f32]) -> f32 {
    let mut s = 0.0f32;
    for (x, y) in a.iter().zip(b) {
        let t = x - y;
        s += t * t;
    }
    s
}

/// Renumber labels by order of first appearance (0, 1, 2, ...).
pub(crate) fn relabel_first_appearance(labels: &[u32]) -> Vec<u32> {
    let mut map = std::collections::HashMap::new();
    labels
        .iter()
        .map(|&l| {
            let next = map.len() as u32;
            *map.entry(l).or_insert(next)
        })
        .collect()
}

/// Renumber labels by descending cluster size (ties: smallest first member), giving 0 to the largest.
pub(crate) fn relabel_by_size(labels: &[u32]) -> Vec<u32> {
    let mut size: std::collections::BTreeMap<u32, (usize, usize)> = Default::default();
    for (i, &l) in labels.iter().enumerate() {
        let e = size.entry(l).or_insert((0, i));
        e.0 += 1;
    }
    let mut order: Vec<(u32, (usize, usize))> = size.into_iter().collect();
    order.sort_by(|a, b| b.1.0.cmp(&a.1.0).then(a.1.1.cmp(&b.1.1)));
    let map: std::collections::HashMap<u32, u32> = order
        .iter()
        .enumerate()
        .map(|(new, (old, _))| (*old, new as u32))
        .collect();
    labels.iter().map(|l| map[l]).collect()
}
