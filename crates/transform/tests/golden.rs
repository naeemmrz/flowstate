use flowstate_transform::TransformSpec;
use serde_json::Value;

fn golden() -> Value {
    serde_json::from_str(include_str!("golden.json")).expect("golden.json parses")
}
fn f(v: &Value) -> f64 {
    v.as_f64().expect("number")
}
fn arr(v: &Value) -> Vec<f64> {
    v.as_array().expect("array").iter().map(f).collect()
}

#[test]
fn logicle_matches_flowutils() {
    let g = golden();
    for case in g["logicle"].as_array().expect("cases") {
        let spec = TransformSpec::Logicle {
            t: f(&case["t"]),
            w: f(&case["w"]),
            m: f(&case["m"]),
            a: f(&case["a"]),
        };
        let c = spec.compile().expect("valid");
        let (xs, ss, inv) = (arr(&case["x"]), arr(&case["scale"]), arr(&case["inv"]));
        for ((x, s), i) in xs.iter().zip(&ss).zip(&inv) {
            let got = c.apply(*x);
            assert!((got - s).abs() < 1e-6, "{spec:?} x={x}: got {got} want {s}");
            let back = c.invert(*s);
            assert!(
                (back - i).abs() <= 1e-6 * i.abs().max(1.0),
                "{spec:?} inv s={s}: got {back} want {i}"
            );
            let rt = c.invert(got);
            assert!(
                (rt - x).abs() <= 1e-6 * x.abs().max(1.0),
                "{spec:?} roundtrip x={x}: {rt}"
            );
        }
    }
}

#[test]
fn biex_tracks_flowkit_tables_and_spline() {
    let g = golden();
    for case in g["biex"].as_array().expect("cases") {
        let spec = TransformSpec::Biex {
            max_range: f(&case["max_range"]),
            positive: f(&case["positive"]),
            negative: f(&case["negative"]),
            width: f(&case["width"]),
            length: f(&case["length"]) as u32,
        };
        let c = spec.compile().expect("valid");
        let (probe, want) = (arr(&case["probe"]), arr(&case["scale_spline"]));
        let table = arr(&case["table"]);
        let (tlo, thi) = (table[0], table[table.len() - 1]);
        let mut worst: f64 = 0.0;
        for (x, w) in probe
            .iter()
            .zip(&want)
            .filter(|(x, _)| **x >= tlo && **x <= thi)
        {
            worst = worst.max((c.apply(*x) - w).abs());
        }
        // flowkit drops cytolib's integer-truncation in logRoot, so only a loose agreement is expected.
        assert!(worst < 2e-3, "{spec:?} worst |dscale| = {worst}");
        println!("biex {spec:?} worst={worst:.3e}");
    }
}
