//! JSON-over-bytes dispatcher: the one entry point every transport calls.
//! Wire format is specified in `docs/engineering/engine-api.md`.

use std::collections::HashMap;
use std::sync::Arc;

use flowstate_compensation::{CompSpec, Control};
use flowstate_fcs::{Dataset, ParamKind, ParamMeta};
use flowstate_frame::bitset::Bitset;
use flowstate_frame::{ColumnMeta, EventFrame};
use flowstate_gating::{Dim, DimSource, Gate};
use flowstate_transform::TransformSpec;
use serde::{Deserialize, Serialize, de::DeserializeOwned};

pub(crate) type GateT = Gate<TransformSpec>;
pub(crate) type DimT = Dim<TransformSpec>;

#[derive(Debug, Clone, thiserror::Error)]
#[error("{message}")]
pub struct RpcError {
    pub code: String,
    pub message: String,
}

impl RpcError {
    pub(crate) fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

pub struct RpcOut {
    pub json: String,
    pub bin: Vec<u8>,
}

impl RpcOut {
    pub(crate) fn json<T: Serialize>(v: &T) -> Result<Self, RpcError> {
        Ok(Self {
            json: serde_json::to_string(v)
                .map_err(|e| RpcError::new("serialize", e.to_string()))?,
            bin: Vec::new(),
        })
    }
    pub(crate) fn with_bin<T: Serialize>(v: &T, bin: Vec<u8>) -> Result<Self, RpcError> {
        let mut o = Self::json(v)?;
        o.bin = bin;
        Ok(o)
    }
}

pub(crate) fn parse<T: DeserializeOwned>(json: &str) -> Result<T, RpcError> {
    let s = if json.trim().is_empty() { "{}" } else { json };
    serde_json::from_str(s).map_err(|e| RpcError::new("bad_request", e.to_string()))
}

fn f32_bytes(v: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(v.len() * 4);
    for x in v {
        out.extend_from_slice(&x.to_le_bytes());
    }
    out
}

/// A sample's compensation, ready to apply: compensated column `j` is the sum over detectors `i`
/// of `inv[i * n + j]` times raw column `idx[i]`.
pub(crate) struct CompPlan {
    inv: Vec<f64>,
    idx: Vec<usize>,
    names: Vec<String>,
}

impl CompPlan {
    pub(crate) fn is_empty(&self) -> bool {
        self.names.is_empty()
    }
}

/// Check a matrix against the frame and invert it (no column is computed yet).
pub(crate) fn comp_plan(
    frame: &EventFrame,
    spec: &CompSpec,
) -> Result<CompPlan, flowstate_compensation::CompError> {
    let inv = spec.invert()?;
    let mut idx = Vec::with_capacity(spec.n());
    for d in &spec.detectors {
        idx.push(
            frame
                .column_index(d)
                .ok_or_else(|| flowstate_compensation::CompError::MissingDetector(d.clone()))?,
        );
    }
    Ok(CompPlan {
        inv,
        idx,
        names: spec.detectors.clone(),
    })
}

/// One compensated column (same arithmetic as `flowstate_compensation::apply`).
fn comp_compute(frame: &EventFrame, plan: &CompPlan, j: usize) -> Vec<f32> {
    let n = plan.idx.len();
    let mut acc = vec![0.0f64; frame.n_events()];
    for (i, &col) in plan.idx.iter().enumerate() {
        let w = plan.inv[i * n + j];
        if w == 0.0 {
            continue;
        }
        let data = &frame.columns()[col].data;
        for (a, v) in acc.iter_mut().zip(data.iter()) {
            *a += w * f64::from(*v);
        }
    }
    acc.into_iter().map(|v| v as f32).collect()
}

/// Compensated values of `param`, computed on first use and cached (None: not a compensated
/// detector). Only the columns in use are held, not a second copy of every detector.
pub(crate) fn comp_column(
    data: &Dataset,
    caches: &mut Caches,
    param: &str,
) -> Option<Arc<Vec<f32>>> {
    if let Some(c) = caches.comp.get(param) {
        return Some(c.clone());
    }
    let plan = caches.comp_plan.as_ref()?;
    let j = plan.names.iter().position(|d| d == param)?;
    let col = Arc::new(comp_compute(&data.frame, plan, j));
    // up to half a copy of the event data; beyond that, start over
    if cached_bytes(caches.comp.values()) + col.len() * 4 > cache_budget(data) * 2 {
        caches.comp.clear();
    }
    caches.comp.insert(param.to_string(), col.clone());
    Some(col)
}

#[derive(Default)]
pub(crate) struct Caches {
    /// compensated detector columns (raw linear space) computed so far, by `$PnN`
    pub(crate) comp: HashMap<String, Arc<Vec<f32>>>,
    /// how to compute them (none: the sample is not compensated)
    pub(crate) comp_plan: Option<CompPlan>,
    raw: HashMap<String, Arc<Vec<f32>>>,
    scale: HashMap<(String, String), Arc<Vec<f32>>>,
    /// last evaluated gate sets keyed by the gates' JSON
    sets: Vec<(String, Arc<HashMap<String, Bitset>>)>,
    /// original columns saved before an in-place correction (bead normalisation)
    pub(crate) backups: HashMap<String, Vec<f32>>,
    /// during gate evaluation a missing parameter reads as all-NaN (no event inside) instead of failing the whole call
    lenient: bool,
}

pub(crate) struct Sample {
    pub(crate) name: String,
    pub(crate) data: Dataset,
    pub(crate) comp: Option<CompSpec>,
    pub(crate) caches: Caches,
}

pub(crate) struct Source<'a> {
    pub(crate) data: &'a Dataset,
    pub(crate) caches: &'a mut Caches,
}

