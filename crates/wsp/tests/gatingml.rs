mod common;

use common::{assert_evaluates, fixture};
use flowstate_gating::{BoolOp, Shape};
use flowstate_transform::TransformSpec;
use flowstate_wsp::{ImportedGate, WspError, WspImport, import_gatingml, import_wsp};

fn gml(rel: &str) -> WspImport {
    import_gatingml(&fixture(&format!("gml/{rel}"))).unwrap_or_else(|e| panic!("{rel}: {e}"))
}

fn gates(i: &WspImport) -> &[ImportedGate] {
    &i.samples[0].gates
}

fn find<'a>(i: &'a WspImport, id: &str) -> &'a ImportedGate {
    gates(i)
        .iter()
        .find(|g| g.gate.id == id)
        .unwrap_or_else(|| panic!("gate {id}: {:?}", i.warnings))
}

#[test]
fn rectangle_and_range_and_polygon() {
    let r = gml("gml_rect1_gate.xml");
    assert_eq!(gates(&r).len(), 1);
    assert!(matches!(gates(&r)[0].gate.shape, Shape::Rect { .. }));
    assert_eq!(gates(&r)[0].gate.dims.len(), 2);
    let g = gml("gml_range_gate.xml");
    assert!(matches!(gates(&g)[0].gate.shape, Shape::Range { .. }));
    let p = gml("gml_poly1_gate.xml");
    let Shape::Polygon { points } = &gates(&p)[0].gate.shape else {
        panic!("polygon")
    };
    assert!(points.len() >= 3);
    for i in [&r, &g, &p] {
        assert_evaluates(&i.samples[0]).unwrap();
    }
}

#[test]
fn ellipsoid_from_covariance_matches_the_documented_half_axes() {
    let e = gml("gml_ellipse1_gate.xml");
    let Shape::Ellipse {
        cx,
        cy,
        a,
        b,
        angle,
    } = find(&e, "Ellipse1").gate.shape
    else {
        panic!()
    };
    assert!((cx - 12.99701).abs() < 1e-9 && (cy - 16.22941).abs() < 1e-9);
    // "Half-axes of this ellipse are 10 and 5, rotation 45 degress."
    assert!((a - 10.0).abs() < 1e-9 && (b - 5.0).abs() < 1e-9);
    assert!((angle - std::f64::consts::FRAC_PI_4).abs() < 1e-9);
    assert_evaluates(&e.samples[0]).unwrap();
}

#[test]
fn three_dimensional_ellipsoid_is_skipped_with_a_warning() {
    let e = gml("gml_ellipsoid3d_gate.xml");
    assert!(gates(&e).is_empty());
    assert!(
        e.warnings.iter().any(|w| w.contains("3-dimensional")),
        "{:?}",
        e.warnings
    );
}

#[test]
fn quadrants_become_open_ended_rectangles_and_children_keep_their_parent() {
    let q = gml("gml_parent_quadrant_rect_gate.xml");
    let (v2, v4) = (12.14748, 14.22417);
    assert_eq!(
        find(&q, "FL2P-FL4P").gate.shape,
        Shape::Rect {
            x: [Some(v2), None],
            y: [Some(v4), None]
        }
    );
    assert_eq!(
        find(&q, "FL2N-FL4P").gate.shape,
        Shape::Rect {
            x: [None, Some(v2)],
            y: [Some(v4), None]
        }
    );
    assert_eq!(
        find(&q, "FL2N-FL4N").gate.shape,
        Shape::Rect {
            x: [None, Some(v2)],
            y: [None, Some(v4)]
        }
    );
    assert_eq!(
        find(&q, "FL2P-FL4N").gate.shape,
        Shape::Rect {
            x: [Some(v2), None],
            y: [None, Some(v4)]
        }
    );
    let child = find(&q, "ParRectangle1");
    assert_eq!(child.gate.parent.as_deref(), Some("FL2P-FL4P"));
    let pos = gates(&q)
        .iter()
        .position(|g| g.gate.id == "FL2P-FL4P")
        .unwrap();
    let cpos = gates(&q)
        .iter()
        .position(|g| g.gate.id == "ParRectangle1")
        .unwrap();
    assert!(pos < cpos, "parents are emitted before children");
    assert_evaluates(&q.samples[0]).unwrap();
}

