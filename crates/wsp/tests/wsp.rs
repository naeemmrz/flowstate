mod common;

use common::{assert_evaluates, fixture};
use flowstate_gating::{BoolOp, Shape};
use flowstate_transform::TransformSpec;
use flowstate_wsp::{ImportedSample, WspError, WspImport, import_wsp};

const NS: &str = r#"xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating" xmlns:transforms="http://www.isac-net.org/std/Gating-ML/v2.0/transformations" xmlns:data-type="http://www.isac-net.org/std/Gating-ML/v2.0/datatypes""#;

fn ws(sample_inner: &str, node_inner: &str, keywords: &str) -> String {
    format!(
        r#"<?xml version="1.0"?><Workspace version="20.0" flowJoVersion="10.8.1" {NS}>
<Groups><GroupNode name="All Samples"><Group name="All Samples"><SampleRefs><SampleRef sampleID="1"/></SampleRefs></Group></GroupNode></Groups>
<SampleList><Sample><DataSet uri="file:/a.fcs" sampleID="1"/>{sample_inner}<Keywords>{keywords}</Keywords>
<SampleNode name="a.fcs" sampleID="1" count="1000"><Subpopulations>{node_inner}</Subpopulations></SampleNode></Sample></SampleList></Workspace>"#
    )
}

