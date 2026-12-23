//! ISAC Gating-ML 2.0 importer. Gate geometry in Gating-ML lives in the space produced by the
//! dimension's compensation and transformation refs, so it maps onto the engine scale space by a
//! per-axis affine (identity for logicle and log, rescaled for arcsinh and linear).

use std::collections::{BTreeMap, HashMap, HashSet};

use flowstate_gating::{BoolOp, Dim, Gate, Shape};
use flowstate_transform::TransformSpec;
use roxmltree::Node;

use crate::model::{ImportedComp, ImportedGate, ImportedSample, Warnings, WspError, WspImport};
use crate::shapes::{Affine, ellipse_from_cov};
use crate::xmlu::{attr, attr_f64, child, children, elements, local, parse_doc, values};

#[derive(Debug, Clone)]
enum Xform {
    Logicle { t: f64, w: f64, m: f64, a: f64 },
    Flog { t: f64, m: f64 },
    Fasinh { t: f64, m: f64, a: f64 },
    Flin { t: f64, a: f64 },
    Unsupported(String),
}

struct Matrix {
    id: String,
    fluorochromes: Vec<String>,
    detectors: Vec<String>,
    values: Vec<f64>,
}

#[derive(Clone)]
struct AxisDef {
    spec: TransformSpec,
    aff: Affine,
}

struct Resolved {
    param: String,
    axis: AxisDef,
    min: Option<f64>,
    max: Option<f64>,
}

struct Ctx {
    xforms: HashMap<String, Xform>,
    matrices: HashMap<String, Matrix>,
    used_matrix: Option<String>,
    /// some dimension uses `compensation-ref="FCS"` (the file's own matrix)
    fcs_comp: bool,
    /// Scale each parameter is gated on, from explicit `transformation-ref`s (first use wins).
    transforms: BTreeMap<String, TransformSpec>,
    /// `$TIMESTEP` of time parameters whose flin gates are in seconds (FlowState's export says so
    /// in custom_info); the engine keeps time in ticks.
    timesteps: HashMap<String, f64>,
}

fn dim_name(n: Node<'_, '_>) -> Result<String, String> {
    for c in elements(n) {
        match local(c) {
            "fcs-dimension" => {
                return attr(c, "name")
                    .map(str::to_string)
                    .ok_or_else(|| "dimension without a name".to_string());
            }
            "new-dimension" => {
                return Err("derived (new-dimension) parameters are not supported".to_string());
            }
            _ => {}
        }
    }
    Err("dimension without an fcs-dimension".to_string())
}

impl Ctx {
    fn axis(&self, tref: Option<&str>, w: &mut Warnings) -> Result<AxisDef, String> {
        let Some(t) = tref else {
            return Ok(AxisDef {
                spec: TransformSpec::Linear,
                aff: Affine::IDENTITY,
            });
        };
        let x = self
            .xforms
            .get(t)
            .ok_or_else(|| format!("unknown transformation '{t}'"))?;
        let ln10 = std::f64::consts::LN_10;
        let (spec, aff) = match x {
            Xform::Logicle { t, w: ww, m, a } => (
                TransformSpec::Logicle {
                    t: *t,
                    w: *ww,
                    m: *m,
                    a: *a,
                },
                Affine::IDENTITY,
            ),
            Xform::Flog { t, m } => (
                TransformSpec::Log {
                    decades: *m,
                    top: *t,
                },
                Affine::IDENTITY,
            ),
            Xform::Fasinh { t, m, a } => (
                TransformSpec::Asinh {
                    cofactor: t / libm::sinh(m * ln10),
                },
                Affine {
                    a: (m + a) * ln10,
                    b: -a * ln10,
                },
            ),
            Xform::Flin { t, a } => (TransformSpec::Linear, Affine { a: t + a, b: -a }),
            Xform::Unsupported(k) => {
                return Err(format!(
                    "transformation <{k}> is not supported by the engine"
                ));
            }
        };
        if let Err(e) = spec.compile() {
            w.warn(format!("transformation '{t:?}' is invalid ({e})"));
            return Err(format!("invalid transformation: {e}"));
        }
        Ok(AxisDef { spec, aff })
    }

