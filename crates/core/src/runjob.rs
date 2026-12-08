//! Analysis runs in three steps so the slow part can run outside the engine that serves gating:
//! `prepare` gathers the (optionally scaled) features of every population member on the main engine,
//! `fit` is a pure function of those features (any engine instance, e.g. a dedicated worker, with a
//! progress callback that can cancel), and `commit` writes the outputs back as derived columns.
//! `run_analysis` chains all three in-process.
//!
//! Wire format (little-endian):
//! - prepare -> json `{token, d, scaled, chunks: [{sample, n_all, n_pick, n_mem}]}`, bin per chunk
//!   `f32[n_all * d]` features, `u32[n_pick]` indices (into the chunk's members) of the fitted events,
//!   then `f32[n_mem]` (`n_pick * d`) MEM values of the fitted events.
//! - fit <- json `{kind, name, seed, options, d, chunks: [{n_all, n_pick, n_mem}]}` + the prepare bin;
//!   -> json (summary fields + `names`), bin per output column, per chunk `f32[n_all]`.
//! - commit <- json `{token, names}` + the fit bin -> `{columns, new_params}`.

use std::collections::HashMap;

use flowstate_algos_cluster as cl;
use flowstate_algos_dr as dr;
use flowstate_fcs::ParamKind;
use flowstate_gating::DimSource;
use flowstate_transform::TransformSpec;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::rpc::{DimT, GateT, ParamInfo, RpcError, RpcOut, Session, Source, param_info};

#[derive(Deserialize)]
pub(crate) struct Input {
    sample: String,
    #[serde(default)]
    gates: Vec<GateT>,
    population: Option<String>,
    /// This sample's own channels for the run's parameters (same length and order as the
    /// request's `params`): a sample of another panel measures the marker on another channel.
    #[serde(default)]
    params: Option<Vec<DimT>>,
}

#[derive(Deserialize)]
pub(crate) struct RunReq {
    #[serde(flatten)]
    spec: FitSpec,
    inputs: Vec<Input>,
    params: Vec<DimT>,
    max_events_per_sample: Option<usize>,
}

/// What to fit; shared by `run_analysis`, `analysis_prepare` and `analysis_fit`.
#[derive(Deserialize, Clone)]
pub struct FitSpec {
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub seed: u64,
    #[serde(default)]
    pub options: Value,
}

/// Features of one input: every finite population member, and which of them are fitted.
pub struct FitChunk {
    pub all_feat: Vec<f32>,
    pub pick: Vec<u32>,
    /// `pick.len() * d` values for MEM: asinh(x / cofactor) of the compensated linear values,
    /// independent of the display transform. Empty = use the features.
    pub mem_feat: Vec<f32>,
}

/// cytoMEM cofactors: 5 for mass channels, 150 for fluorescence (and anything else).
pub fn mem_cofactor(kind: ParamKind) -> f32 {
    if kind == ParamKind::Mass { 5.0 } else { 150.0 }
}

/// Fit outputs: per column, per chunk, one value per population member (NaN = not computed).
pub struct Fitted {
    pub names: Vec<String>,
    pub values: Vec<Vec<Vec<f32>>>,
    pub summary: Map<String, Value>,
}

/// Members of each chunk kept between prepare and commit.
pub(crate) struct Pending {
    chunks: Vec<(String, Vec<u32>, usize)>,
}

fn err(e: impl std::fmt::Display) -> RpcError {
    RpcError::new("analysis", e.to_string())
}

fn opt_f(o: &Value, k: &str, d: f64) -> f64 {
    o.get(k).and_then(Value::as_f64).unwrap_or(d)
}
fn opt_i(o: &Value, k: &str, d: i64) -> i64 {
    o.get(k)
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
        .unwrap_or(d)
}

/// Squared distance from a row to each centre; returns the nearest centre index.
fn nearest(row: &[f32], centers: &[f32], d: usize) -> u32 {
    let mut best = (0u32, f32::INFINITY);
    for (c, ctr) in centers.chunks_exact(d).enumerate() {
        let dist: f32 = row.iter().zip(ctr).map(|(a, b)| (a - b) * (a - b)).sum();
        if dist < best.1 {
            best = (c as u32, dist);
        }
    }
    best.0
}