fn dim(name: &str, min: Option<f64>, max: Option<f64>) -> String {
    let mn = min
        .map(|v| format!(r#" gating:min="{v}""#))
        .unwrap_or_default();
    let mx = max
        .map(|v| format!(r#" gating:max="{v}""#))
        .unwrap_or_default();
    format!(
        r#"<gating:dimension{mn}{mx}><data-type:fcs-dimension data-type:name="{name}"/></gating:dimension>"#
    )
}

fn pop(
    name: &str,
    gid: &str,
    parent: Option<&str>,
    gate_xml: &str,
    count: u32,
    children: &str,
) -> String {
    let par = parent
        .map(|p| format!(r#" gating:parent_id="{p}""#))
        .unwrap_or_default();
    format!(
        r#"<Population name="{name}" owningGroup="All Samples" count="{count}"><Graph/><Gate gating:id="{gid}"{par}>{gate_xml}</Gate><Subpopulations>{children}</Subpopulations></Population>"#
    )
}

fn import(xml: &str) -> WspImport {
    import_wsp(xml).unwrap_or_else(|e| panic!("{e}"))
}

fn one(xml: &str) -> ImportedSample {
    import(xml).samples.into_iter().next().expect("a sample")
}

fn logicle() -> (String, TransformSpec) {
    (
        r#"<Transformations><transforms:logicle transforms:length="256" transforms:T="262144" transforms:A="0" transforms:W="1" transforms:M="4.4"><data-type:parameter data-type:name="FL1-A"/></transforms:logicle><transforms:linear transforms:minRange="0" transforms:maxRange="262144" gain="1"><data-type:parameter data-type:name="FSC-A"/></transforms:linear></Transformations>"#.to_string(),
        TransformSpec::Logicle { t: 262144.0, w: 1.0, m: 4.4, a: 0.0 },
    )
}

#[test]
fn rectangle_with_open_end_and_one_dimensional_range() {
    let rect = format!(
        r#"<gating:RectangleGate eventsInside="1">{}{}</gating:RectangleGate>"#,
        dim("FSC-A", Some(100.0), None),
        dim("SSC-A", None, Some(900.0))
    );
    let range = format!(
        r#"<gating:RectangleGate>{}</gating:RectangleGate>"#,
        dim("FSC-A", Some(5.0), Some(6.0))
    );
    let xml = ws(
        "",
        &pop(
            "R",
            "g1",
            None,
            &rect,
            10,
            &pop("Rg", "g2", Some("g1"), &range, 5, ""),
        ),
        "",
    );
    let s = one(&xml);
    assert_eq!(s.gates.len(), 2);
    assert_eq!(
        s.gates[0].gate.shape,
        Shape::Rect {
            x: [Some(100.0), None],
            y: [None, Some(900.0)]
        }
    );
    assert_eq!(
        s.gates[1].gate.shape,
        Shape::Range {
            x: [Some(5.0), Some(6.0)]
        }
    );
    assert_eq!(s.gates[1].gate.parent.as_deref(), Some("g1"));
    assert_eq!(s.counts["g1"], 10);
    assert_eq!(s.expected_total, Some(1000));
    assert_eq!(s.gates[0].owning_group.as_deref(), Some("All Samples"));
    assert_evaluates(&s).unwrap();
}

#[test]
fn polygon_vertices_go_through_the_sample_transform() {
    let (xf, spec) = logicle();
    let poly = format!(
        r#"<gating:PolygonGate eventsInside="1">{}{}<gating:vertex><gating:coordinate data-type:value="100"/><gating:coordinate data-type:value="1000"/></gating:vertex><gating:vertex><gating:coordinate data-type:value="50000"/><gating:coordinate data-type:value="2000"/></gating:vertex><gating:vertex><gating:coordinate data-type:value="-500"/><gating:coordinate data-type:value="90000"/></gating:vertex></gating:PolygonGate>"#,
        dim("FSC-A", None, None),
        dim("FL1-A", None, None)
    );
    let s = one(&ws(&xf, &pop("P", "p", None, &poly, 3, ""), ""));
    let Shape::Polygon { points } = &s.gates[0].gate.shape else {
        panic!("polygon")
    };
    assert_eq!(points[0], [100.0, spec.apply(1000.0)]);
    assert_eq!(points[2], [-500.0, spec.apply(90000.0)]);
    assert_eq!(s.gates[0].gate.dims[1].transform, spec);
    assert_eq!(s.transforms["FL1-A"], spec);
    assert_evaluates(&s).unwrap();
}

#[test]
fn ellipse_foci_and_edges_become_centre_axes_and_angle() {
    // Foci (96,128) and (160,128), semi-major 48: centre (128,128), semi-minor sqrt(48^2-32^2).
    let (xf, _) = logicle();
    let el = format!(
        r#"<gating:EllipsoidGate eventsInside="1">{}{}<gating:foci><gating:vertex><gating:coordinate data-type:value="96"/><gating:coordinate data-type:value="128"/></gating:vertex><gating:vertex><gating:coordinate data-type:value="160"/><gating:coordinate data-type:value="128"/></gating:vertex></gating:foci><gating:edge><gating:vertex><gating:coordinate data-type:value="176"/><gating:coordinate data-type:value="128"/></gating:vertex><gating:vertex><gating:coordinate data-type:value="80"/><gating:coordinate data-type:value="128"/></gating:vertex><gating:vertex><gating:coordinate data-type:value="128"/><gating:coordinate data-type:value="92"/></gating:vertex><gating:vertex><gating:coordinate data-type:value="128"/><gating:coordinate data-type:value="164"/></gating:vertex></gating:edge></gating:EllipsoidGate>"#,
        dim("FSC-A", None, None),
        dim("FL1-A", None, None)
    );
    let s = one(&ws(&xf, &pop("E", "e", None, &el, 7, ""), ""));
    let Shape::Ellipse {
        cx,
        cy,
        a,
        b,
        angle,
    } = s.gates[0].gate.shape
    else {
        panic!("ellipse")
    };
    // FSC-A is linear 0..262144 (display fraction scaled to raw), FL1-A is logicle (fraction kept).
    assert!((cx - 0.5 * 262144.0).abs() < 1e-6);
    assert!((cy - 0.5).abs() < 1e-12);
    assert!((a - 48.0 / 256.0 * 262144.0).abs() < 1e-6, "a={a}");
    let b_frac = (48f64 * 48.0 - 32.0 * 32.0).sqrt() / 256.0;
    assert!((b - b_frac).abs() < 1e-9, "b={b}");
    // Axes differ wildly in scale, so the principal axis of the mapped ellipse stays on x.
    assert!(angle.abs() < 1e-9);
    assert_evaluates(&s).unwrap();
}

#[test]
fn rotated_ellipse_on_linear_axes_keeps_its_angle() {
    let lin = r#"<Transformations><transforms:linear transforms:minRange="0" transforms:maxRange="256" gain="1"><data-type:parameter data-type:name="X"/></transforms:linear><transforms:linear transforms:minRange="0" transforms:maxRange="256" gain="1"><data-type:parameter data-type:name="Y"/></transforms:linear></Transformations>"#;
    // Foci on the 45 degree line through (128,128): centre (128,128), c = 20, a = 40.
    let d = 20.0 / 2f64.sqrt();
    let (f0, f1) = ((128.0 - d, 128.0 - d), (128.0 + d, 128.0 + d));
    let (e0, e1) = (
        (128.0 + 40.0 / 2f64.sqrt(), 128.0 + 40.0 / 2f64.sqrt()),
        (128.0 - 40.0 / 2f64.sqrt(), 128.0 - 40.0 / 2f64.sqrt()),
    );
    let b = (40f64 * 40.0 - 20.0 * 20.0).sqrt();
    let (e2, e3) = (
        (128.0 - b / 2f64.sqrt(), 128.0 + b / 2f64.sqrt()),
        (128.0 + b / 2f64.sqrt(), 128.0 - b / 2f64.sqrt()),
    );
    let v = |p: (f64, f64)| {
        format!(
            r#"<gating:vertex><gating:coordinate data-type:value="{}"/><gating:coordinate data-type:value="{}"/></gating:vertex>"#,
            p.0, p.1
        )
    };
    let el = format!(
        r#"<gating:EllipsoidGate>{}{}<gating:foci>{}{}</gating:foci><gating:edge>{}{}{}{}</gating:edge></gating:EllipsoidGate>"#,
        dim("X", None, None),
        dim("Y", None, None),
        v(f0),
        v(f1),
        v(e0),
        v(e1),
        v(e2),
        v(e3)
    );
    let s = one(&ws(lin, &pop("E", "e", None, &el, 1, ""), ""));
    let Shape::Ellipse {
        cx,
        cy,
        a,
        b: bb,
        angle,
    } = s.gates[0].gate.shape
    else {
        panic!("ellipse")
    };
    // Display fraction 0.5 maps to raw 128 on a 0..256 linear axis, and fractions scale by 256.
    assert!((cx - 128.0).abs() < 1e-9 && (cy - 128.0).abs() < 1e-9);
    assert!(
        (a - 40.0).abs() < 1e-9 && (bb - b).abs() < 1e-9,
        "a={a} b={bb}"
    );
    assert!(
        (angle - std::f64::consts::FRAC_PI_4).abs() < 1e-9,
        "angle={angle}"
    );
}

#[test]
fn boolean_nodes_resolve_paths_and_not_with_many_dependents_folds_to_and_of_complements() {
    let r = |name: &str, lo: f64| {
        format!(
            r#"<gating:RectangleGate>{}</gating:RectangleGate>"#,
            dim(name, Some(lo), None)
        )
    };
    let kids = pop("A", "ga", Some("g0"), &r("FSC-A", 1.0), 4, "")
        + &pop("B", "gb", Some("g0"), &r("SSC-A", 2.0), 5, "")
        + r#"<AndNode name="A and B" owningGroup="All Samples" count="2"><Graph/><Dependents><Dependent name="Cells/A"/><Dependent name="Cells/B"/></Dependents></AndNode>"#
        + r#"<NotNode name="not A or B" owningGroup="All Samples" count="7"><Graph/><Dependents><Dependent name="Cells/A"/><Dependent name="Cells/B"/></Dependents></NotNode>"#
        + r#"<OrNode name="ghost" owningGroup="" count="0"><Graph/><Dependents><Dependent name="Cells/Nope"/></Dependents></OrNode>"#;
    let s_all = import(&ws(
        "",
        &pop("Cells", "g0", None, &r("FSC-A", 0.0), 9, &kids),
        "",
    ));
    let s = &s_all.samples[0];
    let by = |n: &str| {
        s.gates
            .iter()
            .find(|g| g.gate.name == n)
            .unwrap_or_else(|| panic!("{n}"))
    };
    let and = by("A and B");
    assert_eq!(
        and.gate.shape,
        Shape::Boolean {
            op: BoolOp::And,
            operands: vec!["ga".into(), "gb".into()],
            negate: vec![],
        }
    );
    assert_eq!(and.gate.parent.as_deref(), Some("g0"));
    let not = by("not A or B");
    assert_eq!(
        not.gate.shape,
        Shape::Boolean {
            op: BoolOp::And,
            operands: vec!["ga".into(), "gb".into()],
            negate: vec![true, true],
        }
    );
    assert!(s.gates.iter().all(|g| !g.gate.id.ends_with(".or")));
    assert!(s.gates.iter().all(|g| g.gate.name != "ghost"));
    assert!(
        s_all.warnings.iter().any(|w| w.contains("Cells/Nope")),
        "{:?}",
        s_all.warnings
    );
    assert_eq!(s.counts[&and.gate.id], 2);
    assert_evaluates(s).unwrap();
}

#[test]
fn events_outside_becomes_not_of_an_inside_gate() {
    let g = format!(
        r#"<gating:RectangleGate eventsInside="0">{}</gating:RectangleGate>"#,
        dim("FSC-A", Some(1.0), Some(2.0))
    );
    let kid = format!(
        r#"<gating:RectangleGate>{}</gating:RectangleGate>"#,
        dim("SSC-A", Some(1.0), None)
    );
    let s = one(&ws(
        "",
        &pop(
            "Out",
            "go",
            None,
            &g,
            6,
            &pop("Kid", "gk", Some("go"), &kid, 2, ""),
        ),
        "",
    ));
    assert_eq!(s.gates.len(), 3);
    let out = s.gates.iter().find(|x| x.gate.id == "go").unwrap();
    assert_eq!(
        out.gate.shape,
        Shape::Boolean {
            op: BoolOp::Not,
            operands: vec!["go.in".into()],
            negate: vec![],
        }
    );
    assert_eq!(out.expected_count, Some(6));
    let kid = s.gates.iter().find(|x| x.gate.id == "gk").unwrap();
    assert_eq!(kid.gate.parent.as_deref(), Some("go"));
    assert_evaluates(&s).unwrap();
}

#[test]
fn comp_prefix_and_transform_lookup() {
    let comp = r#"<transforms:spilloverMatrix spectral="0" prefix="Comp-" name="Acq" suffix="" transforms:id="m"><data-type:parameters><data-type:parameter data-type:name="FL1-A"/><data-type:parameter data-type:name="FL2-A"/></data-type:parameters>
<transforms:spillover data-type:parameter="FL1-A"><transforms:coefficient data-type:parameter="FL1-A" transforms:value="1"/><transforms:coefficient data-type:parameter="FL2-A" transforms:value="0.1"/></transforms:spillover>
<transforms:spillover data-type:parameter="FL2-A"><transforms:coefficient data-type:parameter="FL1-A" transforms:value="0.02"/><transforms:coefficient data-type:parameter="FL2-A" transforms:value="1"/></transforms:spillover></transforms:spilloverMatrix>"#;
    let (xf, spec) = logicle();
    let g = format!(
        r#"<gating:RectangleGate>{}{}</gating:RectangleGate>"#,
        dim("Comp-FL1-A", Some(1000.0), None),
        dim("FL2-A", None, None)
    );
    let xml = ws(&format!("{xf}{comp}"), &pop("G", "g", None, &g, 1, ""), "");
    let all = import(&xml);
    let s = &all.samples[0];
    let c = s.compensation.as_ref().expect("matrix");
    assert_eq!(c.detectors, ["FL1-A", "FL2-A"]);
    assert_eq!(c.values, [1.0, 0.1, 0.02, 1.0]);
    assert_eq!(s.gates[0].gate.dims[0].param, "FL1-A");
    assert_eq!(s.gates[0].gate.dims[0].transform, spec);
    let Shape::Rect { x, .. } = &s.gates[0].gate.shape else {
        panic!()
    };
    assert_eq!(x[0], Some(spec.apply(1000.0)));
    assert!(
        all.warnings
            .iter()
            .any(|w| w.contains("uncompensated channel 'FL2-A'")),
        "{:?}",
        all.warnings
    );
}

#[test]
fn transform_mapping_log_biex_asinh() {
    let xf = r#"<Transformations>
<transforms:log transforms:offset="1" transforms:decades="4"><data-type:parameter data-type:name="L"/></transforms:log>
<transforms:biex transforms:length="256" transforms:maxRange="262144" transforms:neg="0" transforms:width="-10" transforms:pos="4.41854"><data-type:parameter data-type:name="B"/></transforms:biex>
<transforms:fasinh transforms:length="256" transforms:T="262144" transforms:A="0" transforms:M="1" transforms:W="-10"><data-type:parameter data-type:name="S"/></transforms:fasinh>
<transforms:hyperwarp transforms:x="1"><data-type:parameter data-type:name="H"/></transforms:hyperwarp></Transformations>"#;
    let g = format!(
        r#"<gating:RectangleGate>{}{}{}{}</gating:RectangleGate>"#,
        dim("L", None, None),
        dim("B", None, None),
        dim("S", None, None),
        dim("H", None, None)
    );
    let all = import(&ws(xf, &pop("G", "g", None, &g, 1, ""), ""));
    let s = &all.samples[0];
    assert_eq!(
        s.transforms["L"],
        TransformSpec::Log {
            decades: 4.0,
            top: 10_000.0
        }
    );
    assert_eq!(
        s.transforms["B"],
        TransformSpec::Biex {
            max_range: 262144.0,
            positive: 4.41854,
            negative: 0.0,
            width: -10.0,
            length: 256
        }
    );
    let TransformSpec::Asinh { cofactor } = s.transforms["S"] else {
        panic!()
    };
    assert!((cofactor - 262144.0 / (std::f64::consts::LN_10).sinh()).abs() < 1e-6);
    assert!(!s.transforms.contains_key("H"));
    assert!(all.warnings.iter().any(|w| w.contains("hyperwarp")));
    // Four dims on a rectangle is not a valid gate: skipped, not a panic.
    assert!(s.gates.is_empty());
    assert!(
        all.warnings
            .iter()
            .any(|w| w.contains("one or two dimensions"))
    );
}

#[test]
fn unsupported_gate_skips_its_subtree_and_unknown_elements_are_reported() {
    let weird = r#"<gating:CurlyQuadGate/>"#;
    let kid = format!(
        r#"<gating:RectangleGate>{}</gating:RectangleGate>"#,
        dim("FSC-A", Some(1.0), None)
    );
    let good = format!(
        r#"<gating:RectangleGate>{}</gating:RectangleGate>"#,
        dim("SSC-A", Some(1.0), None)
    );
    let xml = ws(
        "",
        &(pop(
            "Curly",
            "c",
            None,
            weird,
            1,
            &pop("Child", "k", Some("c"), &kid, 1, ""),
        ) + &pop("Fine", "f", None, &good, 1, "")),
        "",
    )
    .replace("</Workspace>", "<Gizmo/><TableEditor/></Workspace>");
    let all = import(&xml);
    let s = &all.samples[0];
    assert_eq!(s.gates.len(), 1);
    assert_eq!(s.gates[0].gate.id, "f");
    let w = all.warnings.join("\n");
    assert!(w.contains("CurlyQuadGate"), "{w}");
    assert!(w.contains("<Gizmo>"), "{w}");
    assert!(w.contains("table definitions"), "{w}");
}

#[test]
fn time_gates_use_timestep_and_groups_and_keywords_are_carried() {
    let g = format!(
        r#"<gating:RectangleGate>{}</gating:RectangleGate>"#,
        dim("Time", Some(1.0), Some(100.0))
    );
    let kw = r#"<Keyword name="$TIMESTEP" value="0.01"/><Keyword name="$FIL" value="a.fcs"/>"#;
    let all = import(&ws("", &pop("T", "t", None, &g, 1, ""), kw));
    let s = &all.samples[0];
    assert_eq!(s.keywords["$FIL"], "a.fcs");
    let Shape::Range { x } = &s.gates[0].gate.shape else {
        panic!()
    };
    assert_eq!(x[0], Some(100.0));
    assert_eq!(x[1], Some(10000.0));
    assert_eq!(s.groups, ["All Samples"]);
    assert_eq!(all.groups[0].samples, ["a.fcs"]);
    assert_eq!(s.uri.as_deref(), Some("file:/a.fcs"));
}

#[test]
fn errors_are_typed_never_panics() {
    assert!(matches!(import_wsp(""), Err(WspError::Xml(_))));
    assert!(matches!(import_wsp("<Workspace"), Err(WspError::Xml(_))));
    assert!(matches!(
        import_wsp("<a/>"),
        Err(WspError::WrongRoot { .. })
    ));
    // A workspace with no samples is valid and empty.
    let e = import_wsp("<Workspace/>").unwrap();
    assert!(e.samples.is_empty());
    // DTDs are refused rather than expanded.
    assert!(import_wsp("<!DOCTYPE a [<!ENTITY x \"y\">]><Workspace/>").is_err());
}

#[test]
fn fixtures_import_and_every_gate_evaluates() {
    for f in [
        "8_color_ICS.wsp",
        "8_color_ICS_simple.wsp",
        "8_color_ICS_boolean_gate_testing.wsp",
        "8_color_ICS_with_ellipse.wsp",
        "reused_quad_gate_with_child.wsp",
        "simple_diamond_example_quad_gate.wsp",
        "test_data_diamond_asinh_rect.wsp",
        "test_data_diamond_biex_rect.wsp",
        "simple_poly_and_rect.wsp",
        "single_ellipse_51_events.wsp",
    ] {
        let xml = fixture(f);
        let imp = import(&xml);
        assert_eq!(imp.format, "flowjo-wsp");
        assert!(!imp.samples.is_empty(), "{f}");

        // Independent population count straight from the XML.
        let doc = roxmltree::Document::parse(&xml).unwrap();
        let sample_nodes: Vec<_> = doc
            .descendants()
            .filter(|n| n.has_tag_name("SampleNode"))
            .collect();
        assert_eq!(sample_nodes.len(), imp.samples.len(), "{f}");
        for (node, s) in sample_nodes.iter().zip(&imp.samples) {
            let pops = node
                .descendants()
                .filter(|n| {
                    matches!(
                        n.tag_name().name(),
                        "Population" | "AndNode" | "OrNode" | "NotNode"
                    )
                })
                .count();
            let emitted = s
                .gates
                .iter()
                .filter(|g| !g.gate.id.ends_with(".in") && !g.gate.id.ends_with(".or"))
                .count();
            assert_eq!(
                emitted, pops,
                "{f}: {} gates vs {} populations ({:?})",
                emitted, pops, imp.warnings
            );
            // FlowJo writes count="-1" for "not computed"; those populations carry no expected count.
            let counted = node
                .descendants()
                .filter(|n| {
                    matches!(
                        n.tag_name().name(),
                        "Population" | "AndNode" | "OrNode" | "NotNode"
                    )
                })
                .filter(|n| {
                    n.attribute("count")
                        .and_then(|c| c.trim().parse::<i64>().ok())
                        .is_some_and(|c| c >= 0)
                })
                .count();
            assert_eq!(s.counts.len(), counted, "{f}");
            assert_evaluates(s).unwrap_or_else(|e| panic!("{f}: {e}"));
        }

        // JSON round trip of the engine model.
        let json = serde_json::to_string(&imp).unwrap();
        let back: WspImport = serde_json::from_str(&json).unwrap();
        assert_eq!(back, imp, "{f}");
    }
}

#[test]
fn eight_colour_workspace_structure() {
    let imp = import(&fixture("8_color_ICS.wsp"));
    assert_eq!(imp.flowjo_version.as_deref(), Some("10.6.2"));
    assert_eq!(imp.samples.len(), 3);
    assert!(
        imp.groups
            .iter()
            .any(|g| g.name == "DEN" && g.samples.len() == 3)
    );
    let s = &imp.samples[0];
    assert_eq!(s.expected_total, Some(283_969));
    let c = s.compensation.as_ref().expect("acquisition matrix");
    assert_eq!(c.detectors.len(), 8);
    assert_eq!(c.values.len(), 64);
    assert!((c.values[0] - 1.0).abs() < 1e-12);
    assert_eq!(s.gates.len(), 14);
    // Tree order: the first gate is a root, and every parent precedes its child.
    assert!(s.gates[0].gate.parent.is_none());
    let mut seen = std::collections::HashSet::new();
    for g in &s.gates {
        if let Some(p) = &g.gate.parent {
            assert!(seen.contains(p));
        }
        seen.insert(g.gate.id.clone());
    }
    // The compensated, logicle-transformed gate dimensions are mapped onto detector names.
    let cd3 = s
        .gates
        .iter()
        .find(|g| g.path.ends_with("CD3+"))
        .expect("CD3+");
    assert!(
        cd3.gate.dims.iter().any(|d| d.param == "CD3 APC-H7 FLR-A"),
        "{:?}",
        cd3.gate.dims
    );
    assert!(matches!(
        cd3.gate
            .dims
            .iter()
            .find(|d| d.param.starts_with("CD3"))
            .unwrap()
            .transform,
        TransformSpec::Logicle { .. }
    ));
    assert_eq!(cd3.expected_count, Some(132_388));
}

#[test]
fn quadrant_fixture_gives_four_open_ended_rectangles() {
    let imp = import(&fixture("simple_diamond_example_quad_gate.wsp"));
    let s = &imp.samples[0];
    assert_eq!(s.gates.len(), 4);
    let (cx, cy) = (49536.60093896714, 49866.83420593368);
    let q = |name: &str| {
        s.gates
            .iter()
            .find(|g| g.gate.name.starts_with(name))
            .unwrap()
            .gate
            .shape
            .clone()
    };
    assert_eq!(
        q("Q1"),
        Shape::Rect {
            x: [None, Some(cx)],
            y: [Some(cy), None]
        }
    );
    assert_eq!(
        q("Q2"),
        Shape::Rect {
            x: [Some(cx), None],
            y: [Some(cy), None]
        }
    );
    assert_eq!(
        q("Q3"),
        Shape::Rect {
            x: [Some(cx), None],
            y: [None, Some(cy)]
        }
    );
    assert_eq!(
        q("Q4"),
        Shape::Rect {
            x: [None, Some(cx)],
            y: [None, Some(cy)]
        }
    );
    assert_eq!(s.counts.values().sum::<u64>(), s.expected_total.unwrap());
}

#[test]
fn biex_fixture_gate_matches_the_transform() {
    let xml = fixture("test_data_diamond_biex_rect.wsp");
    let imp = import(&xml);
    let s = &imp.samples[0];
    let spec = s.transforms["channel_A"].clone();
    assert!(matches!(spec, TransformSpec::Biex { length: 256, .. }));
    let doc = roxmltree::Document::parse(&xml).unwrap();
    let dim0 = doc
        .descendants()
        .find(|n| n.tag_name().name() == "dimension")
        .unwrap();
    let min_raw: f64 = dim0
        .attributes()
        .find(|a| a.name() == "min")
        .unwrap()
        .value()
        .parse()
        .unwrap();
    let Shape::Rect { x, .. } = &s.gates[0].gate.shape else {
        panic!()
    };
    assert_eq!(x[0], Some(spec.apply(min_raw)));
}

#[test]
fn ellipse_fixture_is_a_valid_ellipse_with_a_plausible_size() {
    let imp = import(&fixture("single_ellipse_51_events.wsp"));
    let g = &imp.samples[0].gates[0].gate;
    let Shape::Ellipse { cx, cy, a, b, .. } = g.shape else {
        panic!("ellipse")
    };
    assert!(a >= b && b > 0.0);
    // Linear 0..262144 axes: the centre lies inside the data range and the ellipse fits within it.
    assert!(cx > 0.0 && cx < 262144.0 && cy > 0.0 && cy < 262144.0);
    assert!(a < 262144.0);
}

#[test]
fn random_and_truncated_input_never_panics() {
    use rand::{Rng, SeedableRng};
    let mut r = rand_chacha::ChaCha8Rng::seed_from_u64(1);
    for _ in 0..400 {
        let n = r.random_range(0..400);
        let bytes: Vec<u8> = (0..n).map(|_| r.random()).collect();
        let _ = import_wsp(&String::from_utf8_lossy(&bytes));
    }
    // Truncations and byte flips of a real document.
    let xml = fixture("reused_quad_gate_with_child.wsp");
    let b = xml.as_bytes();
    for cut in (0..b.len()).step_by(b.len() / 60 + 1) {
        let _ = import_wsp(&String::from_utf8_lossy(&b[..cut]));
    }
    for _ in 0..60 {
        let mut m = b.to_vec();
        for _ in 0..5 {
            let i = r.random_range(0..m.len());
            m[i] = r.random();
        }
        let _ = import_wsp(&String::from_utf8_lossy(&m));
    }
    // Deep nesting is bounded by the parser, not the stack.
    let deep = format!(
        "<Workspace>{}{}</Workspace>",
        "<a>".repeat(5000),
        "</a>".repeat(5000)
    );
    assert!(matches!(import_wsp(&deep), Err(WspError::Invalid(_))));
    assert!(matches!(
        flowstate_wsp::import_gatingml(&deep),
        Err(WspError::Invalid(_))
    ));
}

/// Run with `cargo test -p flowstate-wsp -- --ignored` once FCS files matching the workspaces are
/// available in `$FLOWSTATE_WSP_FCS_DIR`. The engine integration test compares evaluated counts to
/// `ImportedSample::counts`; this hook documents the expected numbers and checks the plumbing.
#[test]
#[ignore = "needs the matching FCS files and the engine; see docs/engineering/wsp-format.md"]
fn count_verification_hook() {
    let Ok(dir) = std::env::var("FLOWSTATE_WSP_FCS_DIR") else {
        eprintln!("FLOWSTATE_WSP_FCS_DIR is not set; nothing to verify");
        return;
    };
    for f in [
        "8_color_ICS.wsp",
        "simple_poly_and_rect.wsp",
        "single_ellipse_51_events.wsp",
    ] {
        let imp = import(&fixture(f));
        for s in &imp.samples {
            let uri = s.uri.clone().unwrap_or_default();
            let file = uri.rsplit('/').next().unwrap_or("");
            let path = std::path::Path::new(&dir).join(file);
            eprintln!(
                "{f}: {} -> {} (exists: {}) expects {} populations",
                s.name,
                path.display(),
                path.exists(),
                s.counts.len()
            );
        }
    }
}

#[test]
fn a_flowjo_count_of_zero_is_a_count_and_minus_one_is_unknown() {
    let g = format!(
        r#"<gating:RectangleGate>{}</gating:RectangleGate>"#,
        dim("FSC-A", Some(1.0), None)
    );
    let s = one(&ws("", &pop("Empty", "ge", None, &g, 0, ""), ""));
    let e = s.gates.iter().find(|x| x.gate.id == "ge").unwrap();
    assert_eq!(e.expected_count, Some(0));
    assert_eq!(s.counts.get("ge"), Some(&0));
    let xml =
        ws("", &pop("Unk", "gu", None, &g, 0, ""), "").replace(r#"count="0""#, r#"count="-1""#);
    let u = one(&xml);
    assert_eq!(u.gates[0].expected_count, None);
    assert!(u.counts.is_empty());
}

#[test]
fn malformed_workspaces_get_human_messages() {
    use flowstate_wsp::{decode_xml, import_wsp};
    let m = import_wsp("<Workspace><SampleList>")
        .unwrap_err()
        .to_string();
    assert!(m.contains("truncated") || m.contains("broken XML"), "{m}");
    let m = import_wsp("not xml at all").unwrap_err().to_string();
    assert!(m.contains("re-save it from FlowJo"), "{m}");
    let w = import_wsp("<Workspace><SampleList/></Workspace>")
        .unwrap()
        .warnings;
    assert!(w.iter().any(|m| m.contains("contains no samples")), "{w:?}");
    let m = import_wsp("<Other/>").unwrap_err().to_string();
    assert!(m.contains("not a FlowJo workspace file"), "{m}");
    // UTF-16 with a BOM, and without one
    let text = "<?xml version=\"1.0\" encoding=\"UTF-16\"?><Workspace/>";
    let mut le = vec![0xFF, 0xFE];
    le.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
    assert_eq!(decode_xml(&le).unwrap(), text);
    let be: Vec<u8> = text.encode_utf16().flat_map(u16::to_be_bytes).collect();
    assert_eq!(decode_xml(&be).unwrap(), text);
    assert!(
        decode_xml(&[0x89, 0x50, 0xff, 0x00, 0x13])
            .unwrap_err()
            .to_string()
            .contains("not text")
    );
}