    /// Resolve one `<gating:dimension>` (or quadrant divider) element.
    fn resolve(&mut self, d: Node<'_, '_>, w: &mut Warnings) -> Result<Resolved, String> {
        let mut param = dim_name(d)?;
        match attr(d, "compensation-ref") {
            None | Some("uncompensated") => {}
            Some("FCS") => self.fcs_comp = true,
            Some(id) => {
                let m = self
                    .matrices
                    .get(id)
                    .ok_or_else(|| format!("unknown spectrum matrix '{id}'"))?;
                if let Some(i) = m.fluorochromes.iter().position(|f| *f == param) {
                    param = m.detectors.get(i).cloned().unwrap_or(param);
                }
                match &self.used_matrix {
                    None => self.used_matrix = Some(id.to_string()),
                    Some(u) if u != id => w.once(
                        "multi-matrix",
                        format!(
                            "gates reference more than one spectrum matrix; only '{u}' is attached"
                        ),
                    ),
                    _ => {}
                }
            }
        }
        let tref = attr(d, "transformation-ref");
        let mut axis = self.axis(tref, w)?;
        let flin = matches!(
            tref.and_then(|t| self.xforms.get(t)),
            Some(Xform::Flin { .. })
        );
        if let Some(ts) = self.timesteps.get(&param)
            && flin
        {
            // seconds back to ticks
            axis.aff = Affine {
                a: axis.aff.a / ts,
                b: axis.aff.b / ts,
            };
        }
        if tref.is_some() {
            match self.transforms.get(&param) {
                None => {
                    self.transforms.insert(param.clone(), axis.spec.clone());
                }
                Some(t) if *t != axis.spec => w.once(
                    format!("xform:{param}"),
                    format!(
                        "{param} is gated on different scales in different gates; the sample shows the first one"
                    ),
                ),
                _ => {}
            }
        }
        Ok(Resolved {
            param,
            axis,
            min: attr_f64(d, "min"),
            max: attr_f64(d, "max"),
        })
    }
}

fn parse_transforms(root: Node<'_, '_>) -> HashMap<String, Xform> {
    let mut out = HashMap::new();
    for t in children(root, "transformation") {
        let (Some(id), Some(k)) = (attr(t, "id"), elements(t).next()) else {
            continue;
        };
        let f = |n: &str, d: f64| attr_f64(k, n).unwrap_or(d);
        let x = match local(k) {
            "logicle" => Xform::Logicle {
                t: f("T", 262_144.0),
                w: f("W", 0.5),
                m: f("M", 4.5),
                a: f("A", 0.0),
            },
            "flog" => Xform::Flog {
                t: f("T", 262_144.0),
                m: f("M", 4.5),
            },
            "fasinh" => Xform::Fasinh {
                t: f("T", 262_144.0),
                m: f("M", 4.5),
                a: f("A", 0.0),
            },
            "flin" => Xform::Flin {
                t: f("T", 262_144.0),
                a: f("A", 0.0),
            },
            other => Xform::Unsupported(other.to_string()),
        };
        out.insert(id.to_string(), x);
    }
    out
}

fn dim_names(n: Option<Node<'_, '_>>) -> Vec<String> {
    n.map(|x| {
        elements(x)
            .filter(|c| local(*c) == "fcs-dimension")
            .filter_map(|c| attr(c, "name").map(str::to_string))
            .collect()
    })
    .unwrap_or_default()
}

fn parse_matrices(root: Node<'_, '_>, w: &mut Warnings) -> HashMap<String, Matrix> {
    let mut out = HashMap::new();
    for m in children(root, "spectrumMatrix") {
        let Some(id) = attr(m, "id") else { continue };
        let fluor = dim_names(child(m, "fluorochromes"));
        let det = dim_names(child(m, "detectors"));
        let rows: Vec<Vec<f64>> = children(m, "spectrum")
            .map(|s| values(s, "coefficient"))
            .collect();
        let n = det.len();
        if fluor.len() != n || rows.len() != n || rows.iter().any(|r| r.len() != n) || n == 0 {
            w.once(
                format!("matrix:{id}"),
                format!("spectrum matrix '{id}' is not square (unmixing is not imported); skipped"),
            );
            continue;
        }
        out.insert(
            id.to_string(),
            Matrix {
                id: id.to_string(),
                fluorochromes: fluor,
                detectors: det,
                values: rows.concat(),
            },
        );
    }
    out
}

struct Pending {
    gate: Gate<TransformSpec>,
    /// Ids that must be emitted before this gate (parent and boolean operands).
    deps: Vec<String>,
}

fn rect_shape(rs: &[Resolved]) -> Result<Shape, String> {
    let m = |r: &Resolved| {
        [
            r.min.map(|v| r.axis.aff.apply(v)),
            r.max.map(|v| r.axis.aff.apply(v)),
        ]
    };
    match rs {
        [a] => Ok(Shape::Range { x: m(a) }),
        [a, b] => Ok(Shape::Rect { x: m(a), y: m(b) }),
        _ => Err("rectangle gates need one or two dimensions".to_string()),
    }
}