impl Caches {
    /// Drop the copies of columns (raw and transformed), keeping the rest.
    pub(crate) fn clear_columns(&mut self) {
        self.raw.clear();
        self.scale.clear();
    }
    /// Invalidate everything keyed on column contents (after derived columns change).
    pub(crate) fn clear_derived(&mut self) {
        self.raw.clear();
        self.scale.clear();
        self.sets.clear();
    }
}

impl Source<'_> {
    fn linear(&mut self, param: &str) -> Result<Arc<Vec<f32>>, String> {
        if let Some(c) = comp_column(self.data, self.caches, param) {
            return Ok(c);
        }
        if let Some(c) = self.caches.raw.get(param) {
            return Ok(c.clone());
        }
        let Some(col) = self.data.frame.column_by_name(param) else {
            if self.caches.lenient {
                return Ok(Arc::new(vec![f32::NAN; self.data.frame.n_events()]));
            }
            return Err(format!("unknown parameter {param:?}"));
        };
        let a = Arc::new(col.data.clone());
        let budget = cache_budget(self.data);
        if cached_bytes(self.caches.raw.values()) + a.len() * 4 > budget {
            self.caches.raw.clear();
        }
        self.caches.raw.insert(param.to_string(), a.clone());
        Ok(a)
    }
}

/// Bytes the raw-copy and transformed-column caches may each hold for a sample: a quarter of its
/// event data (at least 64 MB), so caches never grow to a second copy of a large file.
fn cache_budget(data: &Dataset) -> usize {
    let f = &data.frame;
    (f.n_events().saturating_mul(f.n_columns())).max(64 << 20)
}

fn cached_bytes<'a>(v: impl Iterator<Item = &'a Arc<Vec<f32>>>) -> usize {
    v.map(|c| c.len() * 4).sum()
}

impl DimSource<TransformSpec> for Source<'_> {
    fn n_events(&self) -> usize {
        self.data.frame.n_events()
    }
    fn column(&mut self, dim: &DimT) -> Result<Arc<Vec<f32>>, String> {
        let key = (dim.param.clone(), dim.transform.canonical());
        if let Some(c) = self.caches.scale.get(&key) {
            return Ok(c.clone());
        }
        let lin = self.linear(&dim.param)?;
        let out = if matches!(dim.transform, TransformSpec::Linear) {
            lin
        } else {
            let t = dim.transform.compile().map_err(|e| e.to_string())?;
            let mut dst = vec![0f32; lin.len()];
            t.apply_slice(&lin, &mut dst);
            Arc::new(dst)
        };
        if self.caches.scale.len() > 64
            || cached_bytes(self.caches.scale.values()) + out.len() * 4 > cache_budget(self.data)
        {
            self.caches.scale.clear();
        }
        self.caches.scale.insert(key, out.clone());
        Ok(out)
    }
}