/// Robust per-dimension scaling to roughly [0, 1] (0.5th..99.5th percentile) across all chunks.
fn scale_unit(chunks: &mut [FitChunk], d: usize) {
    for k in 0..d {
        let mut v: Vec<f32> = Vec::new();
        for c in chunks.iter() {
            let n = c.all_feat.len() / d;
            let stride = (n / 50_000).max(1);
            v.extend((0..n).step_by(stride).map(|i| c.all_feat[i * d + k]));
        }
        if v.is_empty() {
            continue;
        }
        v.sort_by(f32::total_cmp);
        let q = |p: f64| v[((v.len() - 1) as f64 * p).round() as usize];
        let (lo, hi) = (q(0.005), q(0.995));
        let span = if hi > lo { hi - lo } else { 1.0 };
        for c in chunks.iter_mut() {
            for row in c.all_feat.chunks_exact_mut(d) {
                row[k] = (row[k] - lo) / span;
            }
        }
    }
}

/// Should features be scaled? `options.scale`: "auto" (default: when linear and transformed
/// parameters are mixed), "unit" (always) or "none".
fn wants_scaling(params: &[DimT], o: &Value) -> bool {
    match o.get("scale").and_then(Value::as_str).unwrap_or("auto") {
        "none" => false,
        "unit" => true,
        _ => {
            let lin = params
                .iter()
                .filter(|p| matches!(p.transform, TransformSpec::Linear))
                .count();
            lin > 0 && lin < params.len()
        }
    }
}

/// Events from which a run drops the column caches it fills (they would be a second copy of the file).
const BIG_SAMPLE: usize = 1_000_000;

fn prepare_chunks(
    sess: &mut Session,
    req: &RunReq,
) -> Result<(Vec<FitChunk>, Pending, bool), RpcError> {
    let d = req.params.len();
    if d == 0 {
        return Err(err("Choose at least one parameter."));
    }
    let max = req.max_events_per_sample.unwrap_or(usize::MAX);
    let mut chunks = Vec::new();
    let mut pending = Pending { chunks: Vec::new() };
    for (ci, input) in req.inputs.iter().enumerate() {
        let dims: &[DimT] = match &input.params {
            Some(p) if p.len() == d => p,
            Some(_) => {
                return Err(err(
                    "An input's parameters must match the run's parameters.",
                ));
            }
            None => &req.params,
        };
        let s = sess.sample(&input.sample)?;
        let sets = Session::sets(s, &input.gates)?;
        let mask = Session::mask(&sets, &input.population)?;
        let n = s.data.frame.n_events();
        let members: Vec<u32> = match mask {
            Some(m) => m.iter_ones().map(|i| i as u32).collect(),
            None => (0..n as u32).collect(),
        };
        // one column at a time: the transformed copy of every parameter is never held at once
        // (a 5M x 40 file would otherwise need two more copies of itself next to the features)
        let mut all_feat = vec![0f32; members.len() * d];
        let mut ok = vec![true; members.len()];
        {
            let mut src = Source {
                data: &s.data,
                caches: &mut s.caches,
            };
            for (k, dim) in dims.iter().enumerate() {
                let col = src.column(dim).map_err(|e| RpcError::new("column", e))?;
                for (j, &i) in members.iter().enumerate() {
                    let v = col[i as usize];
                    ok[j] &= v.is_finite();
                    all_feat[j * d + k] = v;
                }
                drop(col);
                if n >= BIG_SAMPLE {
                    // the cache may hold it; do not keep a transformed copy per parameter
                    src.caches.clear_columns();
                }
            }
        }
        // keep the finite rows, in place
        let mut finite: Vec<u32> = Vec::with_capacity(members.len());
        for (j, &i) in members.iter().enumerate() {
            if ok[j] {
                let at = finite.len();
                if at != j {
                    all_feat.copy_within(j * d..(j + 1) * d, at * d);
                }
                finite.push(i);
            }
        }
        all_feat.truncate(finite.len() * d);
        all_feat.shrink_to_fit();
        drop((members, ok));
        let pick: Vec<u32> = if finite.len() > max {
            flowstate_stats::subsample_indices(finite.len(), max, req.spec.seed ^ (ci as u64 + 1))
        } else {
            (0..finite.len() as u32).collect()
        };
        let mut mem_feat = vec![0f32; pick.len() * d];
        {
            let mut src = Source {
                data: &s.data,
                caches: &mut s.caches,
            };
            for (k, dim) in dims.iter().enumerate() {
                let raw = DimT {
                    param: dim.param.clone(),
                    transform: TransformSpec::Linear,
                };
                let kind = s
                    .data
                    .params
                    .iter()
                    .find(|p| p.name == dim.param)
                    .map(|p| p.kind);
                let cof = mem_cofactor(kind.unwrap_or(ParamKind::Fluor));
                let col = src.column(&raw).map_err(|e| RpcError::new("column", e))?;
                for (j, &p) in pick.iter().enumerate() {
                    let v = libm::asinhf(col[finite[p as usize] as usize] / cof);
                    mem_feat[j * d + k] = if v.is_finite() { v } else { 0.0 };
                }
            }
            if n >= BIG_SAMPLE {
                src.caches.clear_columns();
            }
        }
        chunks.push(FitChunk {
            all_feat,
            pick,
            mem_feat,
        });
        pending.chunks.push((input.sample.clone(), finite, n));
    }
    let scaled = wants_scaling(&req.params, &req.spec.options);
    if scaled {
        scale_unit(&mut chunks, d);
    }
    Ok((chunks, pending, scaled))
}

