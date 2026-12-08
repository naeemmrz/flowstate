//! Robust 2-D predicates and point-in-shape tests. Polygon and ellipse include their boundary (rect/range/quadrant are min-inclusive, max-exclusive, see lib.rs).

const SPLITTER: f64 = 134_217_729.0; // 2^27 + 1

#[inline]
fn two_sum(a: f64, b: f64) -> (f64, f64) {
    let x = a + b;
    let bv = x - a;
    let av = x - bv;
    (x, (a - av) + (b - bv))
}

#[inline]
fn two_product(a: f64, b: f64) -> (f64, f64) {
    let x = a * b;
    let c = SPLITTER * a;
    let abig = c - a;
    let ahi = c - abig;
    let alo = a - ahi;
    let c = SPLITTER * b;
    let bbig = c - b;
    let bhi = c - bbig;
    let blo = b - bhi;
    let err1 = x - ahi * bhi;
    let err2 = err1 - alo * bhi;
    let err3 = err2 - ahi * blo;
    (x, alo * blo - err3)
}

/// Sign of the exact sum of `terms` (Shewchuk grow-expansion; zero components dropped).
fn exact_sum_sign(terms: &[f64; 16]) -> i8 {
    let mut e = [0.0f64; 17];
    let mut len = 0usize;
    for &t in terms {
        let mut q = t;
        let mut out = 0usize;
        for i in 0..len {
            let (s, h) = two_sum(q, e[i]);
            q = s;
            if h != 0.0 {
                e[out] = h;
                out += 1;
            }
        }
        if q != 0.0 {
            e[out] = q;
            out += 1;
        }
        len = out;
    }
    if len == 0 {
        0
    } else if e[len - 1] > 0.0 {
        1
    } else {
        -1
    }
}

#[cold]
fn orient_exact(a: [f64; 2], b: [f64; 2], p: [f64; 2]) -> i8 {
    let (d1h, d1l) = two_sum(b[0], -a[0]);
    let (d2h, d2l) = two_sum(p[1], -a[1]);
    let (d3h, d3l) = two_sum(b[1], -a[1]);
    let (d4h, d4l) = two_sum(p[0], -a[0]);
    let mut terms = [0.0f64; 16];
    let mut k = 0;
    for (u, v, sign) in [
        ((d1h, d1l), (d2h, d2l), 1.0),
        ((d3h, d3l), (d4h, d4l), -1.0),
    ] {
        for (x, y) in [(u.0, v.0), (u.0, v.1), (u.1, v.0), (u.1, v.1)] {
            let (hi, lo) = two_product(x, y);
            terms[k] = sign * hi;
            terms[k + 1] = sign * lo;
            k += 2;
        }
    }
    exact_sum_sign(&terms)
}

/// Sign of `(b - a) x (p - a)`: +1 when `p` is left of a->b, 0 when collinear, -1 when right.
#[inline]
pub fn orient2d(a: [f64; 2], b: [f64; 2], p: [f64; 2]) -> i8 {
    let l = (b[0] - a[0]) * (p[1] - a[1]);
    let r = (b[1] - a[1]) * (p[0] - a[0]);
    let det = l - r;
    let bound = 3.330_669_073_875_471_6e-16 * (l.abs() + r.abs());
    if det > bound {
        1
    } else if -det > bound {
        -1
    } else if l.abs() > 1e150 || r.abs() > 1e150 {
        // Dekker splitting would overflow; the filter is all we can offer here.
        if det > 0.0 {
            1
        } else if det < 0.0 {
            -1
        } else {
            0
        }
    } else {
        orient_exact(a, b, p)
    }
}

/// Precomputed polygon for repeated point queries.
pub struct Polygon {
    pts: Vec<[f64; 2]>,
    min: [f64; 2],
    max: [f64; 2],
}

impl Polygon {
    pub fn new(pts: &[[f64; 2]]) -> Option<Self> {
        if pts.len() < 3 || pts.iter().any(|p| !p[0].is_finite() || !p[1].is_finite()) {
            return None;
        }
        let mut min = [f64::INFINITY; 2];
        let mut max = [f64::NEG_INFINITY; 2];
        for p in pts {
            for d in 0..2 {
                min[d] = min[d].min(p[d]);
                max[d] = max[d].max(p[d]);
            }
        }
        Some(Self {
            pts: pts.to_vec(),
            min,
            max,
        })
    }

