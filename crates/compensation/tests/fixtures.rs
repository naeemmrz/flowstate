use flowstate_compensation::{CompSpec, apply};
use std::path::PathBuf;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures")
}

fn check(name: &str) {
    let ds =
        flowstate_fcs::read(&std::fs::read(root().join("fcs/small").join(name)).unwrap()).unwrap();
    let s = ds.spillover.expect("fixture has a spillover matrix");
    let spec = CompSpec::new(s.detectors.clone(), s.values.clone());
    let out = apply(&ds.frame, &spec).unwrap();
    let g = std::fs::read(root().join("golden/fcs").join(format!("{name}.comp.f32"))).unwrap();
    let g: Vec<f32> = g
        .as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes(*c))
        .collect();
    let n = g.len() / spec.n();
    for (j, (_, data)) in out.iter().enumerate() {
        for i in 0..n {
            let (a, b) = (data[i], g[j * n + i]);
            assert!(
                (a - b).abs() <= 1e-4 * b.abs().max(1.0),
                "{name} det {j} event {i}: {a} vs {b}"
            );
        }
    }
}

#[test]
fn matches_numpy_on_test_comp_example() {
    check("test_comp_example.fcs");
}

#[test]
fn matches_numpy_on_fortessa() {
    check("fortessa_fcs30.fcs");
}
