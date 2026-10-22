use std::collections::HashMap;
use std::sync::Arc;

use flowstate_frame::bitset::Bitset;
use flowstate_gating::*;
use proptest::prelude::*;

#[derive(Debug, Clone, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Tr {
    Linear,
    Asinh { cofactor: u32 },
}

type G = Gate<Tr>;

struct Src {
    n: usize,
    cols: HashMap<String, Arc<Vec<f32>>>,
    loads: Vec<String>,
}

impl Src {
    fn new(cols: &[(&str, Vec<f32>)]) -> Self {
        Self {
            n: cols[0].1.len(),
            cols: cols
                .iter()
                .map(|(k, v)| (k.to_string(), Arc::new(v.clone())))
                .collect(),
            loads: Vec::new(),
        }
    }
}

impl DimSource<Tr> for Src {
    fn n_events(&self) -> usize {
        self.n
    }
    fn column(&mut self, dim: &Dim<Tr>) -> Result<Arc<Vec<f32>>, String> {
        self.loads.push(dim.param.clone());
        self.cols
            .get(&dim.param)
            .cloned()
            .ok_or_else(|| format!("no such parameter {}", dim.param))
    }
}

fn dim(p: &str) -> Dim<Tr> {
    Dim {
        param: p.into(),
        transform: Tr::Linear,
    }
}

fn gate(id: &str, parent: Option<&str>, dims: &[&str], shape: Shape) -> G {
    Gate {
        id: id.into(),
        name: id.into(),
        parent: parent.map(String::from),
        dims: dims.iter().map(|d| dim(d)).collect(),
        shape,
    }
}

fn rect(id: &str, parent: Option<&str>, x: [Option<f64>; 2], y: [Option<f64>; 2]) -> G {
    gate(id, parent, &["X", "Y"], Shape::Rect { x, y })
}

fn grid() -> Src {
    // 11 x 11 integer lattice, plus two NaN events.
    let mut x = Vec::new();
    let mut y = Vec::new();
    for i in 0..11 {
        for j in 0..11 {
            x.push(i as f32);
            y.push(j as f32);
        }
    }
    x.push(f32::NAN);
    y.push(3.0);
    x.push(3.0);
    y.push(f32::NAN);
    Src::new(&[("X", x), ("Y", y)])
}

#[test]
fn rect_boundaries_half_open_open_ends_and_nan() {
    let mut s = grid();
    let g = rect("r", None, [Some(2.0), Some(4.0)], [Some(2.0), Some(4.0)]);
    let m = evaluate(&[g], &mut s).unwrap();
    assert_eq!(m["r"].count(), 4); // {2,3} x {2,3}: min inclusive, max exclusive
    let open = rect("o", None, [None, None], [None, None]);
    let m = evaluate(&[open], &mut s).unwrap();
    assert_eq!(m["o"].count(), 121); // NaN events excluded even when fully open
    let half = rect("h", None, [Some(5.0), None], [None, Some(1.0)]);
    let m = evaluate(&[half], &mut s).unwrap();
    assert_eq!(m["h"].count(), 6); // x in 5..=10 (open top keeps 10), y == 0
    let empty = rect("e", None, [Some(3.0), Some(3.0)], [None, None]);
    assert_eq!(evaluate(&[empty], &mut s).unwrap()["e"].count(), 0);
    // reversed corners are normalised
    let rev = rect("v", None, [Some(4.0), Some(2.0)], [Some(4.0), Some(2.0)]);
    assert_eq!(evaluate(&[rev], &mut s).unwrap()["v"].count(), 4);
}

#[test]
fn infinite_values_respect_open_bounds() {
    let mut s = Src::new(&[("X", vec![f32::NEG_INFINITY, 0.0, 5.0, f32::INFINITY])]);
    let r = |id: &str, x| gate(id, None, &["X"], Shape::Range { x });
    let gs = vec![
        r("lo", [None, Some(5.0)]),
        r("hi", [Some(5.0), None]),
        r("all", [None, None]),
        r("inf", [Some(0.0), Some(f64::INFINITY)]),
    ];
    let m = evaluate(&gs, &mut s).unwrap();
    assert_eq!(m["lo"].count(), 2);
    assert_eq!(m["hi"].count(), 2);
    assert_eq!(m["all"].count(), 4);
    assert_eq!(m["inf"].count(), 3);
}

