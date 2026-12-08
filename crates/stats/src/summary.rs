use crate::for_each_selected;
use serde::{Deserialize, Serialize};

/// Summary of the selected, finite values. Fields are `None` when undefined (e.g. empty input).
/// `sd` is the sample standard deviation, `cv` is `100 * sd / mean` (percent), `rcv` is FlowJo's
/// robust CV `100 * 0.5 * (p84.13 - p15.87) / median` (the percentiles at one normal sd either side), percentiles use linear interpolation (numpy default),
/// `geomean` uses positive values only (`n_pos` of the `count`), `mode` is the centre of the fullest of 256 equal bins.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Summary {
    pub count: usize,
    pub mean: Option<f64>,
    pub sd: Option<f64>,
    pub cv: Option<f64>,
    pub rcv: Option<f64>,
    pub median: Option<f64>,
    pub geomean: Option<f64>,
    /// Events with a value > 0: the ones `geomean` is taken over.
    pub n_pos: usize,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub mode: Option<f64>,
    pub p5: Option<f64>,
    pub p10: Option<f64>,
    pub p25: Option<f64>,
    pub p75: Option<f64>,
    pub p90: Option<f64>,
    pub p95: Option<f64>,
    pub p99: Option<f64>,
    /// 0.1st and 99.9th percentiles: the range nearly every event lies in (axis fitting).
    pub p0_1: Option<f64>,
    pub p99_9: Option<f64>,
}

#[derive(Clone, Copy, Default)]
struct Moments {
    n: f64,
    mean: f64,
    m2: f64,
}

impl Moments {
    fn merge(self, o: Moments) -> Moments {
        if o.n == 0.0 {
            return self;
        }
        if self.n == 0.0 {
            return o;
        }
        let n = self.n + o.n;
        let delta = o.mean - self.mean;
        Moments {
            n,
            mean: self.mean + delta * o.n / n,
            m2: self.m2 + o.m2 + delta * delta * self.n * o.n / n,
        }
    }
}

fn chunk_moments(c: &[f32]) -> Moments {
    let (mut n, mut mean, mut m2) = (0.0f64, 0.0f64, 0.0f64);
    for &v in c {
        n += 1.0;
        let d = v as f64 - mean;
        mean += d / n;
        m2 += d * (v as f64 - mean);
    }
    Moments { n, mean, m2 }
}

/// Quantiles `ps` (each in 0..=1) of `values` with linear interpolation. Reorders `values`.
/// Expected O(n log k) via repeated selection; empty input gives `None`s.
pub fn quantiles(values: &mut [f32], ps: &[f64]) -> Vec<Option<f64>> {
    let n = values.len();
    if n == 0 {
        return vec![None; ps.len()];
    }
    let mut needed: Vec<usize> = Vec::with_capacity(ps.len() * 2);
    let pos: Vec<f64> = ps
        .iter()
        .map(|p| p.clamp(0.0, 1.0) * (n - 1) as f64)
        .collect();
    for p in &pos {
        let lo = p.floor() as usize;
        needed.push(lo);
        needed.push((lo + 1).min(n - 1));
    }
    needed.sort_unstable();
    needed.dedup();
    select_many(values, 0, &needed);
    pos.iter()
        .map(|p| {
            let lo = p.floor() as usize;
            let hi = (lo + 1).min(n - 1);
            let frac = p - lo as f64;
            Some(values[lo] as f64 * (1.0 - frac) + values[hi] as f64 * frac)
        })
        .collect()
}

/// Place the order statistic of every index in `idxs` (sorted, relative to the full array) at its
/// final position by recursive median-of-indices selection.
fn select_many(slice: &mut [f32], offset: usize, idxs: &[usize]) {
    if idxs.is_empty() || slice.is_empty() {
        return;
    }
    let mid = idxs.len() / 2;
    let target = idxs[mid] - offset;
    slice.select_nth_unstable_by(target, |a, b| a.total_cmp(b));
    let (left, rest) = slice.split_at_mut(target);
    select_many(left, offset, &idxs[..mid]);
    select_many(&mut rest[1..], offset + target + 1, &idxs[mid + 1..]);
}

pub fn summary(values: &[f32], mask: Option<&[u64]>) -> Summary {
    let mut v: Vec<f32> = Vec::new();
    for_each_selected(values.len(), mask, |i| {
        if values[i].is_finite() {
            v.push(values[i]);
        }
    });
    if v.is_empty() {
        return Summary::default();
    }
    let count = v.len();
    let moments = v
        .chunks(4096)
        .map(chunk_moments)
        .fold(Moments::default(), Moments::merge);
    let mean = moments.mean;
    let sd = (count > 1).then(|| (moments.m2 / (count as f64 - 1.0)).max(0.0).sqrt());
    let cv = sd.and_then(|s| (mean != 0.0).then(|| 100.0 * s / mean.abs()));

    let (mut lo, mut hi) = (f32::INFINITY, f32::NEG_INFINITY);
    let (mut ln_sum, mut n_pos) = (0.0f64, 0usize);
    for &x in &v {
        lo = lo.min(x);
        hi = hi.max(x);
        if x > 0.0 {
            ln_sum += libm::log(x as f64);
            n_pos += 1;
        }
    }
    let geomean = (n_pos > 0).then(|| libm::exp(ln_sum / n_pos as f64));

    let mode = if hi > lo {
        let (l, h) = (lo as f64, hi as f64);
        let scale = 256.0 / (h - l);
        let mut bins = [0u32; 256];
        for &x in &v {
            let b = (((x as f64 - l) * scale) as usize).min(255);
            bins[b] += 1;
        }
        let best = bins
            .iter()
            .enumerate()
            .fold(
                (0usize, 0u32),
                |a, (i, &c)| if c > a.1 { (i, c) } else { a },
            )
            .0;
        Some(l + (best as f64 + 0.5) / scale)
    } else {
        Some(lo as f64)
    };

    let ps = [
        0.05,
        0.10,
        0.158_655_253_931_457,
        0.25,
        0.50,
        0.75,
        0.841_344_746_068_543,
        0.90,
        0.95,
        0.99,
        0.001,
        0.999,
    ];
    let q = quantiles(&mut v, &ps);
    let rcv = match (q[2], q[6], q[4]) {
        (Some(a), Some(b), Some(m)) if m != 0.0 => Some(100.0 * 0.5 * (b - a) / m.abs()),
        _ => None,
    };
    Summary {
        count,
        mean: Some(mean),
        sd,
        cv,
        rcv,
        median: q[4],
        geomean,
        n_pos,
        min: Some(lo as f64),
        max: Some(hi as f64),
        mode,
        p5: q[0],
        p10: q[1],
        p25: q[3],
        p75: q[5],
        p90: q[7],
        p95: q[8],
        p99: q[9],
        p0_1: q[10],
        p99_9: q[11],
    }
}
