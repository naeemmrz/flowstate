use crate::for_each_selected;

#[inline]
fn bin_of(v: f32, lo: f64, scale: f64, bins: usize) -> Option<usize> {
    let v = v as f64;
    if !v.is_finite() {
        return None;
    }
    let t = (v - lo) * scale;
    if t < 0.0 {
        return None;
    }
    let b = t as usize;
    if b < bins {
        Some(b)
    } else if t <= bins as f64 {
        Some(bins - 1) // upper edge inclusive
    } else {
        None
    }
}

fn valid_range(r: [f64; 2]) -> bool {
    r[0].is_finite() && r[1].is_finite() && r[1] > r[0]
}

/// Counts per bin over `range`; values outside the range are excluded.
pub fn hist1d(x: &[f32], mask: Option<&[u64]>, range: [f64; 2], bins: usize) -> Vec<f32> {
    let mut out = vec![0f32; bins];
    if bins == 0 || !valid_range(range) {
        return out;
    }
    let scale = bins as f64 / (range[1] - range[0]);
    for_each_selected(x.len(), mask, |i| {
        if let Some(b) = bin_of(x[i], range[0], scale, bins) {
            out[b] += 1.0;
        }
    });
    out
}

/// Row-major counts, index `iy * nx + ix`; `iy = 0` is `y_range[0]`. Events are excluded when either
/// coordinate is outside its range. `x` and `y` are paired up to the shorter length.
pub fn hist2d(
    x: &[f32],
    y: &[f32],
    mask: Option<&[u64]>,
    x_range: [f64; 2],
    y_range: [f64; 2],
    nx: usize,
    ny: usize,
) -> Vec<f32> {
    let mut out = vec![0f32; nx * ny];
    if nx == 0 || ny == 0 || !valid_range(x_range) || !valid_range(y_range) {
        return out;
    }
    let sx = nx as f64 / (x_range[1] - x_range[0]);
    let sy = ny as f64 / (y_range[1] - y_range[0]);
    for_each_selected(x.len().min(y.len()), mask, |i| {
        if let (Some(bx), Some(by)) = (
            bin_of(x[i], x_range[0], sx, nx),
            bin_of(y[i], y_range[0], sy, ny),
        ) {
            out[by * nx + bx] += 1.0;
        }
    });
    out
}