/// Check option values against the data size; errors use the form's wording.
fn validate(kind: &str, o: &Value, n: usize, d: usize) -> Result<(), RpcError> {
    let bad = |m: String| Err(err(m));
    match kind {
        "pca" => {
            let c = opt_i(o, "components", 2);
            if c < 1 || c as usize > d {
                return bad(format!(
                    "Components must be between 1 and {d} (the number of parameters)."
                ));
            }
        }
        "tsne" => {
            let p = opt_f(o, "perplexity", 30.0);
            let hi = (n as f64 - 1.0) / 3.0;
            if !(2.0..=hi).contains(&p) {
                return bad(format!(
                    "Perplexity must be between 2 and {:.0} for {n} events.",
                    hi.floor()
                ));
            }
            if opt_i(o, "iterations", 1000) < 250 {
                return bad("Iterations must be at least 250.".into());
            }
        }
        "umap" => {
            let k = opt_i(o, "n_neighbors", 15);
            if k < 2 || k as usize > n - 1 {
                return bad(format!("Neighbours must be between 2 and {}.", n - 1));
            }
            let m = opt_f(o, "min_dist", 0.1);
            if !(0.0..=1.0).contains(&m) {
                return bad("Min distance must be between 0 and 1.".into());
            }
            if let Some(e) = o.get("epochs").and_then(Value::as_f64)
                && e < 1.0
            {
                return bad("Epochs must be at least 1.".into());
            }
        }
        "kmeans" => {
            let k = opt_i(o, "k", 8);
            let hi = (n / 10).max(2);
            if k < 2 || k as usize > hi {
                return bad(format!(
                    "Clusters (k) must be between 2 and {hi} for {n} events."
                ));
            }
        }
        "flowsom" => {
            let (x, y) = (opt_i(o, "xdim", 10), opt_i(o, "ydim", 10));
            if x < 2 || y < 2 {
                return bad("Grid width and height must be at least 2.".into());
            }
            if (x * y) as usize > n {
                return bad(format!(
                    "The {x} x {y} grid has more nodes than the {n} events."
                ));
            }
            if opt_i(o, "rlen", 10) < 1 {
                return bad("Passes must be at least 1.".into());
            }
            let m = opt_i(o, "metaclusters", 10);
            if m < 2 || m > x * y {
                return bad(format!(
                    "Metaclusters must be between 2 and {} (the grid nodes).",
                    x * y
                ));
            }
        }
        "phenograph" => {
            let k = opt_i(o, "k", 30);
            if k < 2 || k as usize > n - 1 {
                return bad(format!("Neighbours (k) must be between 2 and {}.", n - 1));
            }
            let r = opt_f(o, "resolution", 1.0);
            if r.is_nan() || r <= 0.0 {
                return bad("Resolution must be greater than 0.".into());
            }
        }
        _ => {}
    }
    Ok(())
}

/// Cluster labels for fitted events plus nearest-centre labels for the rest of each chunk.
fn spread_labels(
    chunks: &[FitChunk],
    d: usize,
    fitted: &[u32],
    centers: &[f32],
    progress: &mut dyn FnMut(f32) -> bool,
) -> Result<Vec<Vec<u32>>, RpcError> {
    let mut out = Vec::with_capacity(chunks.len());
    let mut offset = 0;
    let total: usize = chunks
        .iter()
        .map(|c| c.all_feat.len() / d)
        .sum::<usize>()
        .max(1);
    let mut done = 0usize;
    for c in chunks {
        let n_all = c.all_feat.len() / d;
        let mut lab = vec![u32::MAX; n_all];
        for (j, &p) in c.pick.iter().enumerate() {
            lab[p as usize] = fitted[offset + j];
        }
        for (i, l) in lab.iter_mut().enumerate() {
            if *l == u32::MAX {
                *l = nearest(&c.all_feat[i * d..(i + 1) * d], centers, d);
            }
            if i % 20_000 == 19_999 && !progress(0.95 + 0.03 * (done + i) as f32 / total as f32) {
                return Err(RpcError::new("cancelled", "Run cancelled."));
            }
        }
        done += n_all;
        offset += c.pick.len();
        out.push(lab);
    }
    Ok(out)
}