#[test]
fn quadrants_on_lattice_edges_partition_exactly() {
    // Integer data with the split exactly on lattice values: every event lands in one quadrant.
    let mut s = grid();
    for (sx, sy) in [(4.0, 6.0), (0.0, 10.0), (10.0, 0.0), (5.0, 5.0)] {
        let qs = vec![
            rect("ul", None, [None, Some(sx)], [Some(sy), None]),
            rect("ur", None, [Some(sx), None], [Some(sy), None]),
            rect("ll", None, [None, Some(sx)], [None, Some(sy)]),
            rect("lr", None, [Some(sx), None], [None, Some(sy)]),
        ];
        let m = evaluate(&qs, &mut s).unwrap();
        let total: usize = qs.iter().map(|q| m[&q.id].count()).sum();
        assert_eq!(total, 121, "split ({sx}, {sy})");
        let mut seen = Bitset::zeros(s.n);
        for q in &qs {
            assert_eq!(seen.and(&m[&q.id]).count(), 0, "quadrants overlap");
            seen = seen.or(&m[&q.id]);
        }
    }
    // Split at (4, 6): x < 4 is 4 columns, y >= 6 is 5 rows.
    let qs = vec![rect("ul", None, [None, Some(4.0)], [Some(6.0), None])];
    assert_eq!(evaluate(&qs, &mut s).unwrap()["ul"].count(), 4 * 5);
    // Adjacent range gates sharing an edge also partition.
    let a = gate(
        "a",
        None,
        &["X"],
        Shape::Range {
            x: [None, Some(3.0)],
        },
    );
    let b = gate(
        "b",
        None,
        &["X"],
        Shape::Range {
            x: [Some(3.0), Some(7.0)],
        },
    );
    let c = gate(
        "c",
        None,
        &["X"],
        Shape::Range {
            x: [Some(7.0), None],
        },
    );
    let m = evaluate(&[a, b, c], &mut s).unwrap();
    assert_eq!(m["a"].count() + m["b"].count() + m["c"].count(), 122);
    assert_eq!(m["b"].count(), 4 * 11 + 1); // plus the y-NaN event at x = 3
}

/// Tester grid (integer lattice 0..=10 twice, plus 9 off-lattice events = 251): pins the boundary rule.
/// Rect, range and quadrants are min-inclusive / max-exclusive (Gating-ML 2.0); polygon and ellipse include their outline.
#[test]
fn boundary_rule_pinned_on_integer_grid() {
    let mut x = Vec::new();
    let mut y = Vec::new();
    let ext: [[f32; 2]; 9] = [
        [-3.0, -4.0],
        [-5.0, 0.0],
        [0.0, -5.0],
        [3.0, -4.0],
        [-3.0, 4.0],
        [5.5, 5.5],
        [2.5, 2.5],
        [7.5, 2.5],
        [5.0, 5.000_000_1],
    ];
    for _ in 0..2 {
        for i in 0..11 {
            for j in 0..11 {
                x.push(i as f32);
                y.push(j as f32);
            }
        }
        if x.len() == 121 {
            for p in ext {
                x.push(p[0]);
                y.push(p[1]);
            }
        }
    }
    assert_eq!(x.len(), 251);
    let mut s = Src::new(&[("X", x), ("Y", y)]);
    let poly = gate(
        "poly",
        None,
        &["X", "Y"],
        Shape::Polygon {
            points: vec![[5.0, 0.0], [10.0, 5.0], [5.0, 10.0], [0.0, 5.0]],
        },
    );
    let ell = gate(
        "ell",
        None,
        &["X", "Y"],
        Shape::Ellipse {
            cx: 5.0,
            cy: 5.0,
            a: 5.0,
            b: 5.0,
            angle: 0.0,
        },
    );
    let rng = gate(
        "rng",
        None,
        &["X"],
        Shape::Range {
            x: [Some(3.0), Some(7.0)],
        },
    );
    let q = |id: &str, x, y| rect(id, None, x, y);
    let gs = vec![
        rect("rect", None, [Some(2.0), Some(6.0)], [Some(3.0), Some(7.0)]),
        rng,
        poly,
        ell,
        q("q1", [None, Some(5.0)], [Some(5.0), None]),
        q("q2", [Some(5.0), None], [Some(5.0), None]),
        q("q3", [Some(5.0), None], [None, Some(5.0)]),
        q("q4", [None, Some(5.0)], [None, Some(5.0)]),
    ];
    let m = evaluate(&gs, &mut s).unwrap();
    let n = |id: &str| m[id].count();
    assert_eq!(n("rect"), 34);
    assert_eq!(n("rng"), 91);
    assert_eq!(n("poly"), 126);
    assert_eq!(n("ell"), 166);
    assert_eq!([n("q1"), n("q2"), n("q3"), n("q4")], [60, 74, 61, 56]);
    assert_eq!(n("q1") + n("q2") + n("q3") + n("q4"), 251);
}

