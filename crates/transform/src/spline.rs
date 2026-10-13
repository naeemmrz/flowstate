//! Natural cubic spline, a literal port of the routine cytolib (via R's `splinefun`) uses for
//! FlowJo calibration tables, so evaluation (including linear extrapolation) matches CytoML.

#[derive(Debug, Clone)]
pub struct NaturalSpline {
    x: Vec<f64>,
    y: Vec<f64>,
    b: Vec<f64>,
    c: Vec<f64>,
    d: Vec<f64>,
}

impl NaturalSpline {
    /// Requires at least two strictly increasing knots.
    pub fn new(x: Vec<f64>, y: Vec<f64>) -> Option<Self> {
        let n = x.len();
        if n < 2 || y.len() != n {
            return None;
        }
        let (mut b, mut c, mut d) = (vec![0.0; n], vec![0.0; n], vec![0.0; n]);
        if n < 3 {
            b[0] = (y[1] - y[0]) / (x[1] - x[0]);
            b[1] = b[0];
            return Some(Self { x, y, b, c, d });
        }
        let nm1 = n - 2;
        d[0] = x[1] - x[0];
        c[1] = (y[1] - y[0]) / d[0];
        for i in 1..n - 1 {
            d[i] = x[i + 1] - x[i];
            b[i] = 2.0 * (d[i - 1] + d[i]);
            c[i + 1] = (y[i + 1] - y[i]) / d[i];
            c[i] = c[i + 1] - c[i];
        }
        for i in 2..n - 1 {
            let t = d[i - 1] / b[i - 1];
            b[i] -= t * d[i - 1];
            c[i] -= t * c[i - 1];
        }
        c[nm1] /= b[nm1];
        for i in (1..n - 2).rev() {
            c[i] = (c[i] - d[i] * c[i + 1]) / b[i];
        }
        c[0] = 0.0;
        c[n - 1] = 0.0;
        b[0] = (y[1] - y[0]) / d[0] - d[0] * c[1];
        c[0] = 0.0;
        d[0] = c[1] / d[0];
        b[n - 1] = (y[n - 1] - y[nm1]) / d[nm1] + d[nm1] * c[nm1];
        for i in 1..n - 1 {
            b[i] = (y[i + 1] - y[i]) / d[i] - d[i] * (c[i + 1] + 2.0 * c[i]);
            d[i] = (c[i + 1] - c[i]) / d[i];
            c[i] *= 3.0;
        }
        c[n - 1] = 0.0;
        d[n - 1] = 0.0;
        Some(Self { x, y, b, c, d })
    }

    pub fn knots_x(&self) -> &[f64] {
        &self.x
    }

    pub fn eval(&self, u: f64) -> f64 {
        if !u.is_finite() {
            return u;
        }
        let i = self.x.partition_point(|&k| k <= u).saturating_sub(1);
        let dx = u - self.x[i];
        let dd = if u < self.x[0] { 0.0 } else { self.d[i] };
        self.y[i] + dx * (self.b[i] + dx * (self.c[i] + dx * dd))
    }

    /// Smallest `u` knot interval containing `target` of the (monotone) curve, solved exactly.
    pub fn invert(&self, target: f64) -> f64 {
        if !target.is_finite() {
            return target;
        }
        let n = self.x.len();
        if target <= self.y[0] {
            return self.x[0] + (target - self.y[0]) / self.b[0];
        }
        if target >= self.y[n - 1] {
            return self.x[n - 1] + (target - self.y[n - 1]) / self.b[n - 1];
        }
        let i = (self.y.partition_point(|&k| k <= target).saturating_sub(1)).min(n - 2);
        let (mut lo, mut hi) = (self.x[i], self.x[i + 1]);
        for _ in 0..200 {
            let mid = 0.5 * (lo + hi);
            if mid == lo || mid == hi {
                break;
            }
            if self.eval(mid) < target {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        0.5 * (lo + hi)
    }
}