/// Mean feature vector per label (labels `0..k`).
fn centroids(feats: &[f32], d: usize, labels: &[u32], k: usize) -> Vec<f32> {
    let mut sum = vec![0f64; k * d];
    let mut cnt = vec![0usize; k];
    for (row, &l) in feats.chunks_exact(d).zip(labels) {
        let l = l as usize;
        cnt[l] += 1;
        for (s, &x) in sum[l * d..(l + 1) * d].iter_mut().zip(row) {
            *s += x as f64;
        }
    }
    sum.iter()
        .enumerate()
        .map(|(i, s)| (s / cnt[i / d].max(1) as f64) as f32)
        .collect()
}

fn fit_err(e: impl std::fmt::Display) -> RpcError {
    let m = e.to_string();
    if m.to_lowercase().contains("cancel") {
        RpcError::new("cancelled", "Run cancelled.")
    } else {
        err(m)
    }
}

/// Label map (0-based) for `options.merge` (`[[2, 4], [5, 6, 7]]`, 1-based cluster ids):
/// every id of a group maps to the group's smallest id. `None` when absent or empty.
fn merge_map(o: &Value, k: usize) -> Result<Option<Vec<u32>>, RpcError> {
    let Some(groups) = o.get("merge") else {
        return Ok(None);
    };
    if groups.is_null() {
        return Ok(None);
    }
    let bad = || err("Merge: give groups of cluster numbers, e.g. [[2, 4]].");
    let groups = groups.as_array().ok_or_else(bad)?;
    let mut map: Vec<u32> = (0..k as u32).collect();
    let mut seen = vec![false; k];
    for g in groups {
        let ids = g
            .as_array()
            .ok_or_else(bad)?
            .iter()
            .map(|v| v.as_u64().ok_or_else(bad))
            .collect::<Result<Vec<_>, _>>()?;
        if ids.len() < 2 {
            return Err(err("Merge: each group needs at least two clusters."));
        }
        for &id in &ids {
            if id == 0 || id as usize > k {
                return Err(err(format!("Merge: there is no cluster {id} (1 to {k}).")));
            }
            if std::mem::replace(&mut seen[id as usize - 1], true) {
                return Err(err(format!(
                    "Merge: cluster {id} is in more than one group."
                )));
            }
        }
        let to = ids.iter().min().copied().unwrap_or(1) as u32 - 1;
        for &id in &ids {
            map[id as usize - 1] = to;
        }
    }
    Ok((!groups.is_empty()).then_some(map))
}

