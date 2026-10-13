use flowstate_wsp::import_wsp;
#[test]
fn smoke() {
    for f in ["8_color_ICS", "8_color_ICS_boolean_gate_testing", "8_color_ICS_with_ellipse", "simple_diamond_example_quad_gate", "test_data_diamond_biex_rect", "test_data_diamond_asinh_rect", "single_ellipse_51_events", "reused_quad_gate_with_child", "simple_poly_and_rect"] {
        let p = format!("{}/../../fixtures/wsp/{f}.wsp", env!("CARGO_MANIFEST_DIR"));
        let x = std::fs::read_to_string(p).unwrap();
        let r = import_wsp(&x).unwrap();
        println!("== {f}: ws={} v={:?} groups={:?}", r.workspace_name, r.flowjo_version, r.groups.iter().map(|g| (&g.name, g.samples.len())).collect::<Vec<_>>());
        for w in &r.warnings { println!("  WARN {w}"); }
        for s in &r.samples {
            println!("  sample {} id={} gates={} comp={} xforms={} total={:?}", s.name, s.sample_id, s.gates.len(), s.compensation.as_ref().map(|c| c.detectors.len()).unwrap_or(0), s.transforms.len(), s.expected_total);
            for g in s.gates.iter().take(4) { println!("    {} [{}] parent={:?} {}", g.path, g.gate.id, g.gate.parent, serde_json::to_string(&g.gate.shape).unwrap().chars().take(160).collect::<String>()); }
        }
    }
}