fn dims_of(rs: &[Resolved]) -> Vec<Dim<TransformSpec>> {
    rs.iter()
        .map(|r| Dim {
            param: r.param.clone(),
            transform: r.axis.spec.clone(),
        })
        .collect()
}

fn resolve_dims(ctx: &mut Ctx, g: Node<'_, '_>, w: &mut Warnings) -> Result<Vec<Resolved>, String> {
    children(g, "dimension")
        .map(|d| ctx.resolve(d, w))
        .collect()
}

/// Namespace of `<fs:name ref="id">Population name</fs:name>` in a gate's `custom_info`, which
/// FlowState's export writes because Gating-ML ids must be XML names ("CD4+" is not one).
const FS_NS: &str = "urn:flowstate:gating-ml";

/// Population names kept in a gate's custom_info, by id (empty for other writers' files).
fn custom_names(g: Node<'_, '_>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(ci) = child(g, "custom_info") else {
        return out;
    };
    for n in elements(ci) {
        if local(n) != "name" || n.tag_name().namespace() != Some(FS_NS) {
            continue;
        }
        let text: String = n
            .children()
            .filter(|t| t.is_text())
            .filter_map(|t| t.text())
            .collect();
        let name = text.trim();
        if let Some(r) = attr(n, "ref")
            && !name.is_empty()
        {
            out.insert(r.to_string(), name.to_string());
        }
    }
    out
}

/// `<fs:timestep param="Time" value="0.01"/>` in top-level custom_info: that parameter's flin
/// coordinates are in seconds, as FlowJo and FlowKit read time.
fn timesteps(root: Node<'_, '_>) -> HashMap<String, f64> {
    let mut out = HashMap::new();
    for ci in children(root, "custom_info") {
        for n in elements(ci) {
            if local(n) != "timestep" || n.tag_name().namespace() != Some(FS_NS) {
                continue;
            }
            if let (Some(p), Some(v)) = (attr(n, "param"), attr_f64(n, "value"))
                && v > 0.0
            {
                out.insert(p.to_string(), v);
            }
        }
    }
    out
}

