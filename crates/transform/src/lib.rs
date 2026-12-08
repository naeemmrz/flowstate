//! Scale transforms. A [`TransformSpec`] is the serialisable description; [`TransformSpec::compile`]
//! builds the (cached) evaluator. Every transform maps raw -> scale with an inverse; gate geometry
//! is stored in scale space, so forward and inverse must agree to ~1e-12 (biex: to its table).
//!
//! JSON form is fixed by `docs/engineering/engine-api.md` (`{"type":"logicle","t":..}` etc.).
//! `biex` additionally accepts an optional `length` (FlowJo channel count, default 4096; `.wsp`
//! files use 256 and the importer must pass it through for gate fidelity).

#![forbid(unsafe_code)]

mod biex;
mod logicle;
mod spline;
mod ticks;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

pub use biex::Biex;
pub use logicle::Logicle;
pub use ticks::Tick;

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum TransformError {
    #[error("invalid transform parameters: {0}")]
    Invalid(String),
}

fn default_decades() -> f64 {
    4.5
}
fn default_length() -> u32 {
    4096
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TransformSpec {
    Linear,
    Log {
        #[serde(default = "default_decades")]
        decades: f64,
        top: f64,
    },
    Logicle {
        t: f64,
        w: f64,
        m: f64,
        a: f64,
    },
    Biex {
        max_range: f64,
        positive: f64,
        negative: f64,
        width: f64,
        #[serde(default = "default_length")]
        length: u32,
    },
    Asinh {
        cofactor: f64,
    },
}

#[derive(Debug)]
enum Kind {
    Linear,
    Log { decades: f64, top: f64 },
    Logicle(Logicle),
    Biex(Biex),
    Asinh { cofactor: f64 },
}

/// A built transform. Cheap to share (`Arc`); all methods are pure.
#[derive(Debug)]
pub struct Compiled {
    kind: Kind,
}

impl Compiled {
    #[inline]
    pub fn apply(&self, x: f64) -> f64 {
        match &self.kind {
            Kind::Linear => x,
            Kind::Log { decades, top } => {
                if x.is_nan() {
                    return x;
                }
                let floor = top * libm::pow(10.0, -decades);
                (libm::log10(x.max(floor)) - libm::log10(*top) + decades) / decades
            }
            Kind::Logicle(l) => l.apply(x),
            Kind::Biex(b) => b.apply(x),
            Kind::Asinh { cofactor } => libm::asinh(x / cofactor),
        }
    }

    #[inline]
    pub fn invert(&self, s: f64) -> f64 {
        match &self.kind {
            Kind::Linear => s,
            Kind::Log { decades, top } => top * libm::pow(10.0, s * decades - decades),
            Kind::Logicle(l) => l.invert(s),
            Kind::Biex(b) => b.invert(s),
            Kind::Asinh { cofactor } => libm::sinh(s) * cofactor,
        }
    }

    pub fn apply_slice(&self, src: &[f32], dst: &mut [f32]) {
        let n = src.len().min(dst.len());
        for (d, &s) in dst[..n].iter_mut().zip(&src[..n]) {
            *d = self.apply(s as f64) as f32;
        }
    }

    pub fn invert_slice(&self, src: &[f32], dst: &mut [f32]) {
        let n = src.len().min(dst.len());
        for (d, &s) in dst[..n].iter_mut().zip(&src[..n]) {
            *d = self.invert(s as f64) as f32;
        }
    }

    pub fn default_range(&self, param_range: f64) -> [f64; 2] {
        let pr = if param_range.is_finite() && param_range > 0.0 {
            param_range
        } else {
            262144.0
        };
        match &self.kind {
            Kind::Linear => [0.0, pr],
            Kind::Log { .. } => [0.0, 1.0],
            // Room for negative spread, but never below the scale's own bottom (a narrow W
            // would otherwise spend a third of the axis on empty negative decades).
            Kind::Logicle(_) => [self.apply(-pr * 0.02).max(0.0), self.apply(pr)],
            Kind::Biex(_) => [0.0, 1.0],
            Kind::Asinh { cofactor } => [
                libm::asinh(-pr * 0.01 / cofactor),
                libm::asinh(pr / cofactor),
            ],
        }
    }

    pub fn ticks(&self, lo: f64, hi: f64) -> Vec<Tick> {
        let kmax = |raw_hi: f64, raw_lo: f64| -> i32 {
            let m = raw_hi.abs().max(raw_lo.abs());
            if m.is_finite() && m > 1.0 {
                libm::log10(m).ceil() as i32 + 1
            } else {
                1
            }
        };
        match &self.kind {
            Kind::Linear => ticks::linear_ticks(lo, hi),
            Kind::Log { .. } => {
                let (raw_lo, raw_hi) = (self.invert(lo), self.invert(hi));
                let (f, g) = (|x: f64| self.apply(x), |s: f64| self.invert(s));
                ticks::decade_ticks(&f, &g, lo, hi, kmax(raw_hi, raw_lo), false, false)
            }
            Kind::Logicle(_) | Kind::Biex(_) | Kind::Asinh { .. } => {
                let (raw_lo, raw_hi) = (self.invert(lo), self.invert(hi));
                let (f, g) = (|x: f64| self.apply(x), |s: f64| self.invert(s));
                ticks::decade_ticks(&f, &g, lo, hi, kmax(raw_hi, raw_lo), true, true)
            }
        }
    }
}

fn cache() -> &'static Mutex<HashMap<String, Arc<Compiled>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Arc<Compiled>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

impl TransformSpec {
    pub fn validate(&self) -> Result<(), TransformError> {
        self.build().map(|_| ())
    }

    fn build(&self) -> Result<Compiled, TransformError> {
        let bad = |s: &str| Err(TransformError::Invalid(s.to_string()));
        let kind = match *self {
            TransformSpec::Linear => Kind::Linear,
            TransformSpec::Log { decades, top } => {
                if !(decades > 0.0 && top > 0.0 && decades.is_finite() && top.is_finite()) {
                    return bad("log needs decades > 0 and top > 0");
                }
                Kind::Log { decades, top }
            }
            TransformSpec::Logicle { t, w, m, a } => match Logicle::new(t, w, m, a) {
                Some(l) => Kind::Logicle(l),
                None => return bad("logicle needs T>0, M>0, 0<=W<=M/2, -A<=W, A+W<=M-W"),
            },
            TransformSpec::Biex {
                max_range,
                positive,
                negative,
                width,
                length,
            } => match Biex::new(length, positive, negative, width, max_range) {
                Some(b) => Kind::Biex(b),
                None => return bad("biex needs max_range>0, positive>0, width<0, length>=4"),
            },
            TransformSpec::Asinh { cofactor } => {
                if !(cofactor > 0.0 && cofactor.is_finite()) {
                    return bad("asinh needs cofactor > 0");
                }
                Kind::Asinh { cofactor }
            }
        };
        Ok(Compiled { kind })
    }

    /// Build (or fetch from the process-wide cache) the evaluator for this spec.
    pub fn compile(&self) -> Result<Arc<Compiled>, TransformError> {
        let key = self.canonical();
        if let Ok(g) = cache().lock()
            && let Some(c) = g.get(&key)
        {
            return Ok(c.clone());
        }
        let c = Arc::new(self.build()?);
        if let Ok(mut g) = cache().lock() {
            if g.len() >= 128 {
                g.clear();
            }
            g.insert(key, c.clone());
        }
        Ok(c)
    }

    /// Convenience wrappers. They return NaN for an invalid spec; use [`compile`](Self::compile)
    /// in loops and to get the error.
    pub fn apply(&self, x: f64) -> f64 {
        self.compile().map_or(f64::NAN, |c| c.apply(x))
    }

    pub fn invert(&self, s: f64) -> f64 {
        self.compile().map_or(f64::NAN, |c| c.invert(s))
    }

    pub fn apply_slice(&self, src: &[f32], dst: &mut [f32]) {
        match self.compile() {
            Ok(c) => c.apply_slice(src, dst),
            Err(_) => dst.iter_mut().for_each(|d| *d = f32::NAN),
        }
    }

    pub fn default_range(&self, param_range: f64) -> [f64; 2] {
        self.compile()
            .map_or([0.0, 1.0], |c| c.default_range(param_range))
    }

    pub fn ticks(&self, lo: f64, hi: f64) -> Vec<Tick> {
        self.compile()
            .map_or_else(|_| Vec::new(), |c| c.ticks(lo, hi))
    }

    /// Order-stable textual form: cache key and (later) the GatingML transform id.
    pub fn canonical(&self) -> String {
        match self {
            TransformSpec::Linear => "linear".into(),
            TransformSpec::Log { decades, top } => format!("log(d={decades:?},top={top:?})"),
            TransformSpec::Logicle { t, w, m, a } => {
                format!("logicle(T={t:?},W={w:?},M={m:?},A={a:?})")
            }
            TransformSpec::Biex {
                max_range,
                positive,
                negative,
                width,
                length,
            } => {
                format!(
                    "biex(max={max_range:?},pos={positive:?},neg={negative:?},w={width:?},len={length})"
                )
            }
            TransformSpec::Asinh { cofactor } => format!("asinh(c={cofactor:?})"),
        }
    }
}
