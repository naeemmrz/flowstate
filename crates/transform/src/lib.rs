//! Scale transforms. Every transform is a pure `f64 -> f64` with an exact inverse.
//! M0 ships linear and arcsinh; logicle, FlowJo biex, log and hyperlog land in M1
//! with golden tests against flowCore.

#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TransformSpec {
    /// GatingML `flin`: y = (x + A) / (T + A)
    Linear { t: f64, a: f64 },
    /// GatingML `fasinh`: y = (asinh(x * sinh(M ln10) / T) + A ln10) / ((M + A) ln10)
    Asinh { t: f64, m: f64, a: f64 },
    /// Convenience form used by CyTOF (cofactor 5) and conventional (150): y = asinh(x / c)
    AsinhCofactor { cofactor: f64 },
}

impl TransformSpec {
    pub fn apply(&self, x: f64) -> f64 {
        match *self {
            TransformSpec::Linear { t, a } => (x + a) / (t + a),
            TransformSpec::Asinh { t, m, a } => {
                let ln10 = std::f64::consts::LN_10;
                ((x * (m * ln10).sinh() / t).asinh() + a * ln10) / ((m + a) * ln10)
            }
            TransformSpec::AsinhCofactor { cofactor } => (x / cofactor).asinh(),
        }
    }

    pub fn invert(&self, y: f64) -> f64 {
        match *self {
            TransformSpec::Linear { t, a } => y * (t + a) - a,
            TransformSpec::Asinh { t, m, a } => {
                let ln10 = std::f64::consts::LN_10;
                (y * (m + a) * ln10 - a * ln10).sinh() * t / (m * ln10).sinh()
            }
            TransformSpec::AsinhCofactor { cofactor } => y.sinh() * cofactor,
        }
    }

    /// Apply to a whole column (f32 storage, f64 arithmetic).
    pub fn apply_column(&self, src: &[f32], dst: &mut [f32]) {
        assert_eq!(src.len(), dst.len());
        for (d, &s) in dst.iter_mut().zip(src) {
            *d = self.apply(s as f64) as f32;
        }
    }

    /// Canonical, order-stable textual form: used as a cache key and as the GatingML id.
    pub fn canonical(&self) -> String {
        match self {
            TransformSpec::Linear { t, a } => format!("linear(T={t:?},A={a:?})"),
            TransformSpec::Asinh { t, m, a } => format!("asinh(T={t:?},M={m:?},A={a:?})"),
            TransformSpec::AsinhCofactor { cofactor } => format!("asinhc(c={cofactor:?})"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn gatingml_fasinh_reference_values() {
        // From the GatingML 2.0 spec examples: T=1000, M=4, A=1
        let t = TransformSpec::Asinh {
            t: 1000.0,
            m: 4.0,
            a: 1.0,
        };
        let cases = [
            (-10.0, -0.200_009),
            (-5.0, -0.139_829),
            (0.0, 0.2),
            (10.0, 0.600_009),
            (100.0, 0.8),
            (1000.0, 1.0),
        ];
        for (x, y) in cases {
            assert!((t.apply(x) - y).abs() < 1e-6, "x={x} got {}", t.apply(x));
        }
    }

    proptest! {
        #[test]
        fn inverse_roundtrip(x in -1e4f64..1e6, c in 1.0f64..500.0) {
            let t = TransformSpec::AsinhCofactor { cofactor: c };
            let back = t.invert(t.apply(x));
            prop_assert!((back - x).abs() <= 1e-9 * x.abs().max(1.0));
            let l = TransformSpec::Linear { t: 262144.0, a: 0.0 };
            prop_assert!((l.invert(l.apply(x)) - x).abs() <= 1e-9 * x.abs().max(1.0));
        }
    }
}
