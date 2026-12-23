//! FlowJo biexponential transform.
//!
//! Faithful port of cytolib's `biexpTrans` (the code CytoML/flowWorkspace use to reproduce FlowJo),
//! itself a translation of TreeStar's Java routine. FlowJo's biex is *not* a logicle: it builds a
//! calibration table (raw value for every integer channel) and interpolates it with a natural
//! cubic spline. Quirks replicated on purpose (they affect the 4th-5th digit and FlowJo gates
//! were drawn on them): `logRoot` truncates `dX` to an integer before comparing, `exp()` of the
//! table index ratio is evaluated in `f32`, and the table spans `length+1` points.
//! Output scale = channel / length, i.e. in [0,1] over the table.
//! `invert` solves the forward spline exactly (cytolib re-fits a second spline instead); the two
//! agree to the spline's interpolation error.

use crate::spline::NaturalSpline;

#[derive(Debug, Clone)]
pub struct Biex {
    spline: NaturalSpline,
    length: f64,
}

fn log_root(b: f64, w: f64) -> f64 {
    let (mut x_lo, mut x_hi) = (0.0f64, b);
    let mut d = (x_lo + x_hi) / 2.0;
    let mut dx = ((x_lo - x_hi) as i64).abs() as f64;
    let mut dx_last = dx;
    let f_b = -2.0 * libm::log(b) + w * b;
    let mut f = 2.0 * libm::log(d) + w * b + f_b;
    let mut df = 2.0 / d + w;
    if w == 0.0 {
        return b;
    }
    for _ in 0..100 {
        if ((d - x_hi) * df - f) * ((d - x_lo) * df - f) >= 0.0
            || ((2.0 * f) as i64).abs() > ((dx_last * df) as i64).abs()
        {
            dx = (x_hi - x_lo) / 2.0;
            d = x_lo + dx;
            if d == x_lo {
                return d;
            }
        } else {
            dx = f / df;
            let t = d;
            d -= dx;
            if d == t {
                return d;
            }
        }
        if (dx as i64).abs() as f64 <= 1.0e-12 {
            return d;
        }
        dx_last = dx;
        f = 2.0 * libm::log(d) + w * d + f_b;
        df = 2.0 / d + w;
        if f < 0.0 {
            x_lo = d;
        } else {
            x_hi = d;
        }
    }
    d
}

/// Largest channel count a biexponential scale may ask for: a file can name any number.
pub const MAX_LENGTH: u32 = 65_536;

impl Biex {
    pub fn new(
        length: u32,
        positive: f64,
        negative: f64,
        width_basis: f64,
        max_value: f64,
    ) -> Option<Self> {
        // the tables below hold `length + 1` values each; FlowJo writes 256 or 4096
        if !(4..=MAX_LENGTH).contains(&length)
            || positive.is_nan()
            || positive <= 0.0
            || max_value.is_nan()
            || max_value <= 0.0
            || width_basis.is_nan()
            || width_basis >= 0.0
        {
            return None;
        }
        let channel_range = length as i64;
        let ln10 = libm::log(10.0);
        let mut decades = positive;
        let mut width = libm::log10(-width_basis);
        if !(0.5..=3.0).contains(&width) {
            width = 0.5;
        }
        decades -= width / 2.0;
        let extra = negative.max(0.0) + width / 2.0;
        let mut zero_chan = (extra * channel_range as f64 / (extra + decades)) as i64;
        zero_chan = zero_chan.min(channel_range / 2);
        if zero_chan > 0 {
            decades = extra * channel_range as f64 / zero_chan as f64;
        }
        width /= 2.0 * decades;

        let positive_range = ln10 * decades;
        let minimum = max_value / libm::exp(positive_range);
        let negative_range = log_root(positive_range, width);

        let n_points = (channel_range + 1) as usize;
        if zero_chan < 0 || zero_chan as usize >= n_points {
            return None;
        }
        let zc = zero_chan as usize;
        let mut pos = vec![0.0f64; n_points];
        let mut neg = vec![0.0f64; n_points];
        for j in 0..n_points {
            let ratio = (j as f32 / n_points as f32) as f64;
            pos[j] = libm::exp(ratio * positive_range);
            neg[j] = libm::exp(ratio * -negative_range);
        }
        let s = libm::exp((positive_range + negative_range) * (width + extra / decades));
        for v in &mut neg {
            *v *= s;
        }
        let s = pos[zc] - neg[zc];
        for j in zc..n_points {
            pos[j] = minimum * (pos[j] - neg[j] - s);
        }
        for j in 0..zc {
            let m = 2 * zc - j;
            if m >= n_points {
                return None;
            }
            pos[j] = -pos[m];
        }
        let vals: Vec<f64> = (0..n_points).map(|j| j as f64).collect();
        let strictly_increasing = pos.windows(2).all(|w| w[1] > w[0]);
        if !strictly_increasing {
            return None;
        }
        Some(Self {
            spline: NaturalSpline::new(pos, vals)?,
            length: length as f64,
        })
    }

    pub fn apply(&self, x: f64) -> f64 {
        self.spline.eval(x) / self.length
    }

    pub fn invert(&self, s: f64) -> f64 {
        self.spline.invert(s * self.length)
    }

    /// Raw-value calibration table (value of every integer channel), for tests and debugging.
    pub fn table(&self) -> &[f64] {
        self.spline.knots_x()
    }
}
