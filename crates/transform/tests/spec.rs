use flowstate_transform::{Tick, TransformSpec};
use proptest::prelude::*;

fn specs() -> Vec<TransformSpec> {
    vec![
        TransformSpec::Linear,
        TransformSpec::Log {
            decades: 4.5,
            top: 262144.0,
        },
        TransformSpec::Logicle {
            t: 262144.0,
            w: 0.5,
            m: 4.5,
            a: 0.0,
        },
        TransformSpec::Biex {
            max_range: 262144.0,
            positive: 4.41854,
            negative: 0.0,
            width: -10.0,
            length: 4096,
        },
        TransformSpec::Asinh { cofactor: 5.0 },
    ]
}

#[test]
fn json_shapes_match_engine_api() {
    let j = |s: &TransformSpec| serde_json::to_string(s).unwrap();
    assert_eq!(j(&TransformSpec::Linear), r#"{"type":"linear"}"#);
    assert_eq!(
        j(&TransformSpec::Asinh { cofactor: 5.0 }),
        r#"{"type":"asinh","cofactor":5.0}"#
    );
    let s: TransformSpec = serde_json::from_str(r#"{"type":"log","top":1000}"#).unwrap();
    assert_eq!(
        s,
        TransformSpec::Log {
            decades: 4.5,
            top: 1000.0
        }
    );
    let s: TransformSpec = serde_json::from_str(
        r#"{"type":"biex","max_range":262144,"positive":4.4,"negative":0,"width":-10}"#,
    )
    .unwrap();
    assert!(matches!(s, TransformSpec::Biex { length: 4096, .. }));
    let s: TransformSpec =
        serde_json::from_str(r#"{"type":"logicle","t":262144,"w":0.5,"m":4.5,"a":0}"#).unwrap();
    assert!(s.validate().is_ok());
}

#[test]
fn gatingml_fasinh_is_an_affine_image_of_asinh_cofactor() {
    // GatingML fasinh(T=1000,M=4,A=1) = (asinh(x/c) + A ln10) / ((M+A) ln10), c = T / sinh(M ln10)
    let ln10 = std::f64::consts::LN_10;
    let c = 1000.0 / (4.0 * ln10).sinh();
    let t = TransformSpec::Asinh { cofactor: c };
    for (x, y) in [
        (-10.0, -0.200_009),
        (-5.0, -0.139_829),
        (0.0, 0.2),
        (10.0, 0.600_009),
        (100.0, 0.8),
        (1000.0, 1.0),
    ] {
        let g = (t.apply(x) + ln10) / (5.0 * ln10);
        assert!((g - y).abs() < 1e-6, "x={x} got {g}");
    }
}

#[test]
fn linear_is_identity_and_log_clips() {
    assert_eq!(TransformSpec::Linear.apply(-5.5), -5.5);
    let l = TransformSpec::Log {
        decades: 4.0,
        top: 10000.0,
    };
    assert!((l.apply(10000.0) - 1.0).abs() < 1e-12);
    assert!((l.apply(1.0) - 0.0).abs() < 1e-12);
    assert_eq!(l.apply(-50.0), 0.0);
    assert!((l.invert(0.5) - 100.0).abs() < 1e-9);
}

#[test]
fn invalid_specs_are_rejected_and_nan() {
    let bad = [
        TransformSpec::Asinh { cofactor: 0.0 },
        TransformSpec::Logicle {
            t: 262144.0,
            w: 3.0,
            m: 4.5,
            a: 0.0,
        },
        TransformSpec::Biex {
            max_range: 1.0,
            positive: 4.0,
            negative: 0.0,
            width: 10.0,
            length: 256,
        },
        TransformSpec::Log {
            decades: 0.0,
            top: 1.0,
        },
    ];
    for b in bad {
        assert!(b.validate().is_err(), "{b:?}");
        assert!(b.apply(1.0).is_nan());
    }
}

#[test]
fn apply_slice_matches_scalar_and_passes_nan() {
    for s in specs() {
        let src = [-100.0f32, 0.0, 1.5, 1000.0, 250000.0, f32::NAN];
        let mut dst = [0.0f32; 6];
        s.apply_slice(&src, &mut dst);
        for i in 0..5 {
            assert!(
                (dst[i] as f64 - s.apply(src[i] as f64)).abs() < 1e-6,
                "{s:?}"
            );
        }
        assert!(dst[5].is_nan(), "{s:?}");
    }
}

#[test]
fn default_ranges_are_sane() {
    assert_eq!(
        TransformSpec::Linear.default_range(262144.0),
        [0.0, 262144.0]
    );
    for s in specs().into_iter().skip(1) {
        let [lo, hi] = s.default_range(262144.0);
        assert!(lo < hi, "{s:?}");
    }
    let [lo, hi] = TransformSpec::Logicle {
        t: 262144.0,
        w: 0.5,
        m: 4.5,
        a: 0.0,
    }
    .default_range(262144.0);
    // A narrow linear width: the axis starts at the scale's own bottom, not further down.
    assert!(lo == 0.0 && (hi - 1.0).abs() < 1e-9, "{lo} {hi}");
    // A wider one still shows 2 % of the range below zero.
    let wide = TransformSpec::Logicle {
        t: 262144.0,
        w: 1.5,
        m: 4.5,
        a: 0.0,
    };
    let [lo, _] = wide.default_range(262144.0);
    assert!(
        lo > 0.0 && (wide.invert(lo) + 262144.0 * 0.02).abs() < 1e-3,
        "{lo}"
    );
}

fn majors(t: &[Tick]) -> Vec<String> {
    t.iter()
        .filter(|t| t.major)
        .map(|t| t.label.clone())
        .collect()
}

#[test]
fn logicle_ticks_look_like_flowjo() {
    let s = TransformSpec::Logicle {
        t: 262144.0,
        w: 0.5,
        m: 4.5,
        a: 0.0,
    };
    let [lo, hi] = s.default_range(262144.0);
    let t = s.ticks(lo, hi);
    let m = majors(&t);
    assert!(m.contains(&"0".to_string()), "{m:?}");
    assert!(
        m.contains(&"10³".to_string())
            && m.contains(&"10⁴".to_string())
            && m.contains(&"10⁵".to_string()),
        "{m:?}"
    );
    assert!(t.iter().any(|t| !t.major), "expected minor ticks");
    assert!(t.windows(2).all(|w| w[0].value < w[1].value));
    assert!(
        t.iter()
            .all(|t| t.value >= lo - 1e-9 && t.value <= hi + 1e-9)
    );
    for tk in t.iter().filter(|t| t.major && t.label == "10⁴") {
        assert!((s.invert(tk.value) - 1e4).abs() < 1e-3);
    }
}

#[test]
fn linear_ticks_use_si_suffixes() {
    let t = TransformSpec::Linear.ticks(0.0, 262144.0);
    let m = majors(&t);
    assert!(
        m.contains(&"0".to_string())
            && m.contains(&"50K".to_string())
            && m.contains(&"100K".to_string()),
        "{m:?}"
    );
    assert!(majors(&TransformSpec::Linear.ticks(0.0, 2_000_000.0)).contains(&"1M".to_string()));
}

#[test]
fn log_and_asinh_ticks() {
    let l = TransformSpec::Log {
        decades: 4.0,
        top: 10000.0,
    };
    let m = majors(&l.ticks(0.0, 1.0));
    assert!(
        m.contains(&"10²".to_string()) && m.contains(&"10⁴".to_string()),
        "{m:?}"
    );
    assert!(
        !m.contains(&"0".to_string()) && !m.iter().any(|x| x.starts_with('-')),
        "{m:?}"
    );
    let a = TransformSpec::Asinh { cofactor: 5.0 };
    let [lo, hi] = a.default_range(10000.0);
    let m = majors(&a.ticks(lo, hi));
    assert!(
        m.contains(&"0".to_string()) && m.contains(&"10³".to_string()),
        "{m:?}"
    );
}

proptest! {
    #[test]
    fn inverse_apply_roundtrip(x in -2.0e4f64..2.6e5, c in 1.0f64..500.0, w in 0.1f64..1.5) {
        let tol = |v: f64| 1e-6 * v.abs().max(1.0);
        let asinh = TransformSpec::Asinh { cofactor: c };
        prop_assert!((asinh.invert(asinh.apply(x)) - x).abs() <= 1e-9 * x.abs().max(1.0));
        let lg = TransformSpec::Logicle { t: 262144.0, w, m: 4.5, a: 0.0 };
        prop_assert!((lg.invert(lg.apply(x)) - x).abs() <= tol(x), "logicle w={} x={}", w, x);
        let bx = TransformSpec::Biex { max_range: 262144.0, positive: 4.41854, negative: 0.0, width: -10.0, length: 4096 };
        let back = bx.invert(bx.apply(x));
        prop_assert!((back - x).abs() <= 1e-6 * x.abs().max(1.0), "biex x={} back={}", x, back);
        let lin = TransformSpec::Linear;
        prop_assert_eq!(lin.invert(lin.apply(x)), x);
        let lo = TransformSpec::Log { decades: 4.5, top: 262144.0 };
        if x > 10.0 {
            prop_assert!((lo.invert(lo.apply(x)) - x).abs() <= 1e-9 * x);
        }
    }

    #[test]
    fn transforms_are_monotone(a in -5000.0f64..2.6e5, d in 0.001f64..1000.0) {
        for s in specs() {
            if matches!(s, TransformSpec::Log { .. }) { continue; }
            prop_assert!(s.apply(a + d) >= s.apply(a) - 1e-12, "{:?} a={} d={}", s, a, d);
        }
    }
}

#[test]
fn logicle_lut_agrees_with_exact_solve() {
    use flowstate_transform::Logicle;
    for (t, w, m, a) in [
        (262144.0, 0.5, 4.5, 0.0),
        (262144.0, 1.2, 4.5, 0.0),
        (1e4, 0.3, 4.0, 0.5),
        (1e6, 1.0, 5.0, 0.0),
    ] {
        let l = Logicle::new(t, w, m, a).expect("valid");
        let mut worst: f64 = 0.0;
        for i in 0..20_000 {
            let u = i as f64 / 19_999.0;
            for v in [
                u * t * 1.3,
                -u * t * 0.2,
                u * 3.0,
                -u * 3.0,
                10f64.powf(u * 6.0 - 1.0),
            ] {
                worst = worst.max((l.apply(v) - l.apply_exact(v)).abs());
            }
        }
        assert!(worst < 1e-10, "T={t} W={w}: worst {worst}");
    }
}

#[test]
fn a_biexponential_with_an_absurd_length_is_refused() {
    // the length comes from a workspace or project file and sizes two tables; 300 million of it
    // ended the engine with "capacity overflow"
    use flowstate_transform::Biex;
    assert!(Biex::new(4096, 4.5, 0.0, -10.0, 262_144.0).is_some());
    assert!(Biex::new(65_536, 4.5, 0.0, -10.0, 262_144.0).is_some());
    assert!(Biex::new(65_537, 4.5, 0.0, -10.0, 262_144.0).is_none());
    assert!(Biex::new(300_000_000, 4.5, 0.0, -10.0, 262_144.0).is_none());
}
