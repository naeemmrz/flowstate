//! FlowJo `.wsp` (v10) importer.
//!
//! FlowJo stores rectangle/polygon vertices in *raw* (untransformed) units; the transforms live on
//! the sample. Ellipses are stored in a 256 x 256 "display space" that is linear over each axis'
//! transformed range. Both are converted once here into the engine's scale space (see T04, T12).

use std::collections::{BTreeMap, HashMap, HashSet};

use flowstate_gating::{BoolOp, Dim, Gate, Shape};
use flowstate_transform::TransformSpec;
use roxmltree::Node;

use crate::model::{
    ImportedComp, ImportedGate, ImportedGroup, ImportedSample, Warnings, WspError, WspImport,
};
use crate::shapes::{Affine, ellipse_from_axes};
use crate::xmlu::{attr, attr_f64, child, children, elements, local, parse_doc, values};

// ---------------------------------------------------------------------------------------------
// Stage 1: typed parse
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct RawDim {
    name: String,
    min: Option<f64>,
    max: Option<f64>,
}

#[derive(Debug, Clone)]
enum RawGateKind {
    Rect,
    Polygon(Vec<Vec<f64>>),
    Ellipse {
        foci: Vec<Vec<f64>>,
        edge: Vec<Vec<f64>>,
    },
    Unsupported,
}

#[derive(Debug, Clone)]
struct RawGate {
    id: Option<String>,
    kind: RawGateKind,
    events_inside: bool,
    dims: Vec<RawDim>,
}

#[derive(Debug, Clone)]
enum RawNode {
    Gate(RawGate),
    Bool {
        op: BoolOp,
        deps: Vec<String>,
    },
    /// Population element with no usable `<Gate>` (e.g. a stats-only node).
    None,
}

#[derive(Debug, Clone)]
struct RawPop {
    name: String,
    owning_group: Option<String>,
    count: Option<u64>,
    node: RawNode,
    children: Vec<RawPop>,
}

#[derive(Debug, Clone)]
enum RawTransform {
    Linear {
        min: f64,
        max: f64,
    },
    Log {
        offset: f64,
        decades: f64,
    },
    Logicle {
        t: f64,
        w: f64,
        m: f64,
        a: f64,
    },
    Biex {
        max_range: f64,
        pos: f64,
        neg: f64,
        width: f64,
        length: u32,
    },
    Asinh {
        t: f64,
        m: f64,
        a: f64,
    },
    Other,
}

#[derive(Debug, Clone)]
struct RawComp {
    name: String,
    prefix: String,
    suffix: String,
    detectors: Vec<String>,
    values: Vec<f64>,
}

struct RawSample {
    id: String,
    name: String,
    uri: Option<String>,
    keywords: BTreeMap<String, String>,
    transforms: Vec<(String, RawTransform)>,
    comp: Option<RawComp>,
    count: Option<u64>,
    pops: Vec<RawPop>,
}

fn count_attr(n: Node<'_, '_>) -> Option<u64> {
    attr(n, "count")
        .and_then(|v| v.trim().parse::<i64>().ok())
        .and_then(|v| u64::try_from(v).ok())
}

fn parse_dims(gate_el: Node<'_, '_>) -> Vec<RawDim> {
    children(gate_el, "dimension")
        .filter_map(|d| {
            let name = d
                .children()
                .find(|c| c.is_element() && local(*c) == "fcs-dimension")
                .and_then(|c| attr(c, "name"))?;
            Some(RawDim {
                name: name.to_string(),
                min: attr_f64(d, "min"),
                max: attr_f64(d, "max"),
            })
        })
        .collect()
}

fn parse_vertices(parent: Node<'_, '_>) -> Vec<Vec<f64>> {
    children(parent, "vertex")
        .map(|v| values(v, "coordinate"))
        .collect()
}