#[derive(Default)]
pub struct Session {
    pub(crate) samples: HashMap<String, Sample>,
    next: u64,
    /// analysis runs prepared for an off-engine fit, by token
    pub(crate) jobs: HashMap<u64, crate::runjob::Pending>,
    pub(crate) job_seq: u64,
    /// files being streamed in (`load_fcs_begin` .. `load_fcs_end`), by token
    loads: HashMap<String, flowstate_fcs::Decoder>,
}

#[derive(Serialize)]
pub(crate) struct ParamInfo {
    index: usize,
    name: String,
    stain: Option<String>,
    range: f64,
    kind: ParamKind,
    min: f64,
    max: f64,
    p01: f64,
    p99: f64,
    log_decoded: bool,
}

#[derive(Serialize)]
struct SampleInfo {
    id: String,
    name: String,
    n_events: usize,
    params: Vec<ParamInfo>,
    keywords: HashMap<String, String>,
    spillover: Option<CompSpec>,
    version: String,
    /// Reader notes worth showing (NaN/Inf channels, renamed duplicates, keyword disagreements).
    warnings: Vec<String>,
}

#[derive(Deserialize)]
struct LoadReq {
    name: String,
}
#[derive(Deserialize)]
struct LoadBeginReq {
    /// Size of the whole file; the binary payload is its start (HEADER and TEXT at least).
    size: usize,
    /// Keep every `every`-th event only (a subsample of a file too large to hold).
    #[serde(default)]
    every: Option<usize>,
}
#[derive(Deserialize)]
struct LoadTokenReq {
    token: String,
    #[serde(default)]
    name: String,
}
#[derive(Deserialize)]
struct SampleReq {
    sample: String,
}
#[derive(Deserialize)]
struct SetCompReq {
    sample: String,
    comp: Option<CompSpec>,
}
#[derive(Deserialize)]
struct EvalReq {
    sample: String,
    gates: Vec<GateT>,
}
#[derive(Deserialize)]
struct Hist2dReq {
    sample: String,
    x: DimT,
    y: DimT,
    x_range: [f64; 2],
    y_range: [f64; 2],
    bins: [usize; 2],
    #[serde(default)]
    gates: Vec<GateT>,
    population: Option<String>,
}
#[derive(Deserialize)]
struct Hist1dReq {
    sample: String,
    x: DimT,
    range: [f64; 2],
    bins: usize,
    #[serde(default)]
    gates: Vec<GateT>,
    population: Option<String>,
}
#[derive(Deserialize)]
struct PointsReq {
    sample: String,
    x: DimT,
    y: DimT,
    #[serde(default)]
    gates: Vec<GateT>,
    population: Option<String>,
    max_points: usize,
    #[serde(default)]
    seed: u64,
}
#[derive(Deserialize)]
struct StatsReq {
    sample: String,
    #[serde(default)]
    gates: Vec<GateT>,
    populations: Vec<Option<String>>,
    params: Vec<DimT>,
    stats: Vec<String>,
    space: String,
}
#[derive(Deserialize)]
struct AxisInfoReq {
    param_range: f64,
    transform: TransformSpec,
}
#[derive(Deserialize)]
struct AxisTicksReq {
    transform: TransformSpec,
    range: [f64; 2],
}
#[derive(Deserialize)]
struct ConvertReq {
    transform: TransformSpec,
    values: Vec<f64>,
    inverse: bool,
}
#[derive(Deserialize)]
struct ExportReq {
    sample: String,
    #[serde(default)]
    gates: Vec<GateT>,
    population: Option<String>,
    format: String,
    compensated: bool,
    /// Name of the exported file, written to `$FIL` (the source name goes to `$ORIGINALFILE`).
    #[serde(default)]
    file_name: Option<String>,
    /// CSV: keep the Time column in raw ticks (default: seconds, using `$TIMESTEP`).
    #[serde(default)]
    time_as_ticks: bool,
}
#[derive(Deserialize)]
struct AutoCompReq {
    controls: Vec<AutoCompControl>,
    unstained: Option<String>,
}
#[derive(Deserialize)]
struct AutoCompControl {
    sample: String,
    detector: String,
}

