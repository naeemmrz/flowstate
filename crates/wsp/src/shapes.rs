//! Geometry helpers shared by the FlowJo and GatingML importers.

use flowstate_gating::Shape;

/// Per-axis affine map from the source scale `g` to the engine scale: `ours = a*g + b`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Affine {
    pub a: f64,
    pub b: f64,
}

impl Affine {
    pub const IDENTITY: Affine = Affine { a: 1.0, b: 0.0 };
    pub fn apply(self, g: f64) -> f64 {
        self.a * g + self.b
    }
}

/// Ellipse `{x : (x-c)^T S^-1 (x-c) <= 1}` described by the symmetric matrix `S = [[p,q],[q,r]]`
/// (so semi-axes are the square roots of its eigenvalues).
fn ellipse_from_sym(c: [f64; 2], p: f64, q: f64, r: f64) -> Option<Shape> {
    let mean = (p + r) / 2.0;
    let rad = (((p - r) / 2.0).powi(2) + q * q).sqrt();
    let (l1, l2) = (mean + rad, mean - rad);
    if !(l1.is_finite() && l1 > 0.0 && l2.is_finite()) {
        return None;
    }
    let angle = 0.5 * libm::atan2(2.0 * q, p - r);
    Some(Shape::Ellipse {
        cx: c[0],
        cy: c[1],
        a: l1.sqrt(),
        b: l2.max(0.0).sqrt(),
        angle,
    })
}

/// Ellipse with semi-axes `a_len` (along direction `theta`) and `b_len` (perpendicular), centred at
/// `c`, all in the source scale; mapped to the engine scale by the per-axis affines.
pub fn ellipse_from_axes(
    c: [f64; 2],
    a_len: f64,
    b_len: f64,
    theta: f64,
    ax: Affine,
    ay: Affine,
) -> Option<Shape> {
    let (s, co) = libm::sincos(theta);
    // M = D * R(theta) * diag(a, b); S = M M^T
    let m = [
        [ax.a * a_len * co, -ax.a * b_len * s],
        [ay.a * a_len * s, ay.a * b_len * co],
    ];
    let p = m[0][0] * m[0][0] + m[0][1] * m[0][1];
    let q = m[0][0] * m[1][0] + m[0][1] * m[1][1];
    let r = m[1][0] * m[1][0] + m[1][1] * m[1][1];
    ellipse_from_sym([ax.apply(c[0]), ay.apply(c[1])], p, q, r)
}

/// GatingML ellipsoid: mean, covariance and squared distance in the source scale.
pub fn ellipse_from_cov(
    mean: [f64; 2],
    cov: [[f64; 2]; 2],
    dist2: f64,
    ax: Affine,
    ay: Affine,
) -> Option<Shape> {
    if !(dist2.is_finite() && dist2 > 0.0) {
        return None;
    }
    let p = ax.a * ax.a * cov[0][0] * dist2;
    let q = ax.a * ay.a * cov[0][1] * dist2;
    let r = ay.a * ay.a * cov[1][1] * dist2;
    ellipse_from_sym([ax.apply(mean[0]), ay.apply(mean[1])], p, q, r)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unpack(s: Shape) -> (f64, f64, f64, f64, f64) {
        match s {
            Shape::Ellipse {
                cx,
                cy,
                a,
                b,
                angle,
            } => (cx, cy, a, b, angle),
            _ => panic!("not an ellipse"),
        }
    }

    #[test]
    fn axis_aligned_with_identity() {
        let (cx, cy, a, b, ang) = unpack(
            ellipse_from_axes(
                [1.0, 2.0],
                3.0,
                1.0,
                0.0,
                Affine::IDENTITY,
                Affine::IDENTITY,
            )
            .unwrap(),
        );
        assert_eq!((cx, cy), (1.0, 2.0));
        assert!((a - 3.0).abs() < 1e-12 && (b - 1.0).abs() < 1e-12 && ang.abs() < 1e-12);
    }

    #[test]
    fn rotated_ellipse_keeps_axes_and_angle() {
        let th = 0.6;
        let (_, _, a, b, ang) = unpack(
            ellipse_from_axes([0.0, 0.0], 5.0, 2.0, th, Affine::IDENTITY, Affine::IDENTITY)
                .unwrap(),
        );
        assert!((a - 5.0).abs() < 1e-9 && (b - 2.0).abs() < 1e-9 && (ang - th).abs() < 1e-9);
    }

    #[test]
    fn covariance_matches_gatingml_example() {
        // Half-axes 10 and 5, rotated 45 degrees (ISAC compliance gate "Ellipse1").
        let (_, _, a, b, ang) = unpack(
            ellipse_from_cov(
                [12.99701, 16.22941],
                [[62.5, 37.5], [37.5, 62.5]],
                1.0,
                Affine::IDENTITY,
                Affine::IDENTITY,
            )
            .unwrap(),
        );
        assert!((a - 10.0).abs() < 1e-9 && (b - 5.0).abs() < 1e-9);
        assert!((ang - std::f64::consts::FRAC_PI_4).abs() < 1e-9);
    }

    #[test]
    fn degenerate_rejected() {
        assert!(
            ellipse_from_cov(
                [0.0; 2],
                [[0.0; 2]; 2],
                1.0,
                Affine::IDENTITY,
                Affine::IDENTITY
            )
            .is_none()
        );
        assert!(
            ellipse_from_cov(
                [0.0; 2],
                [[1.0, 0.0], [0.0, 1.0]],
                0.0,
                Affine::IDENTITY,
                Affine::IDENTITY
            )
            .is_none()
        );
    }
}