#[test]
fn quadrants_partition_non_nan_events() {
    let mut s = grid();
    let (sx, sy) = (4.5, 6.5); // not equal to any lattice value, so no event sits on a split
    let qs = vec![
        rect("ul", None, [None, Some(sx)], [Some(sy), None]),
        rect("ur", None, [Some(sx), None], [Some(sy), None]),
        rect("ll", None, [None, Some(sx)], [None, Some(sy)]),
        rect("lr", None, [Some(sx), None], [None, Some(sy)]),
    ];
    let m = evaluate(&qs, &mut s).unwrap();
    let total: usize = qs.iter().map(|q| m[&q.id].count()).sum();
    assert_eq!(total, 121);
    let mut seen = Bitset::zeros(s.n);
    for q in &qs {
        assert_eq!(seen.and(&m[&q.id]).count(), 0, "quadrants overlap");
        seen = seen.or(&m[&q.id]);
    }
    assert_eq!(m["ul"].count(), 5 * 4);
    assert_eq!(m["lr"].count(), 6 * 7);
}

#[test]
fn range_gate_one_dim() {
    let mut s = grid();
    let g = gate(
        "r",
        None,
        &["X"],
        Shape::Range {
            x: [Some(9.0), None],
        },
    );
    // x in {9,10}: 22 lattice points (NaN excluded); the y-NaN event has x=3
    assert_eq!(evaluate(&[g], &mut s).unwrap()["r"].count(), 22);
}

#[test]
fn hierarchy_is_and_of_ancestors_and_order_independent() {
    let a = rect("a", None, [Some(0.0), Some(8.0)], [Some(0.0), Some(8.0)]);
    let b = rect("b", Some("a"), [Some(4.0), Some(10.0)], [None, None]);
    let c = gate(
        "c",
        Some("b"),
        &["X", "Y"],
        Shape::Polygon {
            points: vec![[0.0, 0.0], [10.0, 0.0], [10.0, 5.0]],
        },
    );
    let fwd = evaluate(&[a.clone(), b.clone(), c.clone()], &mut grid()).unwrap();
    let rev = evaluate(&[c.clone(), b.clone(), a.clone()], &mut grid()).unwrap();
    for id in ["a", "b", "c"] {
        assert_eq!(fwd[id], rev[id]);
    }
    assert!(fwd["c"].count() < fwd["b"].count() && fwd["b"].count() < fwd["a"].count());
    assert_eq!(fwd["c"], fwd["c"].and(&fwd["b"]));
    assert_eq!(fwd["b"], fwd["b"].and(&fwd["a"]));
}

#[test]
fn boolean_laws_and_parent_restriction() {
    let mut s = grid();
    let p = rect("p", None, [Some(0.0), Some(7.0)], [None, None]);
    let a = rect("a", None, [Some(2.0), Some(9.0)], [Some(1.0), Some(5.0)]);
    let b = rect("b", None, [Some(5.0), Some(10.0)], [Some(3.0), Some(8.0)]);
    let bg = |id: &str, op: BoolOp, ops: &[&str]| {
        gate(
            id,
            Some("p"),
            &[],
            Shape::Boolean {
                op,
                operands: ops.iter().map(|s| s.to_string()).collect(),
                negate: vec![],
            },
        )
    };
    let gates = vec![
        p,
        a,
        b,
        bg("and", BoolOp::And, &["a", "b"]),
        bg("or", BoolOp::Or, &["a", "b"]),
        bg("na", BoolOp::Not, &["a"]),
        bg("nb", BoolOp::Not, &["b"]),
        bg("nand", BoolOp::Not, &["and"]),
        bg("nor", BoolOp::Not, &["or"]),
    ];
    let m = evaluate(&gates, &mut s).unwrap();
    let pm = &m["p"];
    let (a, b) = (&m["a"], &m["b"]);
    assert_eq!(m["and"], a.and(b).and(pm));
    assert_eq!(m["or"], a.or(b).and(pm));
    // De Morgan within the parent: !(a&b) == !a | !b and !(a|b) == !a & !b
    assert_eq!(m["nand"], m["na"].or(&m["nb"]));
    assert_eq!(m["nor"], m["na"].and(&m["nb"]));
    // and + nand partition the parent
    assert_eq!(m["and"].or(&m["nand"]), *pm);
    assert_eq!(m["and"].and(&m["nand"]).count(), 0);
}