impl Session {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn call(&mut self, method: &str, json: &str, bin: &[u8]) -> Result<RpcOut, RpcError> {
        match method {
            "hello" => {
                #[derive(Deserialize)]
                struct HelloReq {
                    #[serde(default)]
                    name: String,
                }
                let r: HelloReq = parse(json)?;
                RpcOut::json(&serde_json::json!({ "message": crate::hello(&r.name) }))
            }
            "load_fcs" => self.load_fcs(parse(json)?, bin),
            "load_fcs_begin" => {
                let r: LoadBeginReq = parse(json)?;
                let d = flowstate_fcs::Decoder::begin(bin, r.size)
                    .map_err(|e| RpcError::new("fcs", e.to_string()))?
                    .every(r.every.unwrap_or(1));
                self.next += 1;
                let token = format!("l{}", self.next);
                let (a, b) = d.data_range();
                let n = d.n_kept();
                self.loads.insert(token.clone(), d);
                RpcOut::json(&serde_json::json!({
                    "token": token, "data_begin": a, "data_end": b, "n_events": n
                }))
            }
            "load_fcs_chunk" => {
                let r: LoadTokenReq = parse(json)?;
                let d = self.loads.get_mut(&r.token).ok_or_else(|| {
                    RpcError::new("no_load", format!("load {:?} is not open", r.token))
                })?;
                d.push(bin);
                RpcOut::json(&serde_json::json!({ "decoded": d.decoded() }))
            }
            "load_fcs_end" => {
                let r: LoadTokenReq = parse(json)?;
                let d = self.loads.remove(&r.token).ok_or_else(|| {
                    RpcError::new("no_load", format!("load {:?} is not open", r.token))
                })?;
                let data = d
                    .finish()
                    .map_err(|e| RpcError::new("fcs", e.to_string()))?;
                self.add_sample(r.name, data)
            }
            "load_fcs_abort" => {
                let r: LoadTokenReq = parse(json)?;
                self.loads.remove(&r.token);
                RpcOut::json(&serde_json::json!({}))
            }
            "unload_sample" => {
                let r: SampleReq = parse(json)?;
                self.samples.remove(&r.sample);
                RpcOut::json(&serde_json::json!({}))
            }
            "set_compensation" => self.set_compensation(parse(json)?),
            "evaluate" => self.evaluate(parse(json)?),
            "hist2d" => self.hist2d(parse(json)?),
            "hist1d" => self.hist1d(parse(json)?),
            "points" => self.points(parse(json)?),
            "stats" => self.stats(parse(json)?),
            "axis_info" => {
                let r: AxisInfoReq = parse(json)?;
                r.transform
                    .compile()
                    .map_err(|e| RpcError::new("bad_transform", e.to_string()))?;
                let range = r.transform.default_range(r.param_range);
                let ticks = r.transform.ticks(range[0], range[1]);
                RpcOut::json(
                    &serde_json::json!({ "default_range": range, "ticks": tick_json(&ticks) }),
                )
            }
            "axis_ticks" => {
                let r: AxisTicksReq = parse(json)?;
                let ticks = r.transform.ticks(r.range[0], r.range[1]);
                RpcOut::json(&serde_json::json!({ "ticks": tick_json(&ticks) }))
            }
            "convert" => {
                let r: ConvertReq = parse(json)?;
                let t = r
                    .transform
                    .compile()
                    .map_err(|e| RpcError::new("bad_transform", e.to_string()))?;
                let values: Vec<f64> = r
                    .values
                    .iter()
                    .map(|&v| if r.inverse { t.invert(v) } else { t.apply(v) })
                    .collect();
                RpcOut::json(&serde_json::json!({ "values": values }))
            }
            "export_events" => self.export_events(parse(json)?),
            "auto_comp" => self.auto_comp(parse(json)?),
            "run_analysis" => crate::runjob::run(self, parse(json)?),
            "analysis_prepare" => crate::runjob::prepare(self, parse(json)?),
            "analysis_fit" => crate::runjob::fit_rpc(json, bin, &mut |_| true),
            "analysis_commit" => crate::runjob::commit(self, parse(json)?, bin),
            "analysis_discard" => {
                #[derive(Deserialize)]
                struct TokenReq {
                    token: u64,
                }
                let r: TokenReq = parse(json)?;
                crate::runjob::discard(self, r.token);
                RpcOut::json(&serde_json::json!({}))
            }
            "get_columns" => crate::runjob::get_columns(self, parse(json)?),
            "set_columns" => crate::runjob::set_columns(self, parse(json)?, bin),
            "list_params" => crate::analysis::list_params(self, parse(json)?),
            "run_qc" => crate::analysis::qc(self, parse(json)?),
            "bead_normalize" => crate::analysis::bead_normalize(self, parse(json)?),
            "restore_columns" => crate::analysis::restore_columns(self, parse(json)?),
            "debarcode" => crate::analysis::debarcode(self, parse(json)?),
            "gaussian_filter" => crate::analysis::gaussian_filter(self, parse(json)?),
            "parse_wsp" => crate::analysis::parse_wsp(bin, false),
            "parse_gatingml" => crate::analysis::parse_wsp(bin, true),
            "drop_columns" => crate::analysis::drop_columns(self, parse(json)?),
            other => Err(RpcError::new(
                "unknown_method",
                format!("unknown method {other:?}"),
            )),
        }
    }