/// Run the method on the fitted events and spread the outputs over every member.
pub fn fit(
    spec: &FitSpec,
    d: usize,
    chunks: &[FitChunk],
    progress: &mut dyn FnMut(f32) -> bool,
) -> Result<Fitted, RpcError> {
    if d == 0 {
        return Err(err("Choose at least one parameter."));
    }
    let mut feats: Vec<f32> = Vec::new();
    for c in chunks {
        for &p in &c.pick {
            let b = p as usize * d;
            feats.extend_from_slice(&c.all_feat[b..b + d]);
        }
    }
    let n = feats.len() / d;
    let mem_feats: Vec<f32> = if chunks.iter().all(|c| c.mem_feat.len() == c.pick.len() * d) {
        chunks
            .iter()
            .flat_map(|c| c.mem_feat.iter().copied())
            .collect()
    } else {
        feats.clone()
    };
    let n_total: usize = chunks.iter().map(|c| c.all_feat.len() / d).sum();
    if n < 10 {
        return Err(err(
            "Need at least 10 events to run an analysis; check the population and parameters.",
        ));
    }
    let o = &spec.options;
    validate(&spec.kind, o, n, d)?;
    let name = &spec.name;
    let mut summary = Map::new();
    let mut names: Vec<String> = Vec::new();
    let mut values: Vec<Vec<Vec<f32>>> = Vec::new();
    let mut labels_fit: Option<Vec<u32>> = None;
    let mut labels_all: Option<Vec<Vec<u32>>> = None;
    let mut propagated = false;
    // fitting reports 0..0.95, labelling the remaining events 0.95..0.98, cluster summaries
    // 0.98..0.99; 1 is left for the caller once the results are written back

    // per-chunk columns from values of the fitted events only (NaN elsewhere)
    let scatter = |vals: &dyn Fn(usize) -> f32| -> Vec<Vec<f32>> {
        let mut off = 0;
        chunks
            .iter()
            .map(|c| {
                let mut full = vec![f32::NAN; c.all_feat.len() / d];
                for (j, &p) in c.pick.iter().enumerate() {
                    full[p as usize] = vals(off + j);
                }
                off += c.pick.len();
                full
            })
            .collect()
    };

    match spec.kind.as_str() {
        "pca" => {
            let ncomp = opt_i(o, "components", 2) as usize;
            let p = dr::pca(&feats, n, d, ncomp).map_err(fit_err)?;
            // linear: project every member, not just the fitted ones
            for c in 0..ncomp {
                names.push(format!("{name}_{}", c + 1));
                let comp = &p.components[c * d..(c + 1) * d];
                values.push(
                    chunks
                        .iter()
                        .map(|ch| {
                            ch.all_feat
                                .chunks_exact(d)
                                .map(|row| {
                                    row.iter()
                                        .zip(comp)
                                        .zip(&p.mean)
                                        .map(|((&x, &w), &m)| (x as f64 - m) * w)
                                        .sum::<f64>() as f32
                                })
                                .collect()
                        })
                        .collect(),
                );
            }
            propagated = true;
            summary.insert(
                "explained_variance".into(),
                json!(p.explained_variance_ratio),
            );
            summary.insert("total_variance".into(), json!(p.total_variance));
        }
        "tsne" | "umap" => {
            let xy = if spec.kind == "tsne" {
                let mut p = dr::TsneParams {
                    seed: spec.seed,
                    ..Default::default()
                };
                p.perplexity = opt_f(o, "perplexity", p.perplexity);
                p.n_iter = opt_i(o, "iterations", p.n_iter as i64) as usize;
                if o.get("schedule").and_then(Value::as_str) == Some("opt_sne") {
                    p.schedule = dr::Schedule::OptSne;
                }
                dr::tsne(&feats, n, d, &p, &mut |f: f32| progress(f * 0.95)).map_err(fit_err)?
            } else {
                let mut p = dr::UmapParams {
                    seed: spec.seed,
                    ..Default::default()
                };
                p.n_neighbors = opt_i(o, "n_neighbors", p.n_neighbors as i64) as usize;
                p.min_dist = opt_f(o, "min_dist", p.min_dist);
                if let Some(e) = o.get("epochs").and_then(Value::as_f64) {
                    p.n_epochs = Some(e as usize);
                }
                dr::umap(&feats, n, d, &p, &mut |f: f32| progress(f * 0.95)).map_err(fit_err)?
            };
            names.push(format!("{name}_1"));
            values.push(scatter(&|i| xy[i * 2]));
            names.push(format!("{name}_2"));
            values.push(scatter(&|i| xy[i * 2 + 1]));
        }
        "kmeans" => {
            let k = opt_i(o, "k", 8) as usize;
            let km = cl::kmeans_full(&feats, n, d, k, spec.seed, 100, &mut |f: f32| {
                progress(f * 0.95)
            })
            .map_err(fit_err)?;
            labels_all = Some(spread_labels(chunks, d, &km.labels, &km.centers, progress)?);
            labels_fit = Some(km.labels);
        }
        "flowsom" => {
            let params = cl::FlowSomParams {
                xdim: opt_i(o, "xdim", 10) as usize,
                ydim: opt_i(o, "ydim", 10) as usize,
                rlen: opt_i(o, "rlen", 10) as usize,
                ..Default::default()
            };
            let som = cl::flowsom(&feats, n, d, &params, spec.seed, &mut |f: f32| {
                progress(f * 0.95)
            })
            .map_err(fit_err)?;
            let k = opt_i(o, "metaclusters", 10) as usize;
            let meta = if o.get("consensus").and_then(Value::as_bool).unwrap_or(false) {
                som.metacluster_consensus(k, 50, spec.seed, &mut |f: f32| progress(f * 0.95))
                    .map_err(fit_err)?
            } else {
                som.metacluster(k).map_err(fit_err)?
            };
            let nodes = spread_labels(chunks, d, &som.assignments, &som.codes, progress)?;
            names.push(format!("{name}_node"));
            values.push(
                nodes
                    .iter()
                    .map(|v| v.iter().map(|&a| (a + 1) as f32).collect())
                    .collect(),
            );
            labels_all = Some(
                nodes
                    .iter()
                    .map(|v| v.iter().map(|&nd| meta[nd as usize]).collect())
                    .collect(),
            );
            labels_fit = Some(som.event_labels(&meta));
            summary.insert(
                "flowsom".into(),
                json!({
                    "xdim": som.xdim, "ydim": som.ydim,
                    "layout": som.layout, "node_counts": som.counts, "node_meta": meta,
                    "edges": som.mst.iter().map(|e| json!([e.a, e.b, e.weight])).collect::<Vec<_>>(),
                }),
            );
        }
        "phenograph" => {
            let p = cl::PhenoGraphParams {
                k: opt_i(o, "k", 30) as usize,
                resolution: opt_f(o, "resolution", 1.0),
            };
            let r = cl::phenograph(&feats, n, d, &p, spec.seed, &mut |f: f32| {
                progress(f * 0.95)
            })
            .map_err(fit_err)?;
            let k = r.labels.iter().map(|&l| l as usize + 1).max().unwrap_or(0);
            let ctr = centroids(&feats, d, &r.labels, k);
            labels_all = Some(spread_labels(chunks, d, &r.labels, &ctr, progress)?);
            summary.insert("modularity".into(), json!(r.modularity));
            labels_fit = Some(r.labels);
        }
        other => return Err(err(format!("Unknown analysis method {other:?}."))),
    }

    // `options.merge`: groups of 1-based cluster ids folded into the group's smallest id; the
    // other ids stay as empty clusters so existing ids (and gates on them) keep their meaning
    let mut k0 = 0usize;
    if let (Some(fit_l), Some(all_l)) = (&mut labels_fit, &mut labels_all) {
        k0 = fit_l
            .iter()
            .chain(all_l.iter().flatten())
            .map(|&l| l as usize + 1)
            .max()
            .unwrap_or(0);
        if let Some(fs) = summary.get("flowsom")
            && let Some(m) = fs["node_meta"].as_array()
        {
            k0 = k0.max(
                m.iter()
                    .filter_map(Value::as_u64)
                    .map(|v| v as usize + 1)
                    .max()
                    .unwrap_or(0),
            );
        }
        if let Some(map) = merge_map(o, k0)? {
            for l in fit_l.iter_mut().chain(all_l.iter_mut().flatten()) {
                *l = map[*l as usize];
            }
            if let Some(Value::Array(meta)) = summary
                .get_mut("flowsom")
                .and_then(|fs| fs.get_mut("node_meta"))
            {
                for v in meta.iter_mut() {
                    if let Some(x) = v.as_u64() {
                        *v = json!(map[x as usize]);
                    }
                }
            }
        }
    }
    if let (Some(fit_l), Some(all_l)) = (&labels_fit, &labels_all) {
        names.push(name.clone());
        values.push(
            all_l
                .iter()
                .map(|v| v.iter().map(|&l| (l + 1) as f32).collect())
                .collect(),
        );
        propagated = true;
        if !progress(0.98) {
            return Err(RpcError::new("cancelled", "Run cancelled."));
        }
        let mut sum = cl::cluster_medians(&feats, n, d, fit_l).map_err(fit_err)?;
        // MEM on asinh(x / cofactor) of the raw values, as cytoMEM (not the display transform)
        let mut mem = cl::mem_scores(&mem_feats, n, d, fit_l).map_err(fit_err)?;
        // trailing clusters emptied by a merge (or never fitted) keep their rows, as zeros
        let nc = sum.n_clusters.max(k0);
        sum.medians.resize(nc * d, 0.0);
        mem.scores.resize(nc * d, 0.0);
        sum.n_clusters = nc;
        // sizes over every labelled event, not just the fitted ones
        let mut counts = vec![0u64; nc];
        for v in all_l {
            for &l in v {
                if let Some(c) = counts.get_mut(l as usize) {
                    *c += 1;
                }
            }
        }
        summary.insert(
            "clusters".into(),
            json!({
                "n": sum.n_clusters, "counts": counts, "medians": sum.medians,
                "mem": mem.scores, "d": d,
            }),
        );
    }
    progress(0.99);
    summary.insert("n_used".into(), json!(n));
    summary.insert("n_total".into(), json!(n_total));
    summary.insert("propagated".into(), json!(propagated));
    Ok(Fitted {
        names,
        values,
        summary,
    })
}