#[test]
fn boolean_negate_complements_operands() {
    let mut s = grid();
    let p = rect("p", None, [Some(0.0), Some(7.0)], [None, None]);
    let a = rect("a", None, [Some(2.0), Some(9.0)], [Some(1.0), Some(5.0)]);
    let b = rect("b", None, [Some(5.0), Some(10.0)], [Some(3.0), Some(8.0)]);
    let bg = |id: &str, op: BoolOp, ops: &[&str], negate: Vec<bool>| {
        gate(
            id,
            Some("p"),
            &[],
            Shape::Boolean {
                op,
                operands: ops.iter().map(|s| s.to_string()).collect(),
                negate,
            },
        )
    };
    let gates = vec![
        p,
        a,
        b,
        bg("a_not_b", BoolOp::And, &["a", "b"], vec![false, true]),
        bg("na_or_nb", BoolOp::Or, &["a", "b"], vec![true, true]),
        bg("nb", BoolOp::Not, &["b"], vec![]),
        bg("na", BoolOp::Not, &["a"], vec![]),
    ];
    let m = evaluate(&gates, &mut s).unwrap();
    let pm = &m["p"];
    assert_eq!(m["a_not_b"], m["a"].and(&m["nb"]).and(pm));
    assert_eq!(m["na_or_nb"], m["na"].or(&m["nb"]));
    for bad in [
        bg("x", BoolOp::And, &["a", "b"], vec![true]),
        bg("x", BoolOp::Not, &["a"], vec![true]),
    ] {
        let p = rect("p", None, [Some(0.0), Some(7.0)], [None, None]);
        let a = rect("a", None, [Some(2.0), Some(9.0)], [Some(1.0), Some(5.0)]);
        let b = rect("b", None, [Some(5.0), Some(10.0)], [Some(3.0), Some(8.0)]);
        assert!(matches!(
            evaluate(&[p, a, b, bad], &mut s),
            Err(GateError::InvalidShape { .. })
        ));
    }
}

#[test]
fn boolean_loads_no_columns_and_only_needed_columns_are_requested() {
    let mut s = grid();
    let a = gate(
        "a",
        None,
        &["X"],
        Shape::Range {
            x: [Some(1.0), Some(3.0)],
        },
    );
    let not_a = gate(
        "na",
        None,
        &[],
        Shape::Boolean {
            op: BoolOp::Not,
            operands: vec!["a".into()],
            negate: vec![],
        },
    );
    evaluate(&[a, not_a], &mut s).unwrap();
    assert_eq!(s.loads, vec!["X".to_string()]);
}

#[test]
fn deep_chain_is_stack_safe() {
    let mut s = grid();
    let mut gates = vec![rect("g0", None, [None, None], [None, None])];
    for i in 1..3000 {
        gates.push(rect(
            &format!("g{i}"),
            Some(&format!("g{}", i - 1)),
            [None, Some(11.0)],
            [None, None],
        ));
    }
    gates.reverse();
    let m = evaluate(&gates, &mut s).unwrap();
    assert_eq!(m["g2999"].count(), 121);
}

