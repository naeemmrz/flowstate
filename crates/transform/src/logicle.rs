//! Parks/Moore logicle (Cytometry A 2012, "Update for the logicle data scale including
//! operational code implementations"). Bit-compatible target: flowCore / flowutils.

const TAYLOR_LENGTH: usize = 16;
const LUT_N: usize = 2048;

#[derive(Debug, Clone)]
pub struct Logicle {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    f: f64,
    x1: f64,
    x_taylor: f64,
    value_taylor: f64,
    taylor: [f64; TAYLOR_LENGTH],
    /// Values at LUT_N+1 equally spaced scale nodes from x1, with dx/dv at each node (cubic Hermite).
    lut_v: Vec<f64>,
    lut_m: Vec<f64>,
    lut_h: f64,
}

fn solve(b: f64, w: f64) -> f64 {
    if w == 0.0 {
        return b;
    }
    let tolerance = 2.0 * b * f64::EPSILON;
    let (mut d_lo, mut d_hi) = (0.0f64, b);
    let mut d = (d_lo + d_hi) / 2.0;
    let mut last_delta = d_hi - d_lo;
    let f_b = -2.0 * libm::log(b) + w * b;
    let mut f = 2.0 * libm::log(d) + f_b + w * d;
    for _ in 0..200 {
        let df = 2.0 / d + w;
        let delta;
        if ((d - d_hi) * df - f) * ((d - d_lo) * df - f) >= 0.0
            || (1.9 * f).abs() > (last_delta * df).abs()
        {
            delta = (d_hi - d_lo) / 2.0;
            d = d_lo + delta;
            if d == d_lo {
                return d;
            }
        } else {
            delta = f / df;
            let t = d;
            d -= delta;
            if d == t {
                return d;
            }
        }
        if delta.abs() < tolerance {
            return d;
        }
        last_delta = delta;
        f = 2.0 * libm::log(d) + f_b + w * d;
        if f > 0.0 {
            d_hi = d;
        } else {
            d_lo = d;
        }
    }
    d
}

impl Logicle {
    pub fn new(t: f64, w: f64, m: f64, a: f64) -> Option<Self> {
        let ok = t > 0.0 && m > 0.0 && w >= 0.0 && 2.0 * w <= m && -a <= w && a + w <= m - w;
        if !ok || ![t, w, m, a].iter().all(|v| v.is_finite()) {
            return None;
        }
        let w_n = w / (m + a);
        let x2 = a / (m + a);
        let x1 = x2 + w_n;
        let x0 = x2 + 2.0 * w_n;
        let b = (m + a) * std::f64::consts::LN_10;
        let d = solve(b, w_n);
        let c_a = libm::exp(x0 * (b + d));
        let mf_a = libm::exp(b * x1) - c_a / libm::exp(d * x1);
        let aa = t / ((libm::exp(b) - mf_a) - c_a / libm::exp(d));
        let c = c_a * aa;
        let f = -mf_a * aa;
        let x_taylor = x1 + w_n / 4.0;
        let mut taylor = [0.0; TAYLOR_LENGTH];
        let mut pos_coef = aa * libm::exp(b * x1);
        let mut neg_coef = -c / libm::exp(d * x1);
        for (i, t) in taylor.iter_mut().enumerate() {
            pos_coef *= b / (i as f64 + 1.0);
            neg_coef *= -d / (i as f64 + 1.0);
            *t = pos_coef + neg_coef;
        }
        taylor[1] = 0.0;
        let mut me = Self {
            a: aa,
            b,
            c,
            d,
            f,
            x1,
            x_taylor,
            value_taylor: 0.0,
            taylor,
            lut_v: Vec::new(),
            lut_m: Vec::new(),
            lut_h: 0.0,
        };
        me.value_taylor = me.series(x_taylor);
        me.build_lut();
        Some(me)
    }