    pub(crate) fn sample(&mut self, id: &str) -> Result<&mut Sample, RpcError> {
        self.samples
            .get_mut(id)
            .ok_or_else(|| RpcError::new("no_sample", format!("sample {id:?} is not loaded")))
    }

    fn load_fcs(&mut self, req: LoadReq, bin: &[u8]) -> Result<RpcOut, RpcError> {
        let data = flowstate_fcs::read(bin).map_err(|e| RpcError::new("fcs", e.to_string()))?;
        self.add_sample(req.name, data)
    }

    fn add_sample(&mut self, name: String, data: Dataset) -> Result<RpcOut, RpcError> {
        let params = data
            .params
            .iter()
            .map(|p| param_info(&data, p))
            .collect::<Vec<_>>();
        self.next += 1;
        let id = format!("s{}", self.next);
        let info = SampleInfo {
            id: id.clone(),
            name: name.clone(),
            n_events: data.frame.n_events(),
            params,
            keywords: data
                .keywords
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                // The header version is not a TEXT keyword; FlowJo shows it as FCSversion.
                .chain([("FCSVERSION".to_string(), data.version.clone())])
                .collect(),
            spillover: data
                .spillover
                .as_ref()
                .map(|s| CompSpec::new(s.detectors.clone(), s.values.clone())),
            version: data.version.clone(),
            warnings: data.warnings.clone(),
        };
        self.samples.insert(
            id,
            Sample {
                name,
                data,
                comp: None,
                caches: Caches::default(),
            },
        );
        RpcOut::json(&info)
    }

    fn set_compensation(&mut self, req: SetCompReq) -> Result<RpcOut, RpcError> {
        let s = self.sample(&req.sample)?;
        let mut plan = None;
        if let Some(spec) = &req.comp {
            spec.validate()
                .map_err(|e| RpcError::new("comp", e.to_string()))?;
            let p =
                comp_plan(&s.data.frame, spec).map_err(|e| RpcError::new("comp", e.to_string()))?;
            plan = (!p.is_empty()).then_some(p);
        }
        s.comp = req.comp;
        let backups = std::mem::take(&mut s.caches.backups);
        s.caches = Caches {
            comp_plan: plan,
            backups,
            ..Caches::default()
        };
        RpcOut::json(&serde_json::json!({}))
    }

    /// Evaluate (or fetch from cache) every gate's membership for a sample.
    pub(crate) fn sets(
        s: &mut Sample,
        gates: &[GateT],
    ) -> Result<Arc<HashMap<String, Bitset>>, RpcError> {
        let key =
            serde_json::to_string(gates).map_err(|e| RpcError::new("serialize", e.to_string()))?;
        if let Some((_, v)) = s.caches.sets.iter().find(|(k, _)| *k == key) {
            return Ok(v.clone());
        }
        s.caches.lenient = true;
        let result = {
            let mut src = Source {
                data: &s.data,
                caches: &mut s.caches,
            };
            flowstate_gating::evaluate(gates, &mut src)
        };
        s.caches.lenient = false;
        let result = result.map_err(|e| RpcError::new("gating", e.to_string()))?;
        let arc = Arc::new(result);
        s.caches.sets.push((key, arc.clone()));
        if s.caches.sets.len() > 6 {
            s.caches.sets.remove(0);
        }
        Ok(arc)
    }