#[test]
fn ellipse_matches_analytic_rotated() {
    let (cx, cy, a, b, ang) = (5.0, 5.0, 4.0, 2.0, 0.6f64);
    let mut s = grid();
    let g = gate(
        "e",
        None,
        &["X", "Y"],
        Shape::Ellipse {
            cx,
            cy,
            a,
            b,
            angle: ang,
        },
    );
    let m = evaluate(&[g], &mut s).unwrap();
    let xs = s.cols["X"].clone();
    let ys = s.cols["Y"].clone();
    for i in 0..s.n {
        let (dx, dy) = (f64::from(xs[i]) - cx, f64::from(ys[i]) - cy);
        let (u, v) = (
            dx * ang.cos() + dy * ang.sin(),
            -dx * ang.sin() + dy * ang.cos(),
        );
        let analytic = (u / a).powi(2) + (v / b).powi(2);
        if (analytic - 1.0).abs() > 1e-9 {
            assert_eq!(m["e"].get(i), analytic < 1.0, "event {i}");
        }
    }
    // axis-aligned: the semi-axis tips are included
    let g = gate(
        "e2",
        None,
        &["X", "Y"],
        Shape::Ellipse {
            cx: 5.0,
            cy: 5.0,
            a: 3.0,
            b: 2.0,
            angle: 0.0,
        },
    );
    let m = evaluate(&[g], &mut s).unwrap();
    assert!(m["e2"].get(8 * 11 + 5) && m["e2"].get(5 * 11 + 7));
    assert!(!m["e2"].get(9 * 11 + 5) && !m["e2"].get(5 * 11 + 8));
}

#[test]
fn polygon_boundary_vertices_edges_inclusive() {
    let mut s = grid();
    let g = gate(
        "t",
        None,
        &["X", "Y"],
        Shape::Polygon {
            points: vec![[2.0, 2.0], [8.0, 2.0], [2.0, 8.0]],
        },
    );
    let m = evaluate(&[g], &mut s).unwrap();
    // lattice points with x,y>=2 and x+y<=10 : sum over x=2..8 of (10-x-2+1)
    let expect: usize = (2..=8).map(|x| (10 - x) - 2 + 1).sum();
    assert_eq!(m["t"].count(), expect);
}

#[test]
fn errors_are_typed() {
    let mut s = grid();
    let a = rect("a", None, [None, None], [None, None]);
    assert!(matches!(
        evaluate(&[a.clone(), a.clone()], &mut s),
        Err(GateError::DuplicateId(_))
    ));
    let orphan = rect("o", Some("zzz"), [None, None], [None, None]);
    assert!(matches!(
        evaluate(&[orphan], &mut s),
        Err(GateError::MissingParent { .. })
    ));
    let bad_op = gate(
        "b",
        None,
        &[],
        Shape::Boolean {
            op: BoolOp::And,
            operands: vec!["nope".into()],
            negate: vec![],
        },
    );
    assert!(matches!(
        evaluate(&[bad_op], &mut s),
        Err(GateError::MissingOperand { .. })
    ));
    let c1 = rect("c1", Some("c2"), [None, None], [None, None]);
    let c2 = rect("c2", Some("c1"), [None, None], [None, None]);
    assert!(matches!(
        evaluate(&[c1, c2], &mut s),
        Err(GateError::Cycle(_))
    ));
    let selfloop = rect("s", Some("s"), [None, None], [None, None]);
    assert!(matches!(
        evaluate(&[selfloop], &mut s),
        Err(GateError::Cycle(_))
    ));
    let b1 = gate(
        "b1",
        None,
        &[],
        Shape::Boolean {
            op: BoolOp::Not,
            operands: vec!["b2".into()],
            negate: vec![],
        },
    );
    let b2 = gate(
        "b2",
        None,
        &[],
        Shape::Boolean {
            op: BoolOp::Not,
            operands: vec!["b1".into()],
            negate: vec![],
        },
    );
    assert!(matches!(
        evaluate(&[b1, b2], &mut s),
        Err(GateError::Cycle(_))
    ));
    let wrong = gate(
        "w",
        None,
        &["X"],
        Shape::Rect {
            x: [None; 2],
            y: [None; 2],
        },
    );
    assert!(matches!(
        evaluate(&[wrong], &mut s),
        Err(GateError::WrongDims {
            expected: 2,
            got: 1,
            ..
        })
    ));
    let tiny = gate(
        "p",
        None,
        &["X", "Y"],
        Shape::Polygon {
            points: vec![[0.0, 0.0], [1.0, 1.0]],
        },
    );
    assert!(matches!(
        evaluate(&[tiny], &mut s),
        Err(GateError::InvalidShape { .. })
    ));
    let nonfinite = gate(
        "p",
        None,
        &["X", "Y"],
        Shape::Polygon {
            points: vec![[0.0, 0.0], [1.0, f64::NAN], [2.0, 0.0]],
        },
    );
    assert!(matches!(
        evaluate(&[nonfinite], &mut s),
        Err(GateError::InvalidShape { .. })
    ));
    let flat = gate(
        "e",
        None,
        &["X", "Y"],
        Shape::Ellipse {
            cx: 0.0,
            cy: 0.0,
            a: 0.0,
            b: 1.0,
            angle: 0.0,
        },
    );
    assert!(matches!(
        evaluate(&[flat], &mut s),
        Err(GateError::InvalidShape { .. })
    ));
    let unknown = gate("u", None, &["Nope"], Shape::Range { x: [None; 2] });
    assert!(matches!(
        evaluate(&[unknown], &mut s),
        Err(GateError::Column { .. })
    ));
    let not2 = gate(
        "n",
        None,
        &[],
        Shape::Boolean {
            op: BoolOp::Not,
            operands: vec!["a".into(), "a".into()],
            negate: vec![],
        },
    );
    assert!(matches!(
        evaluate(&[a.clone(), not2], &mut s),
        Err(GateError::InvalidShape { .. })
    ));
    struct Short;
    impl DimSource<Tr> for Short {
        fn n_events(&self) -> usize {
            5
        }
        fn column(&mut self, _: &Dim<Tr>) -> Result<Arc<Vec<f32>>, String> {
            Ok(Arc::new(vec![0.0; 3]))
        }
    }
    assert!(matches!(
        evaluate(&[a], &mut Short),
        Err(GateError::ColumnLength { .. })
    ));
}