#[test]
fn boolean_complement_folds_into_the_expression_without_helpers() {
    let b = gml("gml_boolean_and3_complement_gate.xml");
    let and = find(&b, "And3");
    let Shape::Boolean {
        op: BoolOp::And,
        operands,
        negate,
    } = &and.gate.shape
    else {
        panic!("and")
    };
    assert_eq!(operands, &["Range1", "Ellipse1", "Polygon1"]);
    assert_eq!(negate, &[false, true, false]);
    assert!(
        gates(&b).iter().all(|g| !g.gate.id.contains(".not")),
        "no complement helper populations"
    );
    let order: Vec<&str> = gates(&b).iter().map(|g| g.gate.id.as_str()).collect();
    let at = |id: &str| order.iter().position(|x| *x == id).unwrap();
    assert!(at("Ellipse1") < at("And3"));
    assert_evaluates(&b.samples[0]).unwrap();
    let o = gml("gml_boolean_or2_gate.xml");
    assert!(
        gates(&o)
            .iter()
            .any(|g| matches!(g.gate.shape, Shape::Boolean { op: BoolOp::Or, .. }))
    );
    assert_evaluates(&o.samples[0]).unwrap();
}

#[test]
fn logicle_with_a_spectrum_matrix() {
    let m = gml("gml_matrix_transform_logicle_rect1_gate.xml");
    let c = m.samples[0].compensation.as_ref().expect("matrix");
    assert_eq!(c.detectors, ["FL1-H", "FL2-H", "FL3-H"]);
    assert_eq!(
        c.values,
        [1.0, 0.02, 0.06, 0.11, 1.0, 0.07, 0.09, 0.01, 1.0]
    );
    let g = find(&m, "ScaleRect1");
    // Dimensions named by fluorochrome (PE, PerCP) map to the matching detector columns.
    assert_eq!(g.gate.dims[0].param, "FL2-H");
    assert_eq!(g.gate.dims[1].param, "FL3-H");
    assert_eq!(
        g.gate.dims[0].transform,
        TransformSpec::Logicle {
            t: 10000.0,
            w: 0.5,
            m: 4.5,
            a: 0.0
        }
    );
    // The logicle scale is identical in Gating-ML and the engine, so bounds pass through unchanged.
    assert_eq!(
        g.gate.shape,
        Shape::Rect {
            x: [Some(0.31), Some(0.69)],
            y: [Some(0.27), Some(0.73)]
        }
    );
    assert_evaluates(&m.samples[0]).unwrap();
}

#[test]
fn log_and_unsupported_transformations() {
    let l = gml("gml_transform_logicle_range4_gate.xml");
    assert!(matches!(
        gates(&l)[0].gate.dims[0].transform,
        TransformSpec::Logicle { .. }
    ));
    let h = gml("gml_transform_hyperlog_range2_gate.xml");
    assert!(gates(&h).is_empty());
    assert!(
        h.warnings.iter().any(|w| w.contains("hyperlog")),
        "{:?}",
        h.warnings
    );
    let r = gml("gml_ratio_range1_gate.xml");
    assert!(gates(&r).is_empty());
    assert!(
        r.warnings.iter().any(|w| w.contains("new-dimension")),
        "{:?}",
        r.warnings
    );
}

const SYNTH: &str = r#"<gating:Gating-ML xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating" xmlns:transforms="http://www.isac-net.org/std/Gating-ML/v2.0/transformations" xmlns:data-type="http://www.isac-net.org/std/Gating-ML/v2.0/datatypes">
<transforms:transformation transforms:id="A"><transforms:fasinh transforms:T="10000" transforms:M="4" transforms:A="1"/></transforms:transformation>
<transforms:transformation transforms:id="L"><transforms:flin transforms:T="10000" transforms:A="500"/></transforms:transformation>
<transforms:transformation transforms:id="G"><transforms:flog transforms:T="10000" transforms:M="5"/></transforms:transformation>
<gating:RectangleGate gating:id="R"><gating:dimension gating:transformation-ref="A" gating:min="0.5" gating:max="0.75"><data-type:fcs-dimension data-type:name="X"/></gating:dimension><gating:dimension gating:transformation-ref="L" gating:min="0.1"><data-type:fcs-dimension data-type:name="Y"/></gating:dimension></gating:RectangleGate>
<gating:RectangleGate gating:id="Lg"><gating:dimension gating:transformation-ref="G" gating:min="0.2"><data-type:fcs-dimension data-type:name="Z"/></gating:dimension></gating:RectangleGate>
<gating:RectangleGate gating:id="Orphan" gating:parent_id="Nowhere"><gating:dimension gating:min="1"><data-type:fcs-dimension data-type:name="X"/></gating:dimension></gating:RectangleGate>
<gating:Mystery gating:id="M"/>
</gating:Gating-ML>"#;