    pub(crate) fn mask<'a>(
        sets: &'a HashMap<String, Bitset>,
        population: &Option<String>,
    ) -> Result<Option<&'a Bitset>, RpcError> {
        match population {
            None => Ok(None),
            Some(id) => sets.get(id).map(Some).ok_or_else(|| {
                RpcError::new("no_population", format!("unknown population {id:?}"))
            }),
        }
    }

    fn evaluate(&mut self, req: EvalReq) -> Result<RpcOut, RpcError> {
        let s = self.sample(&req.sample)?;
        let total = s.data.frame.n_events();
        let sets = Self::sets(s, &req.gates)?;
        let counts: HashMap<&str, usize> =
            sets.iter().map(|(k, v)| (k.as_str(), v.count())).collect();
        RpcOut::json(&serde_json::json!({ "total": total, "counts": counts }))
    }

    fn hist2d(&mut self, req: Hist2dReq) -> Result<RpcOut, RpcError> {
        let s = self.sample(&req.sample)?;
        let sets = Self::sets(s, &req.gates)?;
        let mask = Self::mask(&sets, &req.population)?;
        let total = s.data.frame.n_events();
        let (x, y) = {
            let mut src = Source {
                data: &s.data,
                caches: &mut s.caches,
            };
            (
                src.column(&req.x).map_err(|e| RpcError::new("column", e))?,
                src.column(&req.y).map_err(|e| RpcError::new("column", e))?,
            )
        };
        let [nx, ny] = req.bins;
        if nx == 0 || ny == 0 || nx * ny > 16_000_000 {
            return Err(RpcError::new("bad_request", "bins out of range"));
        }
        let h = flowstate_stats::hist2d(
            &x,
            &y,
            mask.map(|m| m.words()),
            req.x_range,
            req.y_range,
            nx,
            ny,
        );
        let max = h.iter().cloned().fold(0f32, f32::max);
        let count = mask.map_or(total, |m| m.count());
        RpcOut::with_bin(
            &serde_json::json!({ "nx": nx, "ny": ny, "max": max, "count": count }),
            f32_bytes(&h),
        )
    }

    fn hist1d(&mut self, req: Hist1dReq) -> Result<RpcOut, RpcError> {
        let s = self.sample(&req.sample)?;
        let sets = Self::sets(s, &req.gates)?;
        let mask = Self::mask(&sets, &req.population)?;
        let total = s.data.frame.n_events();
        let x = {
            let mut src = Source {
                data: &s.data,
                caches: &mut s.caches,
            };
            src.column(&req.x).map_err(|e| RpcError::new("column", e))?
        };
        if req.bins == 0 || req.bins > 1_000_000 {
            return Err(RpcError::new("bad_request", "bins out of range"));
        }
        let h = flowstate_stats::hist1d(&x, mask.map(|m| m.words()), req.range, req.bins);
        let max = h.iter().cloned().fold(0f32, f32::max);
        let count = mask.map_or(total, |m| m.count());
        RpcOut::with_bin(
            &serde_json::json!({ "bins": req.bins, "max": max, "count": count }),
            f32_bytes(&h),
        )
    }

    fn points(&mut self, req: PointsReq) -> Result<RpcOut, RpcError> {
        let s = self.sample(&req.sample)?;
        let sets = Self::sets(s, &req.gates)?;
        let mask = Self::mask(&sets, &req.population)?;
        let (x, y) = {
            let mut src = Source {
                data: &s.data,
                caches: &mut s.caches,
            };
            (
                src.column(&req.x).map_err(|e| RpcError::new("column", e))?,
                src.column(&req.y).map_err(|e| RpcError::new("column", e))?,
            )
        };
        let members: Vec<u32> = match mask {
            Some(m) => m.iter_ones().map(|i| i as u32).collect(),
            None => (0..x.len() as u32).collect(),
        };
        let total = members.len();
        let picked: Vec<u32> = if total <= req.max_points {
            members
        } else {
            flowstate_stats::subsample_indices(total, req.max_points, req.seed)
                .into_iter()
                .filter_map(|i| members.get(i as usize).copied())
                .collect()
        };
        let mut out = Vec::with_capacity(picked.len() * 2);
        for &i in &picked {
            out.push(x[i as usize]);
            out.push(y[i as usize]);
        }
        RpcOut::with_bin(
            &serde_json::json!({ "n": picked.len(), "total": total }),
            f32_bytes(&out),
        )
    }

    fn stats(&mut self, req: StatsReq) -> Result<RpcOut, RpcError> {
        let s = self.sample(&req.sample)?;
        let sets = Self::sets(s, &req.gates)?;
        let n = s.data.frame.n_events();
        let mut cols: Vec<Arc<Vec<f32>>> = Vec::new();
        {
            let mut src = Source {
                data: &s.data,
                caches: &mut s.caches,
            };
            for d in &req.params {
                let col = if req.space == "scale" {
                    src.column(d)
                } else {
                    src.linear(&d.param)
                };
                cols.push(col.map_err(|e| RpcError::new("column", e))?);
            }
        }
        let mut results = serde_json::Map::new();
        for pop in &req.populations {
            let mask = Self::mask(&sets, pop)?;
            let words = mask.map(|m| m.words());
            let count = mask.map_or(n, |m| m.count());
            let mut params = serde_json::Map::new();
            for (d, col) in req.params.iter().zip(&cols) {
                let sm = flowstate_stats::summary(col, words);
                let mut m = serde_json::Map::new();
                for name in &req.stats {
                    let v = stat_value(&sm, name, count);
                    m.insert(
                        name.clone(),
                        v.map_or(serde_json::Value::Null, |x| serde_json::json!(x)),
                    );
                }
                params.insert(d.param.clone(), serde_json::Value::Object(m));
            }
            results.insert(
                pop.clone().unwrap_or_else(|| "__all__".into()),
                serde_json::json!({ "count": count, "params": params }),
            );
        }
        RpcOut::json(&serde_json::json!({ "results": results }))
    }

    fn export_events(&mut self, req: ExportReq) -> Result<RpcOut, RpcError> {
        let s = self.sample(&req.sample)?;
        let sets = Self::sets(s, &req.gates)?;
        let mask = Self::mask(&sets, &req.population)?;
        let idx: Vec<usize> = match mask {
            Some(m) => m.iter_ones().collect(),
            None => (0..s.data.frame.n_events()).collect(),
        };
        // Only columns the engine compensates count; a sample without a matrix exports raw.
        let compensated = req.compensated && s.caches.comp_plan.is_some();
        let mut frame = EventFrame::new(idx.len());
        let (data, caches) = (&s.data, &mut s.caches);
        for c in data.frame.columns() {
            let comp = if compensated {
                comp_column(data, caches, &c.meta.name)
            } else {
                None
            };
            let source: &[f32] = comp.as_deref().map_or(&c.data, |v| v.as_slice());
            let data: Vec<f32> = idx.iter().map(|&i| source[i]).collect();
            frame
                .push_column(
                    ColumnMeta {
                        name: c.meta.name.clone(),
                        stain: c.meta.stain.clone(),
                        range: c.meta.range,
                    },
                    data,
                )
                .map_err(|e| RpcError::new("export", e.to_string()))?;
        }
        let bytes = match req.format.as_str() {
            "fcs" => {
                let kw = export_keywords(
                    &s.data.keywords,
                    &s.name,
                    req.file_name.as_deref(),
                    compensated,
                );
                flowstate_fcs::write_fcs(&frame, &s.data.params, &kw)
            }
            "csv" => {
                // Time in seconds (`$TIMESTEP`, default 0.01 s per tick) unless ticks were asked for.
                let step = s
                    .data
                    .keywords
                    .get("$TIMESTEP")
                    .and_then(|v| v.trim().parse::<f64>().ok())
                    .filter(|v| *v > 0.0)
                    .unwrap_or(0.01);
                let time = s
                    .data
                    .params
                    .iter()
                    .find(|p| p.kind == flowstate_fcs::ParamKind::Time)
                    .map(|p| (p.name.as_str(), step))
                    .filter(|_| !req.time_as_ticks);
                flowstate_fcs::write_csv_with(&frame, time).into_bytes()
            }
            f => {
                return Err(RpcError::new(
                    "bad_request",
                    format!("unknown format {f:?}"),
                ));
            }
        };
        Ok(RpcOut {
            json: "{}".into(),
            bin: bytes,
        })
    }

    fn auto_comp(&mut self, req: AutoCompReq) -> Result<RpcOut, RpcError> {
        let mut controls = Vec::new();
        for c in &req.controls {
            let s = self.samples.get(&c.sample).ok_or_else(|| {
                RpcError::new("no_sample", format!("sample {:?} is not loaded", c.sample))
            })?;
            controls.push((c.detector.clone(), &s.data.frame));
        }
        let unstained = match &req.unstained {
            Some(id) => Some(
                &self
                    .samples
                    .get(id)
                    .ok_or_else(|| {
                        RpcError::new("no_sample", format!("sample {id:?} is not loaded"))
                    })?
                    .data
                    .frame,
            ),
            None => None,
        };
        let ctl: Vec<Control<'_>> = controls
            .iter()
            .map(|(d, f)| Control {
                detector: d,
                frame: f,
            })
            .collect();
        let report = flowstate_compensation::auto_comp_report(&ctl, unstained)
            .map_err(|e| RpcError::new("comp", e.to_string()))?;
        RpcOut::json(&report)
    }
}