#[test]
fn topo_order_and_helpers() {
    let a = rect("a", None, [None; 2], [None; 2]);
    let b = rect("b", Some("a"), [None; 2], [None; 2]);
    let order = topo_order(&[b.clone(), a.clone()]).unwrap();
    assert_eq!(order, vec![1, 0]);
    assert_eq!(gate_dims(&a).len(), 2);
    let bits = Bitset::ones(130);
    assert_eq!(mask_words(&bits).len(), 3);
}

#[test]
fn json_matches_api_contract() {
    let json = r#"[
      {"id":"q1","name":"Q1","parent":null,
       "dims":[{"param":"CD3","transform":{"type":"asinh","cofactor":5}},{"param":"CD4","transform":{"type":"linear"}}],
       "shape":{"kind":"rect","x":[null,2.5],"y":[1.0,null]}},
      {"id":"r","parent":"q1","dims":[{"param":"CD3","transform":{"type":"linear"}}],
       "shape":{"kind":"range","x":[0,1]}},
      {"id":"p","parent":null,"dims":[{"param":"A","transform":{"type":"linear"}},{"param":"B","transform":{"type":"linear"}}],
       "shape":{"kind":"polygon","points":[[0,0],[1,0],[1,1]]}},
      {"id":"e","parent":null,"dims":[{"param":"A","transform":{"type":"linear"}},{"param":"B","transform":{"type":"linear"}}],
       "shape":{"kind":"ellipse","cx":0,"cy":0,"a":1,"b":2,"angle":0.5}},
      {"id":"b","parent":null,"shape":{"kind":"boolean","op":"not","operands":["q1"]}}
    ]"#;
    let gates: Vec<G> = serde_json::from_str(json).unwrap();
    assert_eq!(gates.len(), 5);
    assert_eq!(gates[0].dims[0].transform, Tr::Asinh { cofactor: 5 });
    assert!(matches!(
        gates[0].shape,
        Shape::Rect {
            x: [None, Some(_)],
            y: [Some(_), None]
        }
    ));
    assert!(gates[4].dims.is_empty());
    let back: Vec<G> = serde_json::from_str(&serde_json::to_string(&gates).unwrap()).unwrap();
    assert_eq!(back, gates);
    // 1-D rect with y omitted still parses
    let r: Shape = serde_json::from_str(r#"{"kind":"rect","x":[0,1]}"#).unwrap();
    assert_eq!(
        r,
        Shape::Rect {
            x: [Some(0.0), Some(1.0)],
            y: [None, None]
        }
    );
}