#[test]
fn arcsinh_and_linear_are_rescaled_onto_the_engine_scale() {
    let i = import_gatingml(SYNTH).unwrap();
    let r = find(&i, "R");
    let TransformSpec::Asinh { cofactor } = r.gate.dims[0].transform else {
        panic!("asinh")
    };
    let ln10 = std::f64::consts::LN_10;
    assert!((cofactor - 10000.0 / (4.0 * ln10).sinh()).abs() < 1e-9);
    let Shape::Rect { x, y } = &r.gate.shape else {
        panic!()
    };
    // A raw value that Gating-ML's fasinh maps to 0.5 must land exactly on the engine's x bound.
    let raw = cofactor * (x[0].unwrap()).sinh();
    let fasinh = ((raw * (4.0 * ln10).sinh() / 10000.0).asinh() + ln10) / (5.0 * ln10);
    assert!((fasinh - 0.5).abs() < 1e-12, "{fasinh}");
    // flin(T=10000, A=500): scale = (x+500)/10500, so 0.1 means raw 550.
    assert!((y[0].unwrap() - 550.0).abs() < 1e-9);
    // flog(T=10000, M=5) is the engine's log transform with the same scale.
    let lg = find(&i, "Lg");
    assert_eq!(
        lg.gate.dims[0].transform,
        TransformSpec::Log {
            decades: 5.0,
            top: 10000.0
        }
    );
    assert_eq!(
        lg.gate.shape,
        Shape::Range {
            x: [Some(0.2), None]
        }
    );
    // Skipped gates are reported, not silently dropped.
    let w = i.warnings.join("\n");
    assert!(w.contains("Orphan"), "{w}");
    assert!(w.contains("<Mystery>"), "{w}");
}

#[test]
fn compliance_fixtures_all_import_and_evaluate() {
    for f in [
        "gml_all_gates.xml",
        "gml_boolean_and3_complement_gate.xml",
        "gml_boolean_or2_gate.xml",
        "gml_ellipse1_gate.xml",
        "gml_matrix_transform_logicle_rect1_gate.xml",
        "gml_parent_quadrant_rect_gate.xml",
        "gml_poly1_gate.xml",
        "gml_quadrant2_gate.xml",
        "gml_range_gate.xml",
        "gml_rect1_gate.xml",
        "gml_transform_logicle_range4_gate.xml",
        "8_color_ICS.xml",
    ] {
        let i = gml(f);
        assert_eq!(i.format, "gating-ml");
        assert!(!gates(&i).is_empty(), "{f}: {:?}", i.warnings);
        assert_evaluates(&i.samples[0]).unwrap_or_else(|e| panic!("{f}: {e}"));
        let back: WspImport = serde_json::from_str(&serde_json::to_string(&i).unwrap()).unwrap();
        assert_eq!(back, i, "{f}");
    }
}

#[test]
fn all_gates_document_has_every_gate_kind() {
    let i = gml("gml_all_gates.xml");
    let kinds: std::collections::HashSet<&str> = gates(&i)
        .iter()
        .map(|g| match g.gate.shape {
            Shape::Rect { .. } => "rect",
            Shape::Range { .. } => "range",
            Shape::Polygon { .. } => "polygon",
            Shape::Ellipse { .. } => "ellipse",
            Shape::Boolean { .. } => "boolean",
        })
        .collect();
    for k in ["rect", "range", "polygon", "ellipse", "boolean"] {
        assert!(kinds.contains(k), "{k} missing: {kinds:?} {:?}", i.warnings);
    }
}

#[test]
fn wrong_root_and_garbage_are_typed_errors() {
    assert!(matches!(
        import_gatingml("<Workspace/>"),
        Err(WspError::WrongRoot { .. })
    ));
    assert!(matches!(
        import_wsp("<gating:Gating-ML xmlns:gating=\"x\"/>"),
        Err(WspError::WrongRoot { .. })
    ));
    assert!(matches!(import_gatingml("not xml"), Err(WspError::Xml(_))));
    assert!(
        import_gatingml("<Gating-ML/>").unwrap().samples[0]
            .gates
            .is_empty()
    );
}

#[test]
fn random_and_mutated_gatingml_never_panics() {
    use rand::{Rng, SeedableRng};
    let mut r = rand_chacha::ChaCha8Rng::seed_from_u64(3);
    let src = fixture("gml/gml_all_gates.xml");
    let b = src.as_bytes();
    for cut in (0..b.len()).step_by(b.len() / 80 + 1) {
        let _ = import_gatingml(&String::from_utf8_lossy(&b[..cut]));
    }
    for _ in 0..120 {
        let mut m = b.to_vec();
        for _ in 0..6 {
            let i = r.random_range(0..m.len());
            m[i] = r.random();
        }
        let _ = import_gatingml(&String::from_utf8_lossy(&m));
    }
    for _ in 0..300 {
        let n = r.random_range(0..300);
        let bytes: Vec<u8> = (0..n).map(|_| r.random()).collect();
        let _ = import_gatingml(&String::from_utf8_lossy(&bytes));
    }
}

