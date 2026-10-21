use crate::{DrError, check_shape};

/// Principal components of row-major `n x d` data.
#[derive(Debug, Clone, PartialEq)]
pub struct Pca {
    /// `ncomp x d`, row-major; unit vectors, sign fixed so the largest-magnitude entry is positive.
    pub components: Vec<f64>,
    /// `n x ncomp`, row-major projections of the centred data.
    pub scores: Vec<f32>,
    /// Variance (sample, n-1) along each component, descending.
    pub explained_variance: Vec<f64>,
    /// `explained_variance / total_variance`: share of all input variance, so a partial set sums to < 1.
    pub explained_variance_ratio: Vec<f64>,
    /// Total variance of the input (trace of the covariance, all `d` dimensions).
    pub total_variance: f64,
    /// Column means subtracted before projection.
    pub mean: Vec<f64>,
}

/// Cyclic Jacobi eigendecomposition of a symmetric `d x d` matrix. Returns (eigenvalues, eigenvectors as
/// columns of a row-major matrix). Deterministic and accurate to ~1e-12 for the sizes used here.
pub(crate) fn jacobi_eigen(mut a: Vec<f64>, d: usize) -> (Vec<f64>, Vec<f64>) {
    let mut v = vec![0.0; d * d];
    for i in 0..d {
        v[i * d + i] = 1.0;
    }
    for _sweep in 0..100 {
        let mut off = 0.0;
        for p in 0..d {
            for q in p + 1..d {
                off += a[p * d + q] * a[p * d + q];
            }
        }
        if off < 1e-22 {
            break;
        }
        for p in 0..d {
            for q in p + 1..d {
                let apq = a[p * d + q];
                if apq.abs() < 1e-300 {
                    continue;
                }
                let theta = (a[q * d + q] - a[p * d + p]) / (2.0 * apq);
                let t = theta.signum() / (theta.abs() + (theta * theta + 1.0).sqrt());
                let t = if theta == 0.0 { 1.0 } else { t };
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                for k in 0..d {
                    let akp = a[k * d + p];
                    let akq = a[k * d + q];
                    a[k * d + p] = c * akp - s * akq;
                    a[k * d + q] = s * akp + c * akq;
                }
                for k in 0..d {
                    let apk = a[p * d + k];
                    let aqk = a[q * d + k];
                    a[p * d + k] = c * apk - s * aqk;
                    a[q * d + k] = s * apk + c * aqk;
                }
                for k in 0..d {
                    let vkp = v[k * d + p];
                    let vkq = v[k * d + q];
                    v[k * d + p] = c * vkp - s * vkq;
                    v[k * d + q] = s * vkp + c * vkq;
                }
            }
        }
    }
    let vals = (0..d).map(|i| a[i * d + i]).collect();
    (vals, v)
}