/// Keywords of an exported FCS file. Compensated data drop the spillover keywords and carry
/// `FLOWSTATE_COMPENSATED=1`, so a re-import does not compensate them a second time.
fn export_keywords(
    src: &flowstate_fcs::Keywords,
    name: &str,
    file_name: Option<&str>,
    compensated: bool,
) -> flowstate_fcs::Keywords {
    const SPILL: [&str; 5] = ["$SPILLOVER", "$SPILL", "SPILL", "SPILLOVER", "$COMP"];
    let mut kw = flowstate_fcs::Keywords::default();
    kw.delimiter = src.delimiter;
    for (k, v) in src.iter() {
        let up = k.to_ascii_uppercase();
        if (compensated && SPILL.contains(&up.as_str()))
            || (file_name.is_some() && matches!(up.as_str(), "$FIL" | "$ORIGINALFILE"))
        {
            continue;
        }
        kw.insert(k, v.to_string());
    }
    kw.insert("$SRC", name.to_string());
    if let Some(f) = file_name {
        let original = src.get("$ORIGINALFILE").or(src.get("$FIL")).unwrap_or(name);
        kw.insert("$ORIGINALFILE", original.to_string());
        kw.insert("$FIL", f.to_string());
    }
    if compensated {
        kw.insert("FLOWSTATE_COMPENSATED", "1".into());
    }
    kw
}