#[test]
fn multi_value_dividers_give_interval_quadrants_and_three_way_quadrants_are_skipped() {
    let q = gml("gml_quadrant2_gate.xml");
    // FSC has two splits (28.0654, 70.02725): location 30 is the middle band, 10 the lowest, 80 the top.
    assert_eq!(
        find(&q, "FSCD-FL1P").gate.shape,
        Shape::Rect {
            x: [Some(28.0654), Some(70.02725)],
            y: [Some(6.43567), None]
        }
    );
    assert_eq!(
        find(&q, "FSCN-SSCN").gate.shape,
        Shape::Rect {
            x: [None, Some(28.0654)],
            y: [None, Some(17.75)]
        }
    );
    // Quadrants spanning three dividers cannot be a 2-D gate: reported, and the rest still import.
    assert!(
        q.warnings
            .iter()
            .any(|w| w.contains("FSCD-SSCN-FL1N") && w.contains("3-dimensional")),
        "{:?}",
        q.warnings
    );
    assert!(gates(&q).iter().all(|g| g.gate.id != "FSCD-SSCN-FL1N"));
    assert_evaluates(&q.samples[0]).unwrap();
}

#[test]
fn explicit_transformations_become_sample_transforms() {
    let l = gml("gml_transform_logicle_range4_gate.xml");
    let t = &l.samples[0].transforms;
    assert!(
        matches!(t.get("FL1-H"), Some(TransformSpec::Logicle { .. })),
        "{t:?}"
    );
    // no transformation-ref: nothing is forced onto the sample
    assert!(gml("gml_rect1_gate.xml").samples[0].transforms.is_empty());
}

#[test]
fn compensation_is_described_once_and_matches_what_is_attached() {
    let i = gml("gml_all_gates.xml");
    let comp: Vec<&String> = i
        .warnings
        .iter()
        .filter(|w| w.contains("compensation-ref"))
        .collect();
    assert_eq!(comp.len(), 1, "{:?}", i.warnings);
    assert!(comp[0].contains("'MySpill' is assigned"), "{}", comp[0]);
    assert_eq!(i.samples[0].compensation.as_ref().unwrap().name, "MySpill");
}

#[test]
fn population_names_in_flowstate_custom_info_replace_the_xml_ids() {
    let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<gating:Gating-ML xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating" xmlns:data-type="http://www.isac-net.org/std/Gating-ML/v2.0/datatypes" xmlns:transforms="http://www.isac-net.org/std/Gating-ML/v2.0/transformations" xmlns:fs="urn:flowstate:gating-ml">
  <gating:RectangleGate gating:id="CD4_pos">
    <data-type:custom_info><fs:name ref="CD4_pos">CD4+ &amp; live</fs:name></data-type:custom_info>
    <gating:dimension gating:min="1" gating:compensation-ref="uncompensated"><data-type:fcs-dimension data-type:name="FL1-H"/></gating:dimension>
  </gating:RectangleGate>
  <gating:QuadrantGate gating:id="Q.quadrants" gating:parent_id="CD4_pos">
    <data-type:custom_info><fs:name ref="Q1">Q1: CD3+</fs:name><name ref="Q2">ignored: not FlowState's</name></data-type:custom_info>
    <gating:divider gating:id="dx" gating:compensation-ref="uncompensated"><data-type:fcs-dimension data-type:name="FL1-H"/><gating:value>5</gating:value></gating:divider>
    <gating:Quadrant gating:id="Q1"><gating:position gating:divider_ref="dx" gating:location="10"/></gating:Quadrant>
    <gating:Quadrant gating:id="Q2"><gating:position gating:divider_ref="dx" gating:location="0"/></gating:Quadrant>
  </gating:QuadrantGate>
  <gating:RectangleGate gating:id="plain">
    <data-type:custom_info>free text</data-type:custom_info>
    <gating:dimension gating:max="1" gating:compensation-ref="uncompensated"><data-type:fcs-dimension data-type:name="FL1-H"/></gating:dimension>
  </gating:RectangleGate>
</gating:Gating-ML>"#;
    let i = import_gatingml(xml).unwrap();
    assert!(i.warnings.is_empty(), "{:?}", i.warnings);
    let names: Vec<(&str, &str)> = gates(&i)
        .iter()
        .map(|g| (g.gate.id.as_str(), g.gate.name.as_str()))
        .collect();
    assert_eq!(
        names,
        [
            ("CD4_pos", "CD4+ & live"),
            ("Q1", "Q1: CD3+"),
            ("Q2", "Q2"),
            ("plain", "plain")
        ]
    );
    assert_eq!(find(&i, "Q1").gate.parent.as_deref(), Some("CD4_pos"));
    assert_evaluates(&i.samples[0]).unwrap();
}