fn convert_gate(
    ctx: &mut Ctx,
    g: Node<'_, '_>,
    w: &mut Warnings,
    out: &mut Vec<Pending>,
) -> Result<(), String> {
    let id = attr(g, "id")
        .ok_or_else(|| "gate without an id".to_string())?
        .to_string();
    let names = custom_names(g);
    let name_of = |i: &str| names.get(i).cloned().unwrap_or_else(|| i.to_string());
    let name = name_of(&id);
    let parent = attr(g, "parent_id").map(str::to_string);
    let deps_parent = || parent.iter().cloned().collect::<Vec<_>>();
    match local(g) {
        "RectangleGate" => {
            let rs = resolve_dims(ctx, g, w)?;
            let shape = rect_shape(&rs)?;
            out.push(Pending {
                gate: Gate {
                    id: id.clone(),
                    name,
                    parent: parent.clone(),
                    dims: dims_of(&rs),
                    shape,
                },
                deps: deps_parent(),
            });
        }
        "PolygonGate" => {
            let rs = resolve_dims(ctx, g, w)?;
            if rs.len() != 2 {
                return Err("polygon gates need two dimensions".to_string());
            }
            let mut pts = Vec::new();
            for v in children(g, "vertex") {
                let c = values(v, "coordinate");
                let [x, y] = c.as_slice() else {
                    return Err("vertex without two coordinates".to_string());
                };
                pts.push([rs[0].axis.aff.apply(*x), rs[1].axis.aff.apply(*y)]);
            }
            if pts.len() < 3 {
                return Err("polygon has fewer than three vertices".to_string());
            }
            out.push(Pending {
                gate: Gate {
                    id: id.clone(),
                    name,
                    parent: parent.clone(),
                    dims: dims_of(&rs),
                    shape: Shape::Polygon { points: pts },
                },
                deps: deps_parent(),
            });
        }
        "EllipsoidGate" => {
            let rs = resolve_dims(ctx, g, w)?;
            if rs.len() != 2 {
                return Err(format!(
                    "{}-dimensional ellipsoids are not supported",
                    rs.len()
                ));
            }
            let mean = child(g, "mean")
                .map(|m| values(m, "coordinate"))
                .unwrap_or_default();
            let rows: Vec<Vec<f64>> = child(g, "covarianceMatrix")
                .map(|c| children(c, "row").map(|r| values(r, "entry")).collect())
                .unwrap_or_default();
            let d2 = child(g, "distanceSquare")
                .and_then(|d| attr_f64(d, "value"))
                .unwrap_or(1.0);
            let pair = |v: Vec<f64>, what: &str| {
                <[f64; 2]>::try_from(v).map_err(|_| format!("ellipsoid {what} needs two values"))
            };
            let [m0, m1] = pair(mean, "mean")?;
            let [c00, c01] = pair(rows.first().cloned().unwrap_or_default(), "covariance row")?;
            let [c10, c11] = pair(rows.get(1).cloned().unwrap_or_default(), "covariance row")?;
            let cov01 = (c01 + c10) / 2.0;
            let shape = ellipse_from_cov(
                [m0, m1],
                [[c00, cov01], [cov01, c11]],
                d2,
                rs[0].axis.aff,
                rs[1].axis.aff,
            )
            .ok_or_else(|| "degenerate ellipsoid".to_string())?;
            out.push(Pending {
                gate: Gate {
                    id: id.clone(),
                    name,
                    parent: parent.clone(),
                    dims: dims_of(&rs),
                    shape,
                },
                deps: deps_parent(),
            });
        }
        "QuadrantGate" => {
            struct Div {
                id: String,
                r: Resolved,
                /// Split positions in the source (Gating-ML) scale, ascending, to classify locations.
                src: Vec<f64>,
                /// The same positions in the engine scale.
                mapped: Vec<f64>,
            }
            let mut divs: Vec<Div> = Vec::new();
            for d in children(g, "divider") {
                let did = attr(d, "id")
                    .ok_or_else(|| "divider without an id".to_string())?
                    .to_string();
                let mut src: Vec<f64> = children(d, "value")
                    .filter_map(|v| v.text().and_then(|t| t.trim().parse::<f64>().ok()))
                    .collect();
                if src.is_empty() {
                    return Err("divider without a value".to_string());
                }
                src.sort_by(f64::total_cmp);
                let r = ctx.resolve(d, w)?;
                let mapped = src.iter().map(|v| r.axis.aff.apply(*v)).collect();
                divs.push(Div {
                    id: did,
                    r,
                    src,
                    mapped,
                });
            }
            for q in children(g, "Quadrant") {
                let qid = attr(q, "id")
                    .ok_or_else(|| "quadrant without an id".to_string())?
                    .to_string();
                // One [lo, hi] interval per position; open ends are `None`.
                let mut used: Vec<(&Div, [Option<f64>; 2])> = Vec::new();
                let mut bad: Option<String> = None;
                for p in children(q, "position") {
                    let Some(dref) = attr(p, "divider_ref") else {
                        bad = Some("position without divider_ref".to_string());
                        break;
                    };
                    let Some(d) = divs.iter().find(|d| d.id == dref) else {
                        bad = Some(format!("unknown divider '{dref}'"));
                        break;
                    };
                    let Some(loc) = attr_f64(p, "location") else {
                        bad = Some("position without a location".to_string());
                        break;
                    };
                    // Locations live in the same space as the divider values.
                    let k = d.src.iter().filter(|v| **v < loc).count();
                    let lo = (k > 0).then(|| d.mapped[k - 1]);
                    let hi = d.mapped.get(k).copied();
                    used.push((d, [lo, hi]));
                }
                let shape = match (&bad, used.as_slice()) {
                    (Some(_), _) => None,
                    (None, [(_, a)]) => Some(Shape::Range { x: *a }),
                    (None, [(_, a), (_, b)]) => Some(Shape::Rect { x: *a, y: *b }),
                    (None, _) => {
                        bad = Some(format!(
                            "{}-dimensional quadrants are not supported",
                            used.len()
                        ));
                        None
                    }
                };
                let Some(shape) = shape else {
                    w.warn(format!(
                        "quadrant '{qid}' skipped: {}",
                        bad.unwrap_or_else(|| "needs one or two positions".to_string())
                    ));
                    continue;
                };
                let dims = used
                    .iter()
                    .map(|(d, _)| Dim {
                        param: d.r.param.clone(),
                        transform: d.r.axis.spec.clone(),
                    })
                    .collect();
                out.push(Pending {
                    gate: Gate {
                        name: name_of(&qid),
                        id: qid,
                        parent: parent.clone(),
                        dims,
                        shape,
                    },
                    deps: deps_parent(),
                });
            }
        }
        "BooleanGate" => {
            let op_el = elements(g)
                .find(|c| matches!(local(*c), "and" | "or" | "not"))
                .ok_or_else(|| "boolean gate without and/or/not".to_string())?;
            let op = match local(op_el) {
                "and" => BoolOp::And,
                "or" => BoolOp::Or,
                _ => BoolOp::Not,
            };
            let mut operands = Vec::new();
            let mut negate = Vec::new();
            let mut deps = deps_parent();
            for r in children(op_el, "gateReference") {
                let rid = attr(r, "ref")
                    .ok_or_else(|| "gateReference without ref".to_string())?
                    .to_string();
                deps.push(rid.clone());
                negate.push(attr(r, "use-as-complement").is_some_and(|v| v == "true" || v == "1"));
                operands.push(rid);
            }
            if operands.is_empty() {
                return Err("boolean gate without references".to_string());
            }
            // Complements fold into the expression; no helper populations.
            let (op, negate) = match op {
                // not(complement of X) is X itself
                BoolOp::Not if negate.first() == Some(&true) => (BoolOp::And, Vec::new()),
                BoolOp::Not => (BoolOp::Not, Vec::new()),
                _ if negate.iter().any(|n| *n) => (op, negate),
                _ => (op, Vec::new()),
            };
            out.push(Pending {
                gate: Gate {
                    id: id.clone(),
                    name,
                    parent,
                    dims: Vec::new(),
                    shape: Shape::Boolean {
                        op,
                        operands,
                        negate,
                    },
                },
                deps,
            });
        }
        other => return Err(format!("unsupported element <{other}>")),
    }
    Ok(())
}