    /// Even-odd rule, boundary (edges and vertices) inclusive. NaN is never inside.
    pub fn contains(&self, x: f64, y: f64) -> bool {
        if x.is_nan() || y.is_nan() {
            return false;
        }
        if x < self.min[0] || x > self.max[0] || y < self.min[1] || y > self.max[1] {
            return false;
        }
        let p = [x, y];
        let n = self.pts.len();
        let mut inside = false;
        let mut a = self.pts[n - 1];
        for &b in &self.pts {
            let straddles = (a[1] > y) != (b[1] > y);
            let in_box = x >= a[0].min(b[0])
                && x <= a[0].max(b[0])
                && y >= a[1].min(b[1])
                && y <= a[1].max(b[1]);
            if straddles || in_box {
                let o = orient2d(a, b, p);
                if o == 0 && in_box {
                    return true;
                }
                if straddles {
                    // Upward edge: p strictly left means the edge lies to p's right.
                    if (b[1] > a[1] && o > 0) || (b[1] < a[1] && o < 0) {
                        inside = !inside;
                    }
                }
            }
            a = b;
        }
        inside
    }
}

/// Rotated ellipse, boundary inclusive.
pub struct Ellipse {
    cx: f64,
    cy: f64,
    a2: f64,
    b2: f64,
    cos: f64,
    sin: f64,
}

impl Ellipse {
    pub fn new(cx: f64, cy: f64, a: f64, b: f64, angle: f64) -> Option<Self> {
        let ok = [cx, cy, a, b, angle].iter().all(|v| v.is_finite()) && a > 0.0 && b > 0.0;
        ok.then(|| Self {
            cx,
            cy,
            a2: a * a,
            b2: b * b,
            cos: libm::cos(angle),
            sin: libm::sin(angle),
        })
    }

    #[inline]
    pub fn contains(&self, x: f64, y: f64) -> bool {
        let dx = x - self.cx;
        let dy = y - self.cy;
        let u = dx * self.cos + dy * self.sin;
        let v = -dx * self.sin + dy * self.cos;
        // false for NaN: comparison with NaN is false.
        u * u * self.b2 + v * v * self.a2 <= self.a2 * self.b2
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orient_exact_collinear_and_ulp() {
        assert_eq!(orient2d([0.0, 0.0], [1.0, 1.0], [0.5, 0.5]), 0);
        assert_eq!(orient2d([0.0, 0.0], [1.0, 1.0], [0.1, 0.1]), 0);
        let y = 0.1f64;
        let up = f64::from_bits(y.to_bits() + 1);
        assert_eq!(orient2d([0.0, 0.0], [1.0, 1.0], [y, up]), 1);
        let dn = f64::from_bits(y.to_bits() - 1);
        assert_eq!(orient2d([0.0, 0.0], [1.0, 1.0], [y, dn]), -1);
        assert_eq!(orient2d([0.0, 0.0], [1.0, 0.0], [0.5, 1.0]), 1);
        assert_eq!(orient2d([0.0, 0.0], [1.0, 0.0], [0.5, -1.0]), -1);
    }

    #[test]
    fn star_even_odd_center_outside() {
        // Pentagram {5/2}: centre has winding 2, so even-odd says outside.
        let pts: Vec<[f64; 2]> = (0..5)
            .map(|k| {
                let t = (k as f64) * 4.0 * std::f64::consts::PI / 5.0;
                [t.cos(), t.sin()]
            })
            .collect();
        let poly = Polygon::new(&pts).unwrap();
        assert!(!poly.contains(0.0, 0.0));
        assert!(poly.contains(0.9, 0.0) || poly.contains(0.8, 0.0));
    }

    #[test]
    fn boundary_inclusive_and_nan() {
        let poly = Polygon::new(&[[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 4.0]]).unwrap();
        for p in [[0.0, 0.0], [4.0, 4.0], [2.0, 0.0], [4.0, 2.0], [0.0, 3.0]] {
            assert!(poly.contains(p[0], p[1]), "{p:?}");
        }
        assert!(!poly.contains(4.000001, 2.0));
        assert!(!poly.contains(f64::NAN, 1.0));
    }

    #[test]
    fn concave_u_shape() {
        let poly = Polygon::new(&[
            [0.0, 0.0],
            [6.0, 0.0],
            [6.0, 6.0],
            [4.0, 6.0],
            [4.0, 2.0],
            [2.0, 2.0],
            [2.0, 6.0],
            [0.0, 6.0],
        ])
        .unwrap();
        assert!(poly.contains(1.0, 5.0));
        assert!(poly.contains(5.0, 5.0));
        assert!(poly.contains(3.0, 1.0));
        assert!(!poly.contains(3.0, 5.0));
        assert!(poly.contains(3.0, 2.0)); // on the notch floor
    }
}
