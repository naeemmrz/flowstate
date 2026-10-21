//! Gate shapes, hierarchy resolution and membership evaluation.
//!
//! Membership of a gate is `membership(parent) AND own test`. Geometry lives in the scale space of the
//! gate's dimensions; the caller supplies already compensated and transformed columns via [`DimSource`].
//! The crate is generic over the transform type `T` so it never depends on the transform crate.

#![forbid(unsafe_code)]

pub mod geom;

use std::collections::HashMap;
use std::sync::Arc;

use flowstate_frame::bitset::Bitset;
use serde::{Deserialize, Serialize};

use geom::{Ellipse, Polygon};

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Dim<T> {
    pub param: String,
    pub transform: T,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BoolOp {
    And,
    Or,
    Not,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Shape {
    Rect {
        x: [Option<f64>; 2],
        #[serde(default)]
        y: [Option<f64>; 2],
    },
    Range {
        x: [Option<f64>; 2],
    },
    Polygon {
        points: Vec<[f64; 2]>,
    },
    Ellipse {
        cx: f64,
        cy: f64,
        a: f64,
        b: f64,
        angle: f64,
    },
    Boolean {
        op: BoolOp,
        operands: Vec<String>,
        /// Per-operand complement (`and`/`or` only): `negate[i]` uses NOT operand `i`. Empty = none.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        negate: Vec<bool>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Gate<T> {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub parent: Option<String>,
    #[serde(default = "Vec::new")]
    pub dims: Vec<Dim<T>>,
    pub shape: Shape,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum GateError {
    #[error("duplicate gate id '{0}'")]
    DuplicateId(String),
    #[error("gate '{gate}' has unknown parent '{parent}'")]
    MissingParent { gate: String, parent: String },
    #[error("boolean gate '{gate}' references unknown gate '{operand}'")]
    MissingOperand { gate: String, operand: String },
    #[error("gate hierarchy contains a cycle through '{0}'")]
    Cycle(String),
    #[error("gate '{gate}' needs {expected} dimension(s) but has {got}")]
    WrongDims {
        gate: String,
        expected: usize,
        got: usize,
    },
    #[error("gate '{gate}' has an invalid shape: {reason}")]
    InvalidShape { gate: String, reason: String },
    #[error("gate '{gate}': cannot load dimension '{param}': {message}")]
    Column {
        gate: String,
        param: String,
        message: String,
    },
    #[error("gate '{gate}': column '{param}' has {got} values for {expected} events")]
    ColumnLength {
        gate: String,
        param: String,
        expected: usize,
        got: usize,
    },
}

/// Supplies compensated + transformed columns (scale space). Implementations should cache.
pub trait DimSource<T> {
    fn n_events(&self) -> usize;
    fn column(&mut self, dim: &Dim<T>) -> Result<Arc<Vec<f32>>, String>;
}

/// How candidate events are enumerated under a parent set.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanMode {
    /// Sparse when the parent holds at most 25% of events, dense otherwise.
    Auto,
    Sparse,
    Dense,
}

pub fn gate_dims<T>(gate: &Gate<T>) -> &[Dim<T>] {
    &gate.dims
}

pub fn mask_words(mask: &Bitset) -> &[u64] {
    mask.words()
}

/// Indices into `gates` in an order where every parent and boolean operand precedes its dependants.
pub fn topo_order<T>(gates: &[Gate<T>]) -> Result<Vec<usize>, GateError> {
    let mut index: HashMap<&str, usize> = HashMap::with_capacity(gates.len());
    for (i, g) in gates.iter().enumerate() {
        if index.insert(g.id.as_str(), i).is_some() {
            return Err(GateError::DuplicateId(g.id.clone()));
        }
    }
    let deps = |g: &Gate<T>| -> Result<Vec<usize>, GateError> {
        let mut out = Vec::new();
        if let Some(p) = &g.parent {
            let &i = index
                .get(p.as_str())
                .ok_or_else(|| GateError::MissingParent {
                    gate: g.id.clone(),
                    parent: p.clone(),
                })?;
            out.push(i);
        }
        if let Shape::Boolean { operands, .. } = &g.shape {
            for o in operands {
                let &i = index
                    .get(o.as_str())
                    .ok_or_else(|| GateError::MissingOperand {
                        gate: g.id.clone(),
                        operand: o.clone(),
                    })?;
                out.push(i);
            }
        }
        Ok(out)
    };
    let all_deps: Vec<Vec<usize>> = gates.iter().map(deps).collect::<Result<_, _>>()?;

    // Iterative DFS, preserving input order among independent gates.
    #[derive(Clone, Copy, PartialEq)]
    enum Mark {
        New,
        Active,
        Done,
    }
    let mut mark = vec![Mark::New; gates.len()];
    let mut order = Vec::with_capacity(gates.len());
    for start in 0..gates.len() {
        if mark[start] != Mark::New {
            continue;
        }
        let mut stack = vec![(start, 0usize)];
        mark[start] = Mark::Active;
        while let Some(&mut (node, ref mut next)) = stack.last_mut() {
            if let Some(&d) = all_deps[node].get(*next) {
                *next += 1;
                match mark[d] {
                    Mark::Done => {}
                    Mark::Active => return Err(GateError::Cycle(gates[d].id.clone())),
                    Mark::New => {
                        mark[d] = Mark::Active;
                        stack.push((d, 0));
                    }
                }
            } else {
                mark[node] = Mark::Done;
                order.push(node);
                stack.pop();
            }
        }
    }
    Ok(order)
}

pub fn evaluate<T: Clone>(
    gates: &[Gate<T>],
    src: &mut impl DimSource<T>,
) -> Result<HashMap<String, Bitset>, GateError> {
    evaluate_with(gates, src, ScanMode::Auto)
}

pub fn evaluate_with<T: Clone>(
    gates: &[Gate<T>],
    src: &mut impl DimSource<T>,
    scan: ScanMode,
) -> Result<HashMap<String, Bitset>, GateError> {
    let order = topo_order(gates)?;
    let n = src.n_events();
    let mut sets: HashMap<String, Bitset> = HashMap::with_capacity(gates.len());
    for &gi in &order {
        let g = &gates[gi];
        let parent = match &g.parent {
            Some(p) => sets.get(p),
            None => None,
        };
        let own = match &g.shape {
            Shape::Boolean {
                op,
                operands,
                negate,
            } => eval_boolean(g, *op, operands, negate, parent, &sets, n)?,
            shape => eval_geometric(g, shape, parent, src, n, scan)?,
        };
        sets.insert(g.id.clone(), own);
    }
    Ok(sets)
}

fn invalid<T>(g: &Gate<T>, reason: &str) -> GateError {
    GateError::InvalidShape {
        gate: g.id.clone(),
        reason: reason.to_string(),
    }
}

fn eval_boolean<T>(
    g: &Gate<T>,
    op: BoolOp,
    operands: &[String],
    negate: &[bool],
    parent: Option<&Bitset>,
    sets: &HashMap<String, Bitset>,
    n: usize,
) -> Result<Bitset, GateError> {
    let get = |id: &String| -> Result<&Bitset, GateError> {
        sets.get(id).ok_or_else(|| GateError::MissingOperand {
            gate: g.id.clone(),
            operand: id.clone(),
        })
    };
    if !negate.is_empty() && (op == BoolOp::Not || negate.len() != operands.len()) {
        return Err(invalid(
            g,
            "'negate' needs one flag per operand and only applies to 'and'/'or'",
        ));
    }
    let expr = match op {
        BoolOp::Not => {
            if operands.len() != 1 {
                return Err(invalid(g, "'not' needs exactly one operand"));
            }
            get(&operands[0])?.not()
        }
        BoolOp::And | BoolOp::Or => {
            let (first, rest) = operands
                .split_first()
                .ok_or_else(|| invalid(g, "boolean gate needs at least one operand"))?;
            let neg = |i: usize| negate.get(i).copied().unwrap_or(false);
            let mut acc = get(first)?.clone();
            if neg(0) {
                acc = acc.not();
            }
            for (i, o) in rest.iter().enumerate() {
                let b = get(o)?;
                let b = if neg(i + 1) { b.not() } else { b.clone() };
                acc = if op == BoolOp::And {
                    acc.and(&b)
                } else {
                    acc.or(&b)
                };
            }
            acc
        }
    };
    debug_assert_eq!(expr.len(), n);
    Ok(match parent {
        Some(p) => p.and(&expr),
        None => expr,
    })
}

enum Test {
    Rect { x: [f64; 2], y: [f64; 2] },
    Range { x: [f64; 2] },
    Polygon(Polygon),
    Ellipse(Ellipse),
}

fn bounds(b: [Option<f64>; 2]) -> Option<[f64; 2]> {
    let lo = b[0].unwrap_or(f64::NEG_INFINITY);
    let hi = b[1].unwrap_or(f64::INFINITY);
    if lo.is_nan() || hi.is_nan() {
        return None;
    }
    // Drawing tools hand over corners in either order.
    Some(if lo <= hi { [lo, hi] } else { [hi, lo] })
}

fn build_test<T>(g: &Gate<T>, shape: &Shape) -> Result<Test, GateError> {
    let need = |expected: usize| {
        if g.dims.len() == expected {
            Ok(())
        } else {
            Err(GateError::WrongDims {
                gate: g.id.clone(),
                expected,
                got: g.dims.len(),
            })
        }
    };
    match shape {
        Shape::Rect { x, y } => {
            need(2)?;
            Ok(Test::Rect {
                x: bounds(*x).ok_or_else(|| invalid(g, "NaN bound"))?,
                y: bounds(*y).ok_or_else(|| invalid(g, "NaN bound"))?,
            })
        }
        Shape::Range { x } => {
            need(1)?;
            Ok(Test::Range {
                x: bounds(*x).ok_or_else(|| invalid(g, "NaN bound"))?,
            })
        }
        Shape::Polygon { points } => {
            need(2)?;
            Polygon::new(points)
                .map(Test::Polygon)
                .ok_or_else(|| invalid(g, "polygon needs at least 3 finite vertices"))
        }
        Shape::Ellipse {
            cx,
            cy,
            a,
            b,
            angle,
        } => {
            need(2)?;
            Ellipse::new(*cx, *cy, *a, *b, *angle)
                .map(Test::Ellipse)
                .ok_or_else(|| {
                    invalid(
                        g,
                        "ellipse needs finite centre/angle and positive semi-axes",
                    )
                })
        }
        Shape::Boolean { .. } => Err(invalid(g, "boolean handled elsewhere")),
    }
}

/// Half-open `lo <= v < hi` (Gating-ML 2.0 / FlowJo), so gates sharing an edge partition events.
/// An infinite (open) upper bound stays unbounded. False for NaN.
#[inline]
fn in_range(v: f32, b: [f64; 2]) -> bool {
    let v = f64::from(v);
    v >= b[0] && (v < b[1] || b[1] == f64::INFINITY)
}

fn eval_geometric<T: Clone>(
    g: &Gate<T>,
    shape: &Shape,
    parent: Option<&Bitset>,
    src: &mut impl DimSource<T>,
    n: usize,
    scan: ScanMode,
) -> Result<Bitset, GateError> {
    let test = build_test(g, shape)?;
    let mut cols: Vec<Arc<Vec<f32>>> = Vec::with_capacity(g.dims.len());
    for d in &g.dims {
        let c = src.column(d).map_err(|message| GateError::Column {
            gate: g.id.clone(),
            param: d.param.clone(),
            message,
        })?;
        if c.len() != n {
            return Err(GateError::ColumnLength {
                gate: g.id.clone(),
                param: d.param.clone(),
                expected: n,
                got: c.len(),
            });
        }
        cols.push(c);
    }
    let mut out = Bitset::zeros(n);
    let mut run = |inside: &dyn Fn(usize) -> bool| match parent {
        None => {
            for i in 0..n {
                if inside(i) {
                    out.set(i);
                }
            }
        }
        Some(p) => {
            let sparse = match scan {
                ScanMode::Sparse => true,
                ScanMode::Dense => false,
                ScanMode::Auto => p.count() * 4 <= n,
            };
            if sparse {
                for i in p.iter_ones() {
                    if inside(i) {
                        out.set(i);
                    }
                }
            } else {
                for i in 0..n {
                    if p.get(i) && inside(i) {
                        out.set(i);
                    }
                }
            }
        }
    };
    match &test {
        Test::Range { x } => {
            let c = &cols[0];
            run(&|i| in_range(c[i], *x));
        }
        Test::Rect { x, y } => {
            let (cx, cy) = (&cols[0], &cols[1]);
            run(&|i| in_range(cx[i], *x) && in_range(cy[i], *y));
        }
        Test::Polygon(poly) => {
            let (cx, cy) = (&cols[0], &cols[1]);
            run(&|i| poly.contains(f64::from(cx[i]), f64::from(cy[i])));
        }
        Test::Ellipse(e) => {
            let (cx, cy) = (&cols[0], &cols[1]);
            run(&|i| e.contains(f64::from(cx[i]), f64::from(cy[i])));
        }
    }
    Ok(out)
}