fn parse_gate(gate_wrapper: Node<'_, '_>, w: &mut Warnings) -> RawNode {
    let id = attr(gate_wrapper, "id").map(str::to_string);
    let Some(g) = elements(gate_wrapper).next() else {
        return RawNode::None;
    };
    let events_inside = attr(g, "eventsInside")
        .map(|v| v.trim() != "0")
        .unwrap_or(true);
    let dims = parse_dims(g);
    let kind = match local(g) {
        "RectangleGate" => RawGateKind::Rect,
        "PolygonGate" => RawGateKind::Polygon(parse_vertices(g)),
        "EllipsoidGate" | "EllipseGate" => RawGateKind::Ellipse {
            foci: child(g, "foci").map(parse_vertices).unwrap_or_default(),
            edge: child(g, "edge").map(parse_vertices).unwrap_or_default(),
        },
        other => {
            w.once(
                format!("gate-type:{other}"),
                format!("unsupported gate type <{other}>: the gate and everything beneath it was skipped"),
            );
            RawGateKind::Unsupported
        }
    };
    RawNode::Gate(RawGate {
        id,
        kind,
        events_inside,
        dims,
    })
}

fn parse_pops(sub: Node<'_, '_>, w: &mut Warnings) -> Vec<RawPop> {
    let mut out = Vec::new();
    for el in elements(sub) {
        let tag = local(el);
        let owning_group = attr(el, "owningGroup")
            .filter(|g| !g.is_empty())
            .map(str::to_string);
        let name = attr(el, "name").unwrap_or("").to_string();
        let mut pop = RawPop {
            name,
            owning_group,
            count: count_attr(el),
            node: RawNode::None,
            children: Vec::new(),
        };
        match tag {
            "Population" => {
                if let Some(g) = child(el, "Gate") {
                    pop.node = parse_gate(g, w);
                } else {
                    w.once(
                        format!("nogate:{}", pop.name),
                        format!(
                            "population '{}' has no <Gate>; it and its children were skipped",
                            pop.name
                        ),
                    );
                }
            }
            "AndNode" | "OrNode" | "NotNode" => {
                let op = match tag {
                    "AndNode" => BoolOp::And,
                    "OrNode" => BoolOp::Or,
                    _ => BoolOp::Not,
                };
                let deps = child(el, "Dependents")
                    .map(|d| {
                        children(d, "Dependent")
                            .filter_map(|x| attr(x, "name").map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                pop.node = RawNode::Bool { op, deps };
            }
            "Statistic" => continue,
            other => {
                w.once(
                    format!("sub:{other}"),
                    format!("unhandled element <{other}> inside <Subpopulations> was ignored"),
                );
                continue;
            }
        }
        if let Some(s) = child(el, "Subpopulations") {
            pop.children = parse_pops(s, w);
        }
        out.push(pop);
    }
    out
}

fn parse_transforms(el: Node<'_, '_>, w: &mut Warnings) -> Vec<(String, RawTransform)> {
    let mut out = Vec::new();
    for t in elements(el) {
        let kind = local(t);
        let Some(param) = t
            .children()
            .find(|c| c.is_element() && local(*c) == "parameter")
            .and_then(|c| attr(c, "name"))
        else {
            continue;
        };
        let f = |k: &str, d: f64| attr_f64(t, k).unwrap_or(d);
        let rt = match kind {
            "linear" => RawTransform::Linear {
                min: f("minRange", 0.0),
                max: f("maxRange", 262_144.0),
            },
            "log" => RawTransform::Log {
                offset: f("offset", 1.0),
                decades: f("decades", 4.0),
            },
            "logicle" => RawTransform::Logicle {
                t: f("T", 262_144.0),
                w: f("W", 0.5),
                m: f("M", 4.5),
                a: f("A", 0.0),
            },
            "biex" => RawTransform::Biex {
                max_range: f("maxRange", 262_144.0),
                pos: f("pos", 4.418_54),
                neg: f("neg", 0.0),
                width: f("width", -10.0),
                length: attr_f64(t, "length").map_or(4096, |l| l as u32),
            },
            "asinh" | "fasinh" => RawTransform::Asinh {
                t: f("T", 262_144.0),
                m: f("M", 4.0),
                a: f("A", 0.0),
            },
            other => {
                w.once(
                    format!("xform:{other}"),
                    format!("transform <{other}> is not supported; affected parameters fall back to linear"),
                );
                RawTransform::Other
            }
        };
        out.push((param.to_string(), rt));
    }
    out
}

/// More detectors than this is not a spillover matrix (and n × n values would not fit in memory).
const MAX_DETECTORS: usize = 4096;

fn parse_comp(m: Node<'_, '_>, w: &mut Warnings) -> Option<RawComp> {
    let name = attr(m, "name").unwrap_or("compensation").to_string();
    if attr(m, "spectral").is_some_and(|s| s.trim() == "1") {
        w.once(
            format!("spectral:{name}"),
            format!("spectral matrix '{name}' skipped: unmixing is not part of this import"),
        );
        return None;
    }
    let detectors: Vec<String> = child(m, "parameters")
        .map(|p| {
            children(p, "parameter")
                .filter_map(|x| attr(x, "name").map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let n = detectors.len();
    if n == 0 {
        return None;
    }
    if n > MAX_DETECTORS {
        w.once(
            format!("compsize:{name}"),
            format!(
                "matrix '{name}' names {n} detectors, more than any instrument has; matrix skipped"
            ),
        );
        return None;
    }
    let mut values = vec![0.0f64; n * n];
    let mut rows = 0usize;
    for sp in children(m, "spillover") {
        let Some(row) = attr(sp, "parameter").and_then(|p| detectors.iter().position(|d| d == p))
        else {
            w.once(
                format!("comprow:{name}"),
                format!(
                    "matrix '{name}': a spillover row names an unknown detector; matrix skipped"
                ),
            );
            return None;
        };
        rows += 1;
        for c in children(sp, "coefficient") {
            let col = attr(c, "parameter").and_then(|p| detectors.iter().position(|d| d == p));
            let v = attr_f64(c, "value");
            if let (Some(col), Some(v)) = (col, v) {
                values[row * n + col] = v;
            }
        }
    }
    if rows != n {
        w.once(
            format!("compshape:{name}"),
            format!("matrix '{name}' is not square ({rows} rows, {n} detectors); skipped"),
        );
        return None;
    }
    Some(RawComp {
        name,
        prefix: attr(m, "prefix").unwrap_or("").to_string(),
        suffix: attr(m, "suffix").unwrap_or("").to_string(),
        detectors,
        values,
    })
}

fn parse_sample(s: Node<'_, '_>, w: &mut Warnings) -> Option<RawSample> {
    let ds = child(s, "DataSet");
    let node = child(s, "SampleNode")?;
    let id = attr(node, "sampleID")
        .or_else(|| ds.and_then(|d| attr(d, "sampleID")))
        .unwrap_or("")
        .to_string();
    let keywords = child(s, "Keywords")
        .map(|k| {
            children(k, "Keyword")
                .filter_map(|x| {
                    Some((
                        attr(x, "name")?.to_string(),
                        attr(x, "value").unwrap_or("").to_string(),
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    let transforms = child(s, "Transformations")
        .map(|t| parse_transforms(t, w))
        .unwrap_or_default();
    let comp = children(s, "spilloverMatrix")
        .next()
        .and_then(|m| parse_comp(m, w));
    let pops = child(node, "Subpopulations")
        .map(|p| parse_pops(p, w))
        .unwrap_or_default();
    Some(RawSample {
        id,
        name: attr(node, "name").unwrap_or("sample").to_string(),
        uri: ds.and_then(|d| attr(d, "uri")).map(str::to_string),
        keywords,
        transforms,
        comp,
        count: count_attr(node),
        pops,
    })
}

// ---------------------------------------------------------------------------------------------
// Stage 2: quirk resolution
// ---------------------------------------------------------------------------------------------

/// Engine transform plus the map from FlowJo's [0,1] display fraction to the engine scale.
struct Axis {
    spec: TransformSpec,
    frac: Affine,
}

fn axis_for(param: &str, raw: Option<&RawTransform>, w: &mut Warnings) -> Axis {
    let lin = Axis {
        spec: TransformSpec::Linear,
        frac: Affine::IDENTITY,
    };
    let Some(raw) = raw else { return lin };
    let ln10 = std::f64::consts::LN_10;
    let (spec, frac) = match raw {
        RawTransform::Linear { min, max } => (
            TransformSpec::Linear,
            Affine {
                a: max - min,
                b: *min,
            },
        ),
        RawTransform::Log { offset, decades } => (
            TransformSpec::Log {
                decades: *decades,
                top: offset * libm::pow(10.0, *decades),
            },
            Affine::IDENTITY,
        ),
        RawTransform::Logicle { t, w: ww, m, a } => (
            TransformSpec::Logicle {
                t: *t,
                w: *ww,
                m: *m,
                a: *a,
            },
            Affine::IDENTITY,
        ),
        RawTransform::Biex {
            max_range,
            pos,
            neg,
            width,
            length,
        } => (
            TransformSpec::Biex {
                max_range: *max_range,
                positive: *pos,
                negative: *neg,
                width: *width,
                length: *length,
            },
            Affine::IDENTITY,
        ),
        RawTransform::Asinh { t, m, a } => (
            TransformSpec::Asinh {
                cofactor: t / libm::sinh(m * ln10),
            },
            Affine {
                a: (m + a) * ln10,
                b: -a * ln10,
            },
        ),
        RawTransform::Other => return lin,
    };
    if let Err(e) = spec.compile() {
        w.once(
            format!("badxform:{param}"),
            format!("transform for '{param}' is invalid ({e}); the parameter falls back to linear"),
        );
        return lin;
    }
    Axis { spec, frac }
}

struct SampleCtx {
    axes: HashMap<String, Axis>,
    comp: Option<RawComp>,
    timestep: Option<f64>,
}

struct DimInfo<'a> {
    param: String,
    axis: &'a Axis,
    time_div: Option<f64>,
}

impl DimInfo<'_> {
    fn raw_to_scale(&self, v: f64) -> f64 {
        let raw = self.time_div.map_or(v, |d| v / d);
        self.axis.spec.apply(raw)
    }
    fn dim(&self) -> Dim<TransformSpec> {
        Dim {
            param: self.param.clone(),
            transform: self.axis.spec.clone(),
        }
    }
}

impl SampleCtx {
    fn resolve<'a>(&'a self, name: &str, w: &mut Warnings) -> Option<DimInfo<'a>> {
        let mut param = name.to_string();
        if let Some(c) = &self.comp {
            let stripped = name
                .strip_prefix(c.prefix.as_str())
                .and_then(|s| s.strip_suffix(c.suffix.as_str()));
            match stripped {
                Some(base) if c.detectors.iter().any(|d| d == base) => param = base.to_string(),
                _ => {
                    if (!c.prefix.is_empty() || !c.suffix.is_empty())
                        && c.detectors.iter().any(|d| d == name)
                    {
                        w.once(
                            format!("uncomp:{name}"),
                            format!(
                                "a gate uses the uncompensated channel '{name}'; the engine applies compensation to detector columns in place, so that gate sees compensated values"
                            ),
                        );
                    }
                }
            }
        }
        let axis = self.axes.get(&param).or_else(|| self.axes.get(name));
        static LINEAR: std::sync::OnceLock<Axis> = std::sync::OnceLock::new();
        let axis = axis.unwrap_or_else(|| {
            LINEAR.get_or_init(|| Axis {
                spec: TransformSpec::Linear,
                frac: Affine::IDENTITY,
            })
        });
        let time_div = if param.eq_ignore_ascii_case("time") {
            self.timestep.inspect(|_| {
                w.once(
                    "timestep",
                    "gates on Time were converted from seconds to raw ticks using $TIMESTEP"
                        .to_string(),
                );
            })
        } else {
            None
        };
        Some(DimInfo {
            param,
            axis,
            time_div,
        })
    }
}

struct Flat<'a> {
    pop: &'a RawPop,
    id: String,
    path: String,
    parent: Option<usize>,
}

fn flatten<'a>(
    pops: &'a [RawPop],
    parent: Option<usize>,
    prefix: &str,
    used: &mut HashSet<String>,
    next_k: &mut HashMap<String, usize>,
    out: &mut Vec<Flat<'a>>,
) {
    for p in pops {
        let path = if prefix.is_empty() {
            p.name.clone()
        } else {
            format!("{prefix}/{}", p.name)
        };
        let base = match &p.node {
            RawNode::Gate(g) => g.id.clone().unwrap_or_else(|| format!("pop:{path}")),
            _ => format!("bool:{path}"),
        };
        // a repeated id gets #2, #3 ...; the next number to try is remembered per id, so a file
        // that repeats one id thousands of times is not probed from 2 each time
        let mut id = base.clone();
        while !used.insert(id.clone()) {
            let k = next_k.entry(base.clone()).or_insert(2);
            id = format!("{base}#{k}");
            *k += 1;
        }
        let idx = out.len();
        out.push(Flat {
            pop: p,
            id,
            path: path.clone(),
            parent,
        });
        flatten(&p.children, Some(idx), &path, used, next_k, out);
    }
}

fn shape_for(
    g: &RawGate,
    ctx: &SampleCtx,
    gate_name: &str,
    w: &mut Warnings,
) -> Option<(Vec<Dim<TransformSpec>>, Shape)> {
    let mut infos = Vec::new();
    for d in &g.dims {
        infos.push(ctx.resolve(&d.name, w)?);
    }
    let dims: Vec<Dim<TransformSpec>> = infos.iter().map(DimInfo::dim).collect();
    let bad = |w: &mut Warnings, why: &str| {
        w.warn(format!("gate '{gate_name}' skipped: {why}"));
        None
    };
    match &g.kind {
        RawGateKind::Rect => match g.dims.as_slice() {
            [dx] => {
                let ix = &infos[0];
                Some((
                    dims,
                    Shape::Range {
                        x: [
                            dx.min.map(|v| ix.raw_to_scale(v)),
                            dx.max.map(|v| ix.raw_to_scale(v)),
                        ],
                    },
                ))
            }
            [dx, dy] => {
                let (ix, iy) = (&infos[0], &infos[1]);
                Some((
                    dims,
                    Shape::Rect {
                        x: [
                            dx.min.map(|v| ix.raw_to_scale(v)),
                            dx.max.map(|v| ix.raw_to_scale(v)),
                        ],
                        y: [
                            dy.min.map(|v| iy.raw_to_scale(v)),
                            dy.max.map(|v| iy.raw_to_scale(v)),
                        ],
                    },
                ))
            }
            _ => bad(w, "rectangle gates need one or two dimensions"),
        },
        RawGateKind::Polygon(vs) => {
            if infos.len() != 2 {
                return bad(w, "polygon gates need two dimensions");
            }
            let mut pts = Vec::with_capacity(vs.len());
            for v in vs {
                let [x, y] = v.as_slice() else {
                    return bad(w, "polygon vertex without two coordinates");
                };
                pts.push([infos[0].raw_to_scale(*x), infos[1].raw_to_scale(*y)]);
            }
            if pts.len() < 3 {
                return bad(w, "polygon has fewer than three vertices");
            }
            Some((dims, Shape::Polygon { points: pts }))
        }
        RawGateKind::Ellipse { foci, edge } => {
            if infos.len() != 2 {
                return bad(w, "ellipse gates need two dimensions");
            }
            let shape = ellipse_shape(foci, edge, &infos[0], &infos[1]);
            match shape {
                Some(s) => Some((dims, s)),
                None => bad(
                    w,
                    "could not derive the ellipse from its foci and edge points",
                ),
            }
        }
        RawGateKind::Unsupported => None,
    }
}

/// FlowJo ellipse: two foci and four edge points in 256x256 display space (T12). Mirrors the
/// derivation used by FlowKit, which is validated against FlowJo output: the foci give centre and
/// orientation, the edge points give the semi-axis length, and the other semi-axis follows from
/// the focal distance because FlowJo's second edge pair is unreliable.
fn ellipse_shape(
    foci: &[Vec<f64>],
    edge: &[Vec<f64>],
    ix: &DimInfo<'_>,
    iy: &DimInfo<'_>,
) -> Option<Shape> {
    let pt = |v: &Vec<f64>| -> Option<[f64; 2]> {
        match v.as_slice() {
            [x, y] => Some([x / 256.0, y / 256.0]),
            _ => None,
        }
    };
    let f: Vec<[f64; 2]> = foci.iter().map(pt).collect::<Option<_>>()?;
    let e: Vec<[f64; 2]> = edge.iter().map(pt).collect::<Option<_>>()?;
    if f.len() < 2 || e.len() < 4 {
        return None;
    }
    let c = [(f[0][0] + f[1][0]) / 2.0, (f[0][1] + f[1][1]) / 2.0];
    let (dx, dy) = (f[1][0] - f[0][0], f[1][1] - f[0][1]);
    let focal = libm::hypot(dx, dy) / 2.0; // distance centre -> focus
    let theta = if focal < 1e-12 {
        0.0
    } else {
        libm::atan2(dy, dx)
    };
    let (s, co) = libm::sincos(theta);
    // Express an edge point in the foci frame (x along the focal line).
    let rot = |p: [f64; 2]| -> [f64; 2] {
        let (x, y) = (p[0] - c[0], p[1] - c[1]);
        [x * co + y * s, -x * s + y * co]
    };
    let (rv1, rv3) = (rot(e[0]), rot(e[2]));
    let (a1, a3) = ((rv1[0].abs(), rv1[1].abs()), (rv3[0].abs(), rv3[1].abs()));
    let pos = |a: (f64, f64)| usize::from(a.1 > a.0);
    let (p1, p3) = (pos(a1), pos(a3));
    let (m1, m3) = (a1.0.max(a1.1), a3.0.max(a3.1));
    let (along, across);
    if focal < 1e-12 {
        // Circle: both foci coincide.
        let r = m1.max(m3);
        along = r;
        across = r;
    } else {
        if p1 == p3 {
            return None;
        }
        let a = m1.max(m3);
        let b = (a * a - focal * focal).abs().sqrt();
        if p1 == 0 {
            along = a;
            across = b;
        } else {
            along = b;
            across = a;
        }
    }
    ellipse_from_axes(c, along, across, theta, ix.axis.frac, iy.axis.frac)
}

// ---------------------------------------------------------------------------------------------
// Stage 3: emit
// ---------------------------------------------------------------------------------------------

fn convert_sample(raw: &RawSample, groups: Vec<String>, w: &mut Warnings) -> ImportedSample {
    let mut axes = HashMap::new();
    let mut transforms = BTreeMap::new();
    for (param, rt) in &raw.transforms {
        if matches!(rt, RawTransform::Other) {
            continue;
        }
        let ax = axis_for(param, Some(rt), w);
        transforms.insert(param.clone(), ax.spec.clone());
        axes.insert(param.clone(), ax);
    }
    let timestep = raw
        .keywords
        .get("$TIMESTEP")
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|v| *v > 0.0);
    let ctx = SampleCtx {
        axes,
        comp: raw.comp.clone(),
        timestep,
    };

    let mut used = HashSet::new();
    let mut flat = Vec::new();
    flatten(
        &raw.pops,
        None,
        "",
        &mut used,
        &mut HashMap::new(),
        &mut flat,
    );
    let path_to_id: HashMap<&str, &str> = flat
        .iter()
        .map(|f| (f.path.as_str(), f.id.as_str()))
        .collect();

    let mut skipped = vec![false; flat.len()];
    let mut gates: Vec<ImportedGate> = Vec::new();
    let mut counts = BTreeMap::new();

    for (i, f) in flat.iter().enumerate() {
        if f.parent.is_some_and(|p| skipped[p]) {
            skipped[i] = true;
            continue;
        }
        let parent_id = f.parent.map(|p| flat[p].id.clone());
        let owning = f.pop.owning_group.clone();
        let mut push = |gate: Gate<TransformSpec>, count: Option<u64>| {
            if let Some(c) = count {
                counts.insert(gate.id.clone(), c);
            }
            gates.push(ImportedGate {
                gate,
                path: f.path.clone(),
                owning_group: owning.clone(),
                expected_count: count,
            });
        };
        match &f.pop.node {
            RawNode::Gate(g) => {
                let Some((dims, shape)) = shape_for(g, &ctx, &f.path, w) else {
                    skipped[i] = true;
                    continue;
                };
                if g.events_inside {
                    push(
                        Gate {
                            id: f.id.clone(),
                            name: f.pop.name.clone(),
                            parent: parent_id,
                            dims,
                            shape,
                        },
                        f.pop.count,
                    );
                } else {
                    let inner = format!("{}.in", f.id);
                    push(
                        Gate {
                            id: inner.clone(),
                            name: format!("{} (inside)", f.pop.name),
                            parent: parent_id.clone(),
                            dims,
                            shape,
                        },
                        None,
                    );
                    push(
                        Gate {
                            id: f.id.clone(),
                            name: f.pop.name.clone(),
                            parent: parent_id,
                            dims: Vec::new(),
                            shape: Shape::Boolean {
                                op: BoolOp::Not,
                                operands: vec![inner],
                                negate: Vec::new(),
                            },
                        },
                        f.pop.count,
                    );
                }
            }
            RawNode::Bool { op, deps } => {
                let mut operands = Vec::new();
                for d in deps {
                    match path_to_id.get(d.as_str()) {
                        Some(id) => operands.push((*id).to_string()),
                        None => {
                            w.warn(format!(
                                "boolean population '{}' skipped: it refers to unknown population '{d}'",
                                f.path
                            ));
                            skipped[i] = true;
                            break;
                        }
                    }
                }
                if skipped[i] {
                    continue;
                }
                if operands.is_empty() {
                    w.warn(format!(
                        "boolean population '{}' has no dependents; skipped",
                        f.path
                    ));
                    skipped[i] = true;
                    continue;
                }
                // NOT of several populations is "none of them": fold into one expression.
                let shape = if *op == BoolOp::Not && operands.len() > 1 {
                    Shape::Boolean {
                        op: BoolOp::And,
                        negate: vec![true; operands.len()],
                        operands,
                    }
                } else {
                    Shape::Boolean {
                        op: *op,
                        operands,
                        negate: Vec::new(),
                    }
                };
                push(
                    Gate {
                        id: f.id.clone(),
                        name: f.pop.name.clone(),
                        parent: parent_id,
                        dims: Vec::new(),
                        shape,
                    },
                    f.pop.count,
                );
            }
            RawNode::None => {
                skipped[i] = true;
            }
        }
    }

    let compensation = raw.comp.as_ref().map(|c| ImportedComp {
        name: c.name.clone(),
        detectors: c.detectors.clone(),
        values: c.values.clone(),
    });
    ImportedSample {
        name: raw.name.clone(),
        sample_id: raw.id.clone(),
        uri: raw.uri.clone(),
        keywords: raw.keywords.clone(),
        groups,
        compensation,
        transforms,
        gates,
        expected_total: raw.count,
        counts,
    }
}

/// Every coordinate of a shape is a finite number (open rectangle ends are `None`, not infinite).
fn shape_finite(s: &Shape) -> bool {
    let ok = |v: &f64| v.is_finite();
    match s {
        Shape::Rect { x, y } => x.iter().chain(y).flatten().all(ok),
        Shape::Range { x } => x.iter().flatten().all(ok),
        Shape::Polygon { points } => points.iter().flatten().all(ok),
        Shape::Ellipse {
            cx,
            cy,
            a,
            b,
            angle,
        } => [cx, cy, a, b, angle].into_iter().all(ok),
        Shape::Boolean { .. } => true,
    }
}

/// Import a FlowJo v10 workspace (`.wsp` XML text).
pub fn import_wsp(xml: &str) -> Result<WspImport, WspError> {
    let doc = parse_doc(xml)?;
    let root = doc.root_element();
    if local(root) != "Workspace" {
        return Err(WspError::WrongRoot {
            expected: "FlowJo workspace",
            found: local(root).to_string(),
        });
    }
    let mut w = Warnings::default();
    // Handled elsewhere, or window/UI state with nothing to import.
    const KNOWN: &[&str] = &[
        "WindowPosition",
        "TextTraits",
        "Columns",
        "Matrices",
        "Cytometers",
        "Groups",
        "SampleList",
        "Scripts",
        "Experiment",
        "experiment",
        "Exports",
        "SOPS",
        "NA",
        "weights",
    ];
    for el in elements(root) {
        let t = local(el);
        if KNOWN.contains(&t) {
            continue;
        }
        let msg = match t {
            "LayoutEditor" | "Layouts" => "layout pages are not imported yet".to_string(),
            "TableEditor" | "Tables" => "table definitions are not imported yet".to_string(),
            _ => format!("unhandled workspace element <{t}> was ignored"),
        };
        w.once(format!("top:{t}"), msg);
    }

    // Groups: name -> sample ids.
    let mut group_members: Vec<(String, Vec<String>)> = Vec::new();
    if let Some(gs) = child(root, "Groups") {
        for gn in children(gs, "GroupNode") {
            let name = attr(gn, "name").unwrap_or("").to_string();
            let ids: Vec<String> = child(gn, "Group")
                .and_then(|g| child(g, "SampleRefs"))
                .map(|r| {
                    children(r, "SampleRef")
                        .filter_map(|s| attr(s, "sampleID").map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            group_members.push((name, ids));
        }
    }

    let mut raw_samples = Vec::new();
    if let Some(list) = child(root, "SampleList") {
        for s in children(list, "Sample") {
            match parse_sample(s, &mut w) {
                Some(rs) => raw_samples.push(rs),
                None => w.warn("a <Sample> without <SampleNode> was skipped".to_string()),
            }
        }
    }

    let mut samples = Vec::new();
    for rs in &raw_samples {
        let gnames: Vec<String> = group_members
            .iter()
            .filter(|(_, ids)| ids.contains(&rs.id))
            .map(|(n, _)| n.clone())
            .collect();
        samples.push(convert_sample(rs, gnames, &mut w));
    }

    let by_id: HashMap<&str, &str> = raw_samples
        .iter()
        .map(|s| (s.id.as_str(), s.name.as_str()))
        .collect();
    let groups = group_members
        .iter()
        .filter_map(|(name, ids)| {
            let names: Vec<String> = ids
                .iter()
                .filter_map(|i| by_id.get(i.as_str()).map(|n| (*n).to_string()))
                .collect();
            (!names.is_empty()).then(|| ImportedGroup {
                name: name.clone(),
                samples: names,
            })
        })
        .collect();

    if raw_samples.is_empty() {
        w.warn("this workspace contains no samples: there is nothing to import");
    }
    for s in &samples {
        for g in &s.gates {
            if !shape_finite(&g.gate.shape) {
                w.once(
                    format!("inf:{}", g.path),
                    format!(
                        "gate {} has infinite or missing coordinates in the workspace; check it after the import",
                        g.path
                    ),
                );
            }
        }
    }

    let workspace_name = attr(root, "nonAutoSaveFileName")
        .and_then(|p| p.rsplit(['/', '\\']).next())
        .map(|f| f.trim_end_matches(".wsp").to_string())
        .filter(|f| !f.is_empty())
        .unwrap_or_else(|| "FlowJo workspace".to_string());

    Ok(WspImport {
        format: "flowjo-wsp".into(),
        workspace_name,
        flowjo_version: attr(root, "flowJoVersion").map(str::to_string),
        samples,
        groups,
        warnings: w.list,
        time_in_ticks: true,
    })
}