    fn series(&self, scale: f64) -> f64 {
        let x = scale - self.x1;
        let mut sum = self.taylor[TAYLOR_LENGTH - 1] * x;
        for i in (2..TAYLOR_LENGTH - 1).rev() {
            sum = (sum + self.taylor[i]) * x;
        }
        (sum * x + self.taylor[0]) * x
    }

    fn build_lut(&mut self) {
        let h = (1.1 - self.x1) / LUT_N as f64;
        self.lut_h = h;
        for i in 0..=LUT_N {
            let x = self.x1 + h * i as f64;
            self.lut_v.push(if i == 0 { 0.0 } else { self.invert(x) });
            let dv =
                self.a * self.b * libm::exp(self.b * x) + self.c * self.d * libm::exp(-self.d * x);
            self.lut_m.push(1.0 / dv);
        }
    }

    /// Fast path: Hermite interpolation of the exact inverse (|error| ~1e-12 in scale units).
    fn apply_lut(&self, v: f64) -> Option<f64> {
        let top = self.lut_v[LUT_N];
        if v.is_nan() || v >= top {
            return None;
        }
        let i = self
            .lut_v
            .partition_point(|&k| k <= v)
            .saturating_sub(1)
            .min(LUT_N - 1);
        let (v0, v1) = (self.lut_v[i], self.lut_v[i + 1]);
        let dv = v1 - v0;
        let t = (v - v0) / dv;
        let (t2, t3) = (t * t, t * t * t);
        let (x0, x1) = (
            self.x1 + self.lut_h * i as f64,
            self.x1 + self.lut_h * (i + 1) as f64,
        );
        Some(
            (2.0 * t3 - 3.0 * t2 + 1.0) * x0
                + (t3 - 2.0 * t2 + t) * dv * self.lut_m[i]
                + (-2.0 * t3 + 3.0 * t2) * x1
                + (t3 - t2) * dv * self.lut_m[i + 1],
        )
    }

    pub fn apply(&self, value: f64) -> f64 {
        if !value.is_finite() {
            return value;
        }
        if value == 0.0 {
            return self.x1;
        }
        let v = value.abs();
        if let Some(x) = self.apply_lut(v) {
            return if value < 0.0 { 2.0 * self.x1 - x } else { x };
        }
        self.apply_exact(value)
    }

    /// Exact Halley solve (reference implementation; also the fallback outside the LUT).
    pub fn apply_exact(&self, value: f64) -> f64 {
        if !value.is_finite() {
            return value;
        }
        if !value.is_finite() {
            return value;
        }
        if value == 0.0 {
            return self.x1;
        }
        let negative = value < 0.0;
        let v = value.abs();
        let mut x = if v < self.value_taylor {
            self.x1 + v / self.taylor[0]
        } else {
            libm::log(v / self.a) / self.b
        };
        let tolerance = 3.0 * f64::EPSILON;
        for _ in 0..40 {
            let ae2bx = self.a * libm::exp(self.b * x);
            let ce2mdx = self.c / libm::exp(self.d * x);
            let y = if x < self.x_taylor {
                self.series(x) - v
            } else {
                (ae2bx + self.f) - (ce2mdx + v)
            };
            let abe2bx = self.b * ae2bx;
            let cde2mdx = self.d * ce2mdx;
            let dy = abe2bx + cde2mdx;
            let ddy = self.b * abe2bx - self.d * cde2mdx;
            let delta = y / (dy * (1.0 - y * ddy / (2.0 * dy * dy)));
            x -= delta;
            if delta.abs() < tolerance {
                break;
            }
        }
        if negative { 2.0 * self.x1 - x } else { x }
    }

    pub fn invert(&self, scale: f64) -> f64 {
        if !scale.is_finite() {
            return scale;
        }
        let negative = scale < self.x1;
        let s = if negative {
            2.0 * self.x1 - scale
        } else {
            scale
        };
        let inv = if s < self.x_taylor {
            self.series(s)
        } else {
            (self.a * libm::exp(self.b * s) - self.c / libm::exp(self.d * s)) + self.f
        };
        if negative { -inv } else { inv }
    }
}