#[test]
fn flowstate_timestep_puts_seconds_back_into_ticks_for_flin_time_gates() {
    let doc = |extra: &str| {
        format!(
            r#"<gating:Gating-ML xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating" xmlns:data-type="http://www.isac-net.org/std/Gating-ML/v2.0/datatypes" xmlns:transforms="http://www.isac-net.org/std/Gating-ML/v2.0/transformations" xmlns:fs="urn:flowstate:gating-ml">
  {extra}
  <transforms:transformation transforms:id="t"><transforms:flin transforms:T="131072" transforms:A="0"/></transforms:transformation>
  <gating:RectangleGate gating:id="TimeGate">
    <gating:dimension gating:min="0.25" gating:compensation-ref="uncompensated" gating:transformation-ref="t"><data-type:fcs-dimension data-type:name="Time"/></gating:dimension>
    <gating:dimension gating:min="0.25" gating:compensation-ref="uncompensated" gating:transformation-ref="t"><data-type:fcs-dimension data-type:name="FSC-A"/></gating:dimension>
  </gating:RectangleGate>
</gating:Gating-ML>"#
        )
    };
    let bounds = |xml: &str| match &gates(&import_gatingml(xml).unwrap())[0].gate.shape {
        Shape::Rect { x, y } => (x[0], y[0]),
        s => panic!("{s:?}"),
    };
    // a file of another writer: seconds are taken as they are (unchanged behaviour)
    assert_eq!(bounds(&doc("")), (Some(32768.0), Some(32768.0)));
    // FlowState's export: Time is in seconds of $TIMESTEP 0.5, other parameters are untouched
    let ts =
        r#"<data-type:custom_info><fs:timestep param="Time" value="0.5"/></data-type:custom_info>"#;
    assert_eq!(bounds(&doc(ts)), (Some(65536.0), Some(32768.0)));
    // the app converts Time in seconds only for other writers' files
    assert!(import_gatingml(&doc(ts)).unwrap().time_in_ticks);
    assert!(!import_gatingml(&doc("")).unwrap().time_in_ticks);
    assert!(!gml("8_color_ICS.xml").time_in_ticks);
}

#[test]
fn a_long_chain_listed_child_first_is_ordered_parent_first() {
    // Every gate is the child of the next one in the file. Sweeping the list once per gate made
    // this quadratic (20,000 gates took half a minute); the order must still be parent first.
    let n = 6000;
    let mut xml = String::from(
        r#"<gating:Gating-ML xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating" xmlns:data-type="http://www.isac-net.org/std/Gating-ML/v2.0/datatypes">"#,
    );
    let gate = |id: String, parent: Option<String>| {
        let parent = parent.map_or(String::new(), |p| format!(r#" gating:parent_id="{p}""#));
        format!(
            r#"<gating:RectangleGate gating:id="{id}"{parent}><gating:dimension gating:min="1"><data-type:fcs-dimension data-type:name="X"/></gating:dimension></gating:RectangleGate>"#
        )
    };
    for i in 0..n {
        xml += &gate(format!("g{i}"), (i + 1 < n).then(|| format!("g{}", i + 1)));
    }
    // two gates that are each other's parent, and one below them: none can be made
    xml += &gate("c1".into(), Some("c2".into()));
    xml += &gate("c2".into(), Some("c1".into()));
    xml += &gate("c3".into(), Some("c1".into()));
    xml += "</gating:Gating-ML>";
    let started = std::time::Instant::now();
    let i = import_gatingml(&xml).unwrap();
    assert!(started.elapsed().as_secs() < 20, "{:?}", started.elapsed());
    let ids: Vec<&str> = gates(&i).iter().map(|g| g.gate.id.as_str()).collect();
    assert_eq!(ids.len(), n);
    assert_eq!(ids[0], format!("g{}", n - 1));
    assert_eq!(ids[n - 1], "g0");
    assert_eq!(
        i.warnings.iter().filter(|w| w.contains("cycle")).count(),
        3,
        "{:?}",
        &i.warnings[..i.warnings.len().min(5)]
    );
}