/// Import an ISAC Gating-ML 2.0 document. The result has one pseudo-sample (`name == "(Gating-ML)"`)
/// whose gates are a template to apply to real samples.
pub fn import_gatingml(xml: &str) -> Result<WspImport, WspError> {
    let doc = parse_doc(xml)?;
    let root = doc.root_element();
    if local(root) != "Gating-ML" {
        return Err(WspError::WrongRoot {
            expected: "Gating-ML",
            found: local(root).to_string(),
        });
    }
    let mut w = Warnings::default();
    let mut ctx = Ctx {
        xforms: parse_transforms(root),
        matrices: parse_matrices(root, &mut w),
        used_matrix: None,
        fcs_comp: false,
        transforms: BTreeMap::new(),
        timesteps: timesteps(root),
    };

    const GATE_TAGS: &[&str] = &[
        "RectangleGate",
        "PolygonGate",
        "EllipsoidGate",
        "QuadrantGate",
        "BooleanGate",
    ];
    let mut pending: Vec<Pending> = Vec::new();
    let mut failed: HashSet<String> = HashSet::new();
    for el in elements(root) {
        let tag = local(el);
        if GATE_TAGS.contains(&tag) {
            let id = attr(el, "id").unwrap_or("?").to_string();
            let before = pending.len();
            if let Err(e) = convert_gate(&mut ctx, el, &mut w, &mut pending) {
                pending.truncate(before);
                w.warn(format!("gate '{id}' skipped: {e}"));
                failed.insert(id);
                if tag == "QuadrantGate" {
                    for q in children(el, "Quadrant") {
                        if let Some(qid) = attr(q, "id") {
                            failed.insert(qid.to_string());
                        }
                    }
                }
            }
        } else if !matches!(tag, "transformation" | "spectrumMatrix" | "custom_info") {
            w.once(
                format!("top:{tag}"),
                format!("unhandled element <{tag}> was ignored"),
            );
        }
    }

    // Stable topological order; drop gates whose dependencies failed or never appear.
    let all_ids: HashSet<String> = pending.iter().map(|p| p.gate.id.clone()).collect();
    let mut emitted: HashSet<String> = HashSet::new();
    let mut ordered: Vec<Gate<TransformSpec>> = Vec::new();
    let mut remaining: Vec<Pending> = pending;
    if all_ids.len() == remaining.len() {
        // The order sweeps of the list would give (each sweep emits every gate whose dependencies
        // are out, those emitted earlier in the same sweep included), found in one walk: a gate
        // goes one sweep after a dependency listed below it, the same sweep as one listed above.
        // A file that lists a long chain child-first then costs its length, not its square.
        let index: HashMap<&str, usize> = remaining
            .iter()
            .enumerate()
            .map(|(i, p)| (p.gate.id.as_str(), i))
            .collect();
        let deps: Vec<Option<Vec<usize>>> = remaining
            .iter()
            .map(|p| {
                p.deps
                    .iter()
                    .map(|d| index.get(d.as_str()).copied())
                    .collect()
            })
            .collect();
        // None: not visited; Some(None): on the stack, or cannot be emitted; Some(Some(sweep))
        let mut sweep: Vec<Option<Option<usize>>> = vec![None; remaining.len()];
        for start in 0..remaining.len() {
            if sweep[start].is_some() {
                continue;
            }
            let mut stack = vec![(start, 0usize)];
            sweep[start] = Some(None);
            while let Some(&(i, at)) = stack.last() {
                let Some(ds) = &deps[i] else {
                    stack.pop();
                    continue;
                };
                if let Some(&d) = ds.get(at) {
                    stack.last_mut().expect("just read").1 += 1;
                    if sweep[d].is_none() {
                        sweep[d] = Some(None);
                        stack.push((d, 0));
                    }
                    continue;
                }
                // a dependency still without a sweep here is on the stack (a cycle) or failed
                sweep[i] = Some(ds.iter().try_fold(0usize, |m, &d| {
                    sweep[d].flatten().map(|s| m.max(s + usize::from(d > i)))
                }));
                stack.pop();
            }
        }
        let mut order: Vec<(usize, usize)> = (0..remaining.len())
            .filter_map(|i| sweep[i].flatten().map(|s| (s, i)))
            .collect();
        order.sort_unstable();
        let mut slots: Vec<Option<Pending>> = remaining.into_iter().map(Some).collect();
        for (_, i) in order {
            let p = slots[i].take().expect("each index once");
            emitted.insert(p.gate.id.clone());
            ordered.push(p.gate);
        }
        remaining = slots.into_iter().flatten().collect();
    } else {
        // gates that share an id: sweep the list until nothing more can be emitted
        loop {
            let before = remaining.len();
            let mut next = Vec::new();
            for p in remaining {
                if p.deps.iter().all(|d| emitted.contains(d)) {
                    emitted.insert(p.gate.id.clone());
                    ordered.push(p.gate);
                } else {
                    next.push(p);
                }
            }
            remaining = next;
            if remaining.is_empty() || remaining.len() == before {
                break;
            }
        }
    }
    for p in &remaining {
        let missing: Vec<&String> = p.deps.iter().filter(|d| !emitted.contains(*d)).collect();
        let why = if missing.iter().any(|d| !all_ids.contains(*d)) {
            "it refers to a gate that is missing or was skipped"
        } else {
            "its dependencies form a cycle"
        };
        w.warn(format!("gate '{}' skipped: {why}", p.gate.id));
    }

    // one statement about compensation, matching what the import does
    match (&ctx.used_matrix, ctx.fcs_comp) {
        (Some(id), true) => w.warn(format!(
            "gates use two matrices: the file's own (compensation-ref=\"FCS\") and '{id}'. A sample has one matrix in FlowState: '{id}' is assigned, and the gates on the file's matrix are evaluated with it"
        )),
        (None, true) => w.warn(
            "gates use the file's own matrix (compensation-ref=\"FCS\"): each sample keeps its acquisition matrix, as assigned when its FCS file was imported".to_string(),
        ),
        _ => {}
    }
    let compensation = ctx
        .used_matrix
        .as_ref()
        .and_then(|id| ctx.matrices.get(id))
        .map(|m| ImportedComp {
            name: m.id.clone(),
            detectors: m.detectors.clone(),
            values: m.values.clone(),
        });
    let gates = ordered
        .into_iter()
        .map(|gate| ImportedGate {
            path: gate.id.clone(),
            gate,
            owning_group: None,
            expected_count: None,
        })
        .collect();
    let sample = ImportedSample {
        name: "(Gating-ML)".into(),
        sample_id: String::new(),
        uri: None,
        keywords: BTreeMap::new(),
        groups: Vec::new(),
        compensation,
        transforms: ctx.transforms,
        gates,
        expected_total: None,
        counts: BTreeMap::new(),
    };
    Ok(WspImport {
        format: "gating-ml".into(),
        workspace_name: "Gating-ML".into(),
        flowjo_version: None,
        samples: vec![sample],
        groups: Vec::new(),
        warnings: w.list,
        // FlowState's export (it names every gate in fs:name, and marks seconds with fs:timestep)
        time_in_ticks: root
            .descendants()
            .any(|n| n.tag_name().namespace() == Some(FS_NS)),
    })
}