fn write_back(
    sess: &mut Session,
    pending: &Pending,
    names: &[String],
    values: &[Vec<Vec<f32>>],
) -> Result<Value, RpcError> {
    let mut written: Vec<Value> = Vec::new();
    let mut new_params: HashMap<String, Vec<ParamInfo>> = HashMap::new();
    for (ci, (sample, members, n_total)) in pending.chunks.iter().enumerate() {
        let s = sess.sample(sample)?;
        for (k, name) in names.iter().enumerate() {
            let vals = values
                .get(k)
                .and_then(|v| v.get(ci))
                .ok_or_else(|| err("analysis output is incomplete"))?;
            if vals.len() != members.len() {
                return Err(err("analysis output does not match the prepared events"));
            }
            let mut full = vec![f32::NAN; *n_total];
            for (j, &ev) in members.iter().enumerate() {
                full[ev as usize] = vals[j];
            }
            crate::analysis::set_column(s, name, full)?;
            written.push(json!({ "sample": sample, "name": name }));
        }
        let infos: Vec<ParamInfo> = names
            .iter()
            .filter_map(|nm| {
                s.data
                    .params
                    .iter()
                    .find(|p| &p.name == nm)
                    .map(|p| param_info(&s.data, p))
            })
            .collect();
        new_params.insert(sample.clone(), infos);
        s.caches.clear_derived();
    }
    Ok(json!({ "columns": written, "new_params": new_params }))
}