/// PCA via eigendecomposition of the covariance matrix.
pub fn pca(data: &[f32], n: usize, d: usize, ncomp: usize) -> Result<Pca, DrError> {
    check_shape(data, n, d)?;
    if n < 2 || d == 0 {
        return Err(DrError::Invalid(
            "PCA needs at least 2 events and 1 parameter".into(),
        ));
    }
    let ncomp = ncomp.min(d);
    let mut mean = vec![0.0f64; d];
    for row in data.chunks_exact(d) {
        for (m, &x) in mean.iter_mut().zip(row) {
            *m += x as f64;
        }
    }
    for m in &mut mean {
        *m /= n as f64;
    }
    let mut cov = vec![0.0f64; d * d];
    let mut centred = vec![0.0f64; d];
    for row in data.chunks_exact(d) {
        for ((c, &x), m) in centred.iter_mut().zip(row).zip(&mean) {
            *c = x as f64 - m;
        }
        for i in 0..d {
            let ci = centred[i];
            for j in i..d {
                cov[i * d + j] += ci * centred[j];
            }
        }
    }
    let denom = (n - 1) as f64;
    for i in 0..d {
        for j in i..d {
            let v = cov[i * d + j] / denom;
            cov[i * d + j] = v;
            cov[j * d + i] = v;
        }
    }
    let total: f64 = (0..d).map(|i| cov[i * d + i]).sum();
    let (vals, vecs) = jacobi_eigen(cov, d);
    let mut order: Vec<usize> = (0..d).collect();
    order.sort_by(|&a, &b| {
        vals[b]
            .partial_cmp(&vals[a])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.cmp(&b))
    });
    let mut components = vec![0.0f64; ncomp * d];
    let mut explained = Vec::with_capacity(ncomp);
    for (c, &col) in order.iter().take(ncomp).enumerate() {
        let mut big = 0usize;
        for k in 0..d {
            if vecs[k * d + col].abs() > vecs[big * d + col].abs() + 1e-12 {
                big = k;
            }
        }
        let sign = if vecs[big * d + col] < 0.0 { -1.0 } else { 1.0 };
        for k in 0..d {
            components[c * d + k] = sign * vecs[k * d + col];
        }
        explained.push(vals[col].max(0.0));
    }
    let mut scores = vec![0f32; n * ncomp];
    for (i, row) in data.chunks_exact(d).enumerate() {
        for c in 0..ncomp {
            let comp = &components[c * d..(c + 1) * d];
            let mut s = 0.0;
            for k in 0..d {
                s += (row[k] as f64 - mean[k]) * comp[k];
            }
            scores[i * ncomp + c] = s as f32;
        }
    }
    let ratio = explained
        .iter()
        .map(|v| if total > 0.0 { v / total } else { 0.0 })
        .collect();
    Ok(Pca {
        components,
        scores,
        explained_variance: explained,
        explained_variance_ratio: ratio,
        total_variance: total,
        mean,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_hand_computed_2d() {
        // Points on the line y = 2x plus symmetric offsets: first PC is (1,2)/sqrt5 up to sign convention.
        let data = [0.0f32, 0.0, 1.0, 2.0, 2.0, 4.0, 3.0, 6.0];
        let p = pca(&data, 4, 2, 2).unwrap();
        let s5 = 5f64.sqrt();
        assert!((p.components[0] - 1.0 / s5).abs() < 1e-9);
        assert!((p.components[1] - 2.0 / s5).abs() < 1e-9);
        // variance of t = 0..3 scaled by sqrt5: var(0,1,2,3)=5/3, times 5.
        assert!((p.explained_variance[0] - 25.0 / 3.0).abs() < 1e-9);
        assert!(p.explained_variance[1].abs() < 1e-9);
        // scores are centred projections
        assert!((p.scores[0] as f64 + 1.5 * s5).abs() < 1e-5);
        assert!((p.scores[6] as f64 - 1.5 * s5).abs() < 1e-5);
    }

    #[test]
    fn orthonormal_and_descending() {
        let (n, d) = (200, 6);
        let mut x = vec![0f32; n * d];
        let mut s = 12345u64;
        for v in x.iter_mut() {
            s = s
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            *v = ((s >> 40) as f32 / 16_777_216.0 - 0.5) * 4.0;
        }
        for i in 0..n {
            x[i * d + 1] += 2.0 * x[i * d];
        }
        let p = pca(&x, n, d, 4).unwrap();
        assert!(p.explained_variance.windows(2).all(|w| w[0] >= w[1]));
        for a in 0..4 {
            for b in 0..4 {
                let dot: f64 = (0..d)
                    .map(|k| p.components[a * d + k] * p.components[b * d + k])
                    .sum();
                assert!((dot - if a == b { 1.0 } else { 0.0 }).abs() < 1e-9);
            }
        }
    }

    #[test]
    fn ratio_is_share_of_total_variance() {
        // Independent axes with variances 4, 2, 1, 1 (known diagonal covariance): PC1+PC2 = 6/8.
        let sd = [2.0f64, 2f64.sqrt(), 1.0, 1.0];
        let n = 4000;
        let d = 4;
        let mut x = vec![0f32; n * d];
        let mut s = 99u64;
        let mut unif = || {
            s = s
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (s >> 11) as f64 / (1u64 << 53) as f64
        };
        for i in 0..n {
            for k in 0..d {
                // uniform on [-a, a] has variance a^2 / 3
                let a = sd[k] * 3f64.sqrt();
                x[i * d + k] = ((unif() * 2.0 - 1.0) * a) as f32;
            }
        }
        let p = pca(&x, n, d, 2).unwrap();
        assert!((p.total_variance - 8.0).abs() < 0.3, "{}", p.total_variance);
        let r = &p.explained_variance_ratio;
        assert!((r[0] - 0.5).abs() < 0.03, "{r:?}");
        assert!((r[1] - 0.25).abs() < 0.03, "{r:?}");
        assert!(r.iter().sum::<f64>() < 0.8);
        // all components together explain everything
        let all = pca(&x, n, d, d).unwrap();
        assert!((all.explained_variance_ratio.iter().sum::<f64>() - 1.0).abs() < 1e-9);
        // exact on a hand-computed covariance: points (±1, 0), (0, ±2) -> variances 2/3, 8/3
        let h = [1.0f32, 0.0, -1.0, 0.0, 0.0, 2.0, 0.0, -2.0];
        let q = pca(&h, 4, 2, 1).unwrap();
        assert!((q.total_variance - 10.0 / 3.0).abs() < 1e-9);
        assert!((q.explained_variance_ratio[0] - 0.8).abs() < 1e-9);
    }

    #[test]
    fn rejects_bad_input() {
        assert!(pca(&[1.0, 2.0, 3.0], 2, 2, 1).is_err());
        assert!(pca(&[f32::NAN, 1.0, 2.0, 3.0], 2, 2, 1).is_err());
    }
}