fn tick_json(ticks: &[flowstate_transform::Tick]) -> Vec<serde_json::Value> {
    ticks
        .iter()
        .map(|t| serde_json::json!({ "value": t.value, "label": t.label, "major": t.major }))
        .collect()
}

fn stat_value(sm: &flowstate_stats::Summary, name: &str, count: usize) -> Option<f64> {
    match name {
        "count" => Some(count as f64),
        "mean" => sm.mean,
        "median" => sm.median,
        "geomean" => sm.geomean,
        // events the geometric mean is taken over (value > 0), and the finite events it could have used
        "geomean_n" => Some(sm.n_pos as f64),
        "n_finite" => Some(sm.count as f64),
        "sd" => sm.sd,
        "cv" => sm.cv,
        "rcv" => sm.rcv,
        "min" => sm.min,
        "max" => sm.max,
        "mode" => sm.mode,
        "p5" => sm.p5,
        "p10" => sm.p10,
        "p25" => sm.p25,
        "p75" => sm.p75,
        "p90" => sm.p90,
        "p95" => sm.p95,
        "p99" => sm.p99,
        "p0.1" => sm.p0_1,
        "p99.9" => sm.p99_9,
        _ => None,
    }
}

pub(crate) fn param_info(data: &Dataset, p: &ParamMeta) -> ParamInfo {
    let col = data
        .frame
        .column_by_name(&p.name)
        .map(|c| c.data.as_slice())
        .unwrap_or(&[]);
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    for &v in col {
        if v.is_finite() {
            lo = lo.min(v as f64);
            hi = hi.max(v as f64);
        }
    }
    if !lo.is_finite() {
        lo = 0.0;
        hi = 0.0;
    }
    let mut copy: Vec<f32> = col.iter().copied().filter(|v| v.is_finite()).collect();
    let q = flowstate_stats::quantiles(&mut copy, &[0.001, 0.999]);
    ParamInfo {
        index: p.index,
        name: p.name.clone(),
        stain: p.stain.clone(),
        range: p.range,
        kind: p.kind,
        min: lo,
        max: hi,
        p01: q.first().copied().flatten().unwrap_or(lo),
        p99: q.get(1).copied().flatten().unwrap_or(hi),
        log_decoded: p.log_decoded,
    }
}