fn convex_polygon(n: usize, r: f64, cx: f64, cy: f64, mut fr: Vec<f64>) -> Vec<[f64; 2]> {
    fr.sort_by(|a, b| a.total_cmp(b));
    fr.dedup_by(|a, b| (*a - *b).abs() < 0.05);
    let _ = n;
    fr.iter()
        .map(|f| {
            let t = f * std::f64::consts::TAU;
            [cx + r * t.cos(), cy + r * t.sin()]
        })
        .collect()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn polygon_matches_half_plane_intersection(
        fr in proptest::collection::vec(0.0f64..1.0, 3..9),
        r in 1.0f64..50.0, cx in -20.0f64..20.0, cy in -20.0f64..20.0,
        pts in proptest::collection::vec((-80.0f64..80.0, -80.0f64..80.0), 200),
    ) {
        let poly = convex_polygon(0, r, cx, cy, fr);
        prop_assume!(poly.len() >= 3);
        // Reject nearly degenerate (sliver) polygons so the tolerance check below is meaningful.
        let area: f64 = (0..poly.len()).map(|i| {
            let (a, b) = (poly[i], poly[(i + 1) % poly.len()]);
            a[0] * b[1] - a[1] * b[0]
        }).sum::<f64>() / 2.0;
        prop_assume!(area > 1.0);
        let x: Vec<f32> = pts.iter().map(|p| p.0 as f32).collect();
        let y: Vec<f32> = pts.iter().map(|p| p.1 as f32).collect();
        let mut s = Src::new(&[("X", x.clone()), ("Y", y.clone())]);
        let g = gate("p", None, &["X", "Y"], Shape::Polygon { points: poly.clone() });
        let m = evaluate(&[g], &mut s).unwrap();
        for i in 0..x.len() {
            let (px, py) = (f64::from(x[i]), f64::from(y[i]));
            let mut min_signed = f64::INFINITY;
            for k in 0..poly.len() {
                let (a, b) = (poly[k], poly[(k + 1) % poly.len()]);
                let len = ((b[0]-a[0]).powi(2) + (b[1]-a[1]).powi(2)).sqrt();
                min_signed = min_signed.min(((b[0]-a[0])*(py-a[1]) - (b[1]-a[1])*(px-a[0])) / len);
            }
            // vertices are in CCW order (sorted angles), so inside <=> all signed distances >= 0
            if min_signed.abs() > 1e-9 {
                prop_assert_eq!(m["p"].get(i), min_signed > 0.0, "point ({}, {})", px, py);
            }
        }
    }

    #[test]
    fn dense_and_sparse_paths_agree(
        data in proptest::collection::vec((-10.0f32..10.0, -10.0f32..10.0), 1..400),
        pcut in -10.0f64..10.0, lo in -10.0f64..10.0, hi in -10.0f64..10.0,
    ) {
        let x: Vec<f32> = data.iter().map(|d| d.0).collect();
        let y: Vec<f32> = data.iter().map(|d| d.1).collect();
        let gates = vec![
            rect("p", None, [Some(pcut), None], [None, None]),
            gate("c", Some("p"), &["X", "Y"], Shape::Ellipse { cx: 0.0, cy: 0.0, a: 6.0, b: 3.0, angle: 0.4 }),
            rect("d", Some("c"), [Some(lo), Some(hi)], [None, None]),
        ];
        let run = |st| evaluate_with(&gates, &mut Src::new(&[("X", x.clone()), ("Y", y.clone())]), st).unwrap();
        let (a, b, c) = (run(ScanMode::Auto), run(ScanMode::Sparse), run(ScanMode::Dense));
        for id in ["p", "c", "d"] {
            prop_assert_eq!(&a[id], &b[id]);
            prop_assert_eq!(&b[id], &c[id]);
        }
    }

    #[test]
    fn orientation_is_antisymmetric_and_exact_on_lines(
        ax in -1e3f64..1e3, ay in -1e3f64..1e3, dx in -1e3f64..1e3, dy in -1e3f64..1e3, t in 0.0f64..1.0,
    ) {
        use flowstate_gating::geom::orient2d;
        let a = [ax, ay];
        let b = [ax + dx, ay + dy];
        let p = [ax + t * dx, ay + t * dy];
        prop_assert_eq!(orient2d(a, b, p), -orient2d(b, a, p));
        prop_assert_eq!(orient2d(a, b, p), -orient2d(a, p, b));
    }
}