/// One-shot run on this engine (desktop, tests).
pub(crate) fn run(sess: &mut Session, req: RunReq) -> Result<RpcOut, RpcError> {
    let (chunks, pending, scaled) = prepare_chunks(sess, &req)?;
    let mut ok = |_p: f32| true;
    let f = fit(&req.spec, req.params.len(), &chunks, &mut ok)?;
    let Value::Object(w) = write_back(sess, &pending, &f.names, &f.values)? else {
        unreachable!()
    };
    let mut out = f.summary;
    out.extend(w);
    out.insert("scaled".into(), json!(scaled));
    RpcOut::json(&Value::Object(out))
}

fn push_f32(out: &mut Vec<u8>, v: &[f32]) {
    out.reserve(v.len() * 4);
    for x in v {
        out.extend_from_slice(&x.to_le_bytes());
    }
}

fn read_f32(bin: &[u8], at: &mut usize, n: usize) -> Result<Vec<f32>, RpcError> {
    let end = *at + n * 4;
    let b = bin
        .get(*at..end)
        .ok_or_else(|| RpcError::new("bad_request", "binary payload too short"))?;
    *at = end;
    Ok(b.as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes(*c))
        .collect())
}

fn read_u32(bin: &[u8], at: &mut usize, n: usize) -> Result<Vec<u32>, RpcError> {
    let end = *at + n * 4;
    let b = bin
        .get(*at..end)
        .ok_or_else(|| RpcError::new("bad_request", "binary payload too short"))?;
    *at = end;
    Ok(b.as_chunks::<4>()
        .0
        .iter()
        .map(|c| u32::from_le_bytes(*c))
        .collect())
}

/// `analysis_prepare`: features for an off-engine fit; the members are kept until `analysis_commit`.
pub(crate) fn prepare(sess: &mut Session, req: RunReq) -> Result<RpcOut, RpcError> {
    let (chunks, pending, scaled) = prepare_chunks(sess, &req)?;
    let d = req.params.len();
    let total: usize = chunks
        .iter()
        .map(|c| (c.all_feat.len() + c.pick.len() + c.mem_feat.len()) * 4)
        .sum();
    let mut bin = Vec::with_capacity(total);
    let mut meta = Vec::new();
    // each chunk is freed as soon as it is in `bin`: the features never exist three times
    for (mut c, (sample, _, _)) in chunks.into_iter().zip(&pending.chunks) {
        push_f32(&mut bin, &c.all_feat);
        let n_all = c.all_feat.len() / d;
        c.all_feat = Vec::new();
        for p in &c.pick {
            bin.extend_from_slice(&p.to_le_bytes());
        }
        push_f32(&mut bin, &c.mem_feat);
        meta.push(json!({
            "sample": sample, "n_all": n_all, "n_pick": c.pick.len(),
            "n_mem": c.mem_feat.len(),
        }));
    }
    let token = sess.put_job(pending);
    RpcOut::with_bin(
        &json!({ "token": token, "d": d, "scaled": scaled, "chunks": meta }),
        bin,
    )
}

#[derive(Deserialize)]
struct ChunkShape {
    n_all: usize,
    n_pick: usize,
    #[serde(default)]
    n_mem: usize,
}

#[derive(Deserialize)]
struct FitReq {
    #[serde(flatten)]
    spec: FitSpec,
    d: usize,
    chunks: Vec<ChunkShape>,
}

/// `analysis_fit`: stateless; safe to call on a separate engine instance.
pub fn fit_rpc(
    json: &str,
    bin: &[u8],
    progress: &mut dyn FnMut(f32) -> bool,
) -> Result<RpcOut, RpcError> {
    let req: FitReq = crate::rpc::parse(json)?;
    let mut at = 0;
    let mut chunks = Vec::with_capacity(req.chunks.len());
    for c in &req.chunks {
        let all_feat = read_f32(bin, &mut at, c.n_all * req.d)?;
        let pick = read_u32(bin, &mut at, c.n_pick)?;
        if pick.iter().any(|&p| p as usize >= c.n_all) {
            return Err(RpcError::new("bad_request", "fit index out of range"));
        }
        let mem_feat = read_f32(bin, &mut at, c.n_mem)?;
        chunks.push(FitChunk {
            all_feat,
            pick,
            mem_feat,
        });
    }
    let f = fit(&req.spec, req.d, &chunks, progress)?;
    let mut out = Vec::new();
    for col in &f.values {
        for chunk in col {
            push_f32(&mut out, chunk);
        }
    }
    let mut summary = f.summary;
    summary.insert("names".into(), json!(f.names));
    RpcOut::with_bin(&Value::Object(summary), out)
}

#[derive(Deserialize)]
pub(crate) struct CommitReq {
    token: u64,
    names: Vec<String>,
}

/// `analysis_commit`: write fit outputs for the members recorded by `analysis_prepare`.
pub(crate) fn commit(sess: &mut Session, req: CommitReq, bin: &[u8]) -> Result<RpcOut, RpcError> {
    let pending = sess
        .take_job(req.token)
        .ok_or_else(|| err("This run was superseded; run it again."))?;
    let mut at = 0;
    let mut values = Vec::with_capacity(req.names.len());
    for _ in &req.names {
        let mut per = Vec::with_capacity(pending.chunks.len());
        for (_, members, _) in &pending.chunks {
            per.push(read_f32(bin, &mut at, members.len())?);
        }
        values.push(per);
    }
    let w = write_back(sess, &pending, &req.names, &values)?;
    RpcOut::json(&w)
}

/// `analysis_discard`: forget a prepared run (cancelled or failed fit).
pub(crate) fn discard(sess: &mut Session, token: u64) {
    sess.take_job(token);
}

#[derive(Deserialize)]
pub(crate) struct ColumnsReq {
    sample: String,
    names: Vec<String>,
}

/// `get_columns`: raw values of derived columns, `f32[n_events]` each, for result caching.
pub(crate) fn get_columns(sess: &mut Session, req: ColumnsReq) -> Result<RpcOut, RpcError> {
    let s = sess.sample(&req.sample)?;
    let mut bin = Vec::new();
    for nm in &req.names {
        let c = s
            .data
            .frame
            .column_by_name(nm)
            .ok_or_else(|| RpcError::new("column", format!("unknown parameter {nm:?}")))?;
        push_f32(&mut bin, &c.data);
    }
    RpcOut::with_bin(&json!({ "n_events": s.data.frame.n_events() }), bin)
}

/// `set_columns`: restore cached derived columns (`f32[n_events]` each).
pub(crate) fn set_columns(
    sess: &mut Session,
    req: ColumnsReq,
    bin: &[u8],
) -> Result<RpcOut, RpcError> {
    let s = sess.sample(&req.sample)?;
    let n = s.data.frame.n_events();
    if bin.len() != n * 4 * req.names.len() {
        return Err(RpcError::new(
            "bad_request",
            "cached columns do not match the sample's event count",
        ));
    }
    let mut at = 0;
    for nm in &req.names {
        let v = read_f32(bin, &mut at, n)?;
        crate::analysis::set_column(s, nm, v)?;
    }
    s.caches.clear_derived();
    let infos: Vec<ParamInfo> = req
        .names
        .iter()
        .filter_map(|nm| {
            s.data
                .params
                .iter()
                .find(|p| &p.name == nm)
                .map(|p| param_info(&s.data, p))
        })
        .collect();
    RpcOut::json(&json!({ "new_params": infos }))
}

impl Session {
    fn put_job(&mut self, p: Pending) -> u64 {
        self.job_seq += 1;
        // keep only a few unclaimed preparations (abandoned runs)
        if self.jobs.len() >= 8
            && let Some(&old) = self.jobs.keys().min()
        {
            self.jobs.remove(&old);
        }
        self.jobs.insert(self.job_seq, p);
        self.job_seq
    }
    fn take_job(&mut self, token: u64) -> Option<Pending> {
        self.jobs.remove(&token)
    }
}
