//! Dimensionality reduction and clustering over gated, optionally downsampled events from one or more
//! samples. Results become derived columns on each sample so every view can gate and plot them.

use std::collections::HashMap;

use flowstate_algos_cluster as cl;
use flowstate_algos_dr as dr;
use flowstate_fcs::{ParamKind, ParamMeta};
use flowstate_frame::ColumnMeta;
use flowstate_gating::DimSource;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::rpc::{DimT, GateT, ParamInfo, RpcError, RpcOut, Session, Source, param_info};

#[derive(Deserialize)]
pub(crate) struct Input {
    sample: String,
    #[serde(default)]
    gates: Vec<GateT>,
    population: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct RunReq {
    kind: String,
    name: String,
    inputs: Vec<Input>,
    params: Vec<DimT>,
    max_events_per_sample: Option<usize>,
    #[serde(default)]
    seed: u64,
    #[serde(default)]
    options: Value,
}

#[derive(Deserialize)]
pub(crate) struct SampleReq {
    sample: String,
}

#[derive(Deserialize)]
pub(crate) struct DropReq {
    sample: String,
    names: Vec<String>,
}

fn opt_f(o: &Value, k: &str, d: f64) -> f64 {
    o.get(k).and_then(Value::as_f64).unwrap_or(d)
}
fn opt_u(o: &Value, k: &str, d: usize) -> usize {
    o.get(k).and_then(Value::as_u64).map_or(d, |v| v as usize)
}

fn err(e: impl std::fmt::Display) -> RpcError {
    RpcError::new("analysis", e.to_string())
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

struct Chunk {
    sample: String,
    /// event indices (file order) included in the fit
    rows: Vec<u32>,
    /// all finite members of the population, for assign-all clustering
    all: Vec<u32>,
    n_total: usize,
    /// `all.len() * d` features for every finite population member
    all_feat: Vec<f32>,
}

pub(crate) fn run(sess: &mut Session, req: RunReq) -> Result<RpcOut, RpcError> {
    let d = req.params.len();
    if d == 0 {
        return Err(err("choose at least one parameter"));
    }
    let max = req.max_events_per_sample.unwrap_or(usize::MAX);
    let mut chunks: Vec<Chunk> = Vec::new();
    let mut feats: Vec<f32> = Vec::new();

    for (ci, input) in req.inputs.iter().enumerate() {
        let s = sess.sample(&input.sample)?;
        let sets = Session::sets(s, &input.gates)?;
        let mask = Session::mask(&sets, &input.population)?;
        let cols = {
            let mut src = Source {
                data: &s.data,
                caches: &mut s.caches,
            };
            let mut v = Vec::with_capacity(d);
            for dim in &req.params {
                v.push(src.column(dim).map_err(|e| RpcError::new("column", e))?);
            }
            v
        };
        let n = s.data.frame.n_events();
        let members: Vec<u32> = match mask {
            Some(m) => m.iter_ones().map(|i| i as u32).collect(),
            None => (0..n as u32).collect(),
        };
        let finite: Vec<u32> = members
            .into_iter()
            .filter(|&i| cols.iter().all(|c| c[i as usize].is_finite()))
            .collect();
        let mut all_feat = Vec::with_capacity(finite.len() * d);
        for &i in &finite {
            for c in &cols {
                all_feat.push(c[i as usize]);
            }
        }
        let pick: Vec<u32> = if finite.len() > max {
            flowstate_stats::subsample_indices(finite.len(), max, req.seed ^ (ci as u64 + 1))
        } else {
            (0..finite.len() as u32).collect()
        };
        let mut rows = Vec::with_capacity(pick.len());
        for &p in &pick {
            rows.push(finite[p as usize]);
            let base = p as usize * d;
            feats.extend_from_slice(&all_feat[base..base + d]);
        }
        chunks.push(Chunk {
            sample: input.sample.clone(),
            rows,
            all: finite,
            n_total: n,
            all_feat,
        });
    }

    let n: usize = chunks.iter().map(|c| c.rows.len()).sum();
    if n < 10 {
        return Err(err("need at least 10 events to run an analysis"));
    }
    let o = &req.options;
    let mut ok = |_p: f32| true;
    let mut extra = serde_json::Map::new();
    // outputs: (column suffix, values per fitted event) and, optionally, values for all members
    let mut columns: Vec<(String, Vec<f32>)> = Vec::new();
    let mut all_labels: Option<Vec<Vec<f32>>> = None; // per chunk, for assign-all clustering
    let mut labels_for_summary: Option<Vec<u32>> = None;

    match req.kind.as_str() {
        "pca" => {
            let ncomp = opt_u(o, "components", 2).clamp(1, d);
            let p = dr::pca(&feats, n, d, ncomp).map_err(err)?;
            for c in 0..ncomp {
                columns.push((
                    format!("{}_{}", req.name, c + 1),
                    (0..n).map(|i| p.scores[i * ncomp + c]).collect(),
                ));
            }
            extra.insert("explained_variance".into(), json!(p.explained_variance));
        }
        "tsne" => {
            let mut p = dr::TsneParams {
                seed: req.seed,
                ..Default::default()
            };
            p.perplexity = opt_f(o, "perplexity", p.perplexity);
            p.n_iter = opt_u(o, "iterations", p.n_iter);
            if o.get("schedule").and_then(Value::as_str) == Some("opt_sne") {
                p.schedule = dr::Schedule::OptSne;
            }
            let xy = dr::tsne(&feats, n, d, &p, &mut ok).map_err(err)?;
            columns.push((
                format!("{}_1", req.name),
                (0..n).map(|i| xy[i * 2]).collect(),
            ));
            columns.push((
                format!("{}_2", req.name),
                (0..n).map(|i| xy[i * 2 + 1]).collect(),
            ));
        }
        "umap" => {
            let mut p = dr::UmapParams {
                seed: req.seed,
                ..Default::default()
            };
            p.n_neighbors = opt_u(o, "n_neighbors", p.n_neighbors);
            p.min_dist = opt_f(o, "min_dist", p.min_dist);
            if let Some(e) = o.get("epochs").and_then(Value::as_u64) {
                p.n_epochs = Some(e as usize);
            }
            let xy = dr::umap(&feats, n, d, &p, &mut ok).map_err(err)?;
            columns.push((
                format!("{}_1", req.name),
                (0..n).map(|i| xy[i * 2]).collect(),
            ));
            columns.push((
                format!("{}_2", req.name),
                (0..n).map(|i| xy[i * 2 + 1]).collect(),
            ));
        }
        "kmeans" => {
            let k = opt_u(o, "k", 8);
            let km = cl::kmeans_full(&feats, n, d, k, req.seed, 100, &mut ok).map_err(err)?;
            columns.push((
                req.name.clone(),
                km.labels.iter().map(|&l| (l + 1) as f32).collect(),
            ));
            labels_for_summary = Some(km.labels.clone());
            all_labels = Some(
                chunks
                    .iter()
                    .map(|c| {
                        c.all_feat
                            .chunks_exact(d)
                            .map(|row| (nearest(row, &km.centers, d) + 1) as f32)
                            .collect()
                    })
                    .collect(),
            );
        }
        "flowsom" => {
            let params = cl::FlowSomParams {
                xdim: opt_u(o, "xdim", 10),
                ydim: opt_u(o, "ydim", 10),
                rlen: opt_u(o, "rlen", 10),
                ..Default::default()
            };
            let som = cl::flowsom(&feats, n, d, &params, req.seed, &mut ok).map_err(err)?;
            let k = opt_u(o, "metaclusters", 10).min(som.n_nodes()).max(1);
            let meta = if o.get("consensus").and_then(Value::as_bool).unwrap_or(false) {
                som.metacluster_consensus(k, 50, req.seed, &mut ok)
                    .map_err(err)?
            } else {
                som.metacluster(k).map_err(err)?
            };
            columns.push((
                format!("{}_node", req.name),
                som.assignments.iter().map(|&a| (a + 1) as f32).collect(),
            ));
            let event_meta = som.event_labels(&meta);
            columns.push((
                req.name.clone(),
                event_meta.iter().map(|&l| (l + 1) as f32).collect(),
            ));
            labels_for_summary = Some(event_meta);
            // map every population member (not just the fitted subsample) to its nearest node
            let node_cols = chunks
                .iter()
                .map(|c| {
                    c.all_feat
                        .chunks_exact(d)
                        .map(|row| nearest(row, &som.codes, d))
                        .collect::<Vec<u32>>()
                })
                .collect::<Vec<_>>();
            all_labels = Some(
                node_cols
                    .iter()
                    .map(|v| v.iter().map(|&nd| (meta[nd as usize] + 1) as f32).collect())
                    .collect(),
            );
            extra.insert(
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
                k: opt_u(o, "k", 30),
                resolution: opt_f(o, "resolution", 1.0),
            };
            let r = cl::phenograph(&feats, n, d, &p, req.seed, &mut ok).map_err(err)?;
            columns.push((
                req.name.clone(),
                r.labels.iter().map(|&l| (l + 1) as f32).collect(),
            ));
            extra.insert("modularity".into(), json!(r.modularity));
            labels_for_summary = Some(r.labels);
        }
        other => return Err(err(format!("unknown analysis kind {other:?}"))),
    }

    // write derived columns back per sample (NaN where an event was not part of the fit)
    let mut written: Vec<Value> = Vec::new();
    let mut new_params: HashMap<String, Vec<ParamInfo>> = HashMap::new();
    let mut offset = 0usize;
    for (ci, ch) in chunks.iter().enumerate() {
        let s = sess.sample(&ch.sample)?;
        for (suffix, vals) in &columns {
            let mut full = vec![f32::NAN; ch.n_total];
            if suffix == &req.name && all_labels.is_some() {
                if let Some(al) = &all_labels {
                    for (j, &ev) in ch.all.iter().enumerate() {
                        full[ev as usize] = al[ci][j];
                    }
                }
            } else {
                for (j, &ev) in ch.rows.iter().enumerate() {
                    full[ev as usize] = vals[offset + j];
                }
            }
            set_column(s, suffix, full)?;
            written.push(json!({ "sample": ch.sample, "name": suffix }));
        }
        let infos: Vec<ParamInfo> = columns
            .iter()
            .filter_map(|(name, _)| {
                s.data
                    .params
                    .iter()
                    .find(|p| &p.name == name)
                    .map(|p| param_info(&s.data, p))
            })
            .collect();
        new_params.insert(ch.sample.clone(), infos);
        s.caches.clear_derived();
        offset += ch.rows.len();
    }

    if let Some(labels) = labels_for_summary {
        let sum = cl::cluster_medians(&feats, n, d, &labels).map_err(err)?;
        let mem = cl::mem_scores(&feats, n, d, &labels).map_err(err)?;
        extra.insert(
            "clusters".into(),
            json!({
                "n": sum.n_clusters, "counts": sum.counts, "medians": sum.medians,
                "mem": mem.scores, "d": d,
            }),
        );
    }
    extra.insert("columns".into(), json!(written));
    extra.insert("n_used".into(), json!(n));
    extra.insert("new_params".into(), json!(new_params));
    RpcOut::json(&Value::Object(extra))
}

fn set_column(s: &mut crate::rpc::Sample, name: &str, data: Vec<f32>) -> Result<(), RpcError> {
    let frame = &mut s.data.frame;
    let max = data
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .fold(0f32, f32::max);
    if let Some(idx) = frame.column_index(name) {
        frame.set_column_data(idx, data).map_err(err)?;
        if let Some(p) = s.data.params.iter_mut().find(|p| p.name == name) {
            p.range = max as f64;
        }
    } else {
        frame
            .push_column(
                ColumnMeta {
                    name: name.to_string(),
                    stain: None,
                    range: Some(max as f64),
                },
                data,
            )
            .map_err(err)?;
        s.data.params.push(ParamMeta {
            index: s.data.params.len() + 1,
            name: name.to_string(),
            stain: None,
            range: max as f64,
            kind: ParamKind::Other,
            log_decoded: false,
        });
    }
    Ok(())
}

pub(crate) fn list_params(sess: &mut Session, req: SampleReq) -> Result<RpcOut, RpcError> {
    let s = sess.sample(&req.sample)?;
    let infos: Vec<ParamInfo> = s
        .data
        .params
        .iter()
        .map(|p| param_info(&s.data, p))
        .collect();
    RpcOut::json(&json!({ "params": infos }))
}

pub(crate) fn drop_columns(sess: &mut Session, req: DropReq) -> Result<RpcOut, RpcError> {
    let s = sess.sample(&req.sample)?;
    let keep: Vec<String> = s
        .data
        .frame
        .columns()
        .iter()
        .map(|c| c.meta.name.clone())
        .filter(|n| !req.names.contains(n))
        .collect();
    // rebuild the frame without the dropped derived columns
    let mut frame = flowstate_frame::EventFrame::new(s.data.frame.n_events());
    for c in s.data.frame.columns() {
        if keep.contains(&c.meta.name) {
            frame
                .push_column(c.meta.clone(), c.data.clone())
                .map_err(err)?;
        }
    }
    s.data.frame = frame;
    s.data.params.retain(|p| keep.contains(&p.name));
    for (i, p) in s.data.params.iter_mut().enumerate() {
        p.index = i + 1;
    }
    s.caches.clear_derived();
    RpcOut::json(&json!({}))
}

#[derive(Deserialize)]
pub(crate) struct QcReq {
    sample: String,
    #[serde(default)]
    params: Option<Value>,
    #[serde(default)]
    name: Option<String>,
}

/// Automated QC: writes a derived 0/1 column (1 = keep) and returns the report.
pub(crate) fn qc(sess: &mut Session, req: QcReq) -> Result<RpcOut, RpcError> {
    use flowstate_qc as q;
    let s = sess.sample(&req.sample)?;
    let name = req.name.unwrap_or_else(|| "QC".to_string());
    let params: q::QcParams = match req.params {
        Some(v) => {
            serde_json::from_value(v).map_err(|e| RpcError::new("bad_request", e.to_string()))?
        }
        None => q::QcParams::default(),
    };
    let n = s.data.frame.n_events();
    let kw_step = s
        .data
        .keywords
        .get("$TIMESTEP")
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|v| *v > 0.0)
        .unwrap_or(0.01);
    let col = |nm: &str| s.data.frame.column_by_name(nm).map(|c| c.data.as_slice());
    let time = s
        .data
        .params
        .iter()
        .find(|p| p.kind == ParamKind::Time)
        .and_then(|p| col(&p.name));
    let channels: Vec<q::Channel<'_>> = s
        .data
        .params
        .iter()
        .filter(|p| {
            matches!(
                p.kind,
                ParamKind::Scatter | ParamKind::Fluor | ParamKind::Mass
            )
        })
        .filter(|p| !p.name.ends_with("-H") && !p.name.ends_with("-W"))
        .filter_map(|p| {
            col(&p.name).map(|data| q::Channel {
                name: &p.name,
                data,
                range: (p.range > 0.0).then_some(p.range),
                kind: match p.kind {
                    ParamKind::Scatter => q::ChannelKind::Scatter,
                    ParamKind::Fluor | ParamKind::Mass => q::ChannelKind::Fluor,
                    _ => q::ChannelKind::Other,
                },
            })
        })
        .collect();
    let input = q::QcInput {
        n_events: n,
        time,
        time_step: kw_step,
        channels,
        fsc_a: col("FSC-A"),
        fsc_h: col("FSC-H"),
    };
    let mut ok = |_p: f32| true;
    let res = q::run_qc(&input, &params, &mut ok).map_err(err)?;
    let keep: Vec<f32> = res
        .keep_vec()
        .iter()
        .map(|&k| if k { 1.0 } else { 0.0 })
        .collect();
    let report = serde_json::to_value(&res.report).map_err(err)?;
    set_column(s, &name, keep)?;
    s.caches.clear_derived();
    let info = s
        .data
        .params
        .iter()
        .find(|p| p.name == name)
        .map(|p| param_info(&s.data, p));
    RpcOut::json(&json!({ "name": name, "report": report, "param": info }))
}

#[derive(Deserialize)]
pub(crate) struct BeadReq {
    sample: String,
    #[serde(default)]
    config: Option<Value>,
}

/// CyTOF bead normalisation. Corrected channels replace the originals (the originals are kept so the
/// step can be undone); `Bead` and `BeadKeep` become derived 0/1 columns.
pub(crate) fn bead_normalize(sess: &mut Session, req: BeadReq) -> Result<RpcOut, RpcError> {
    use flowstate_cytof as cy;
    let s = sess.sample(&req.sample)?;
    let cfg: cy::BeadConfig = match req.config {
        Some(v) => {
            serde_json::from_value(v).map_err(|e| RpcError::new("bad_request", e.to_string()))?
        }
        None => cy::BeadConfig::default(),
    };
    let res = cy::normalize_beads(&s.data.frame, &cfg).map_err(err)?;
    for (idx, data) in &res.corrected {
        let Some(name) = s.data.frame.column(*idx).map(|c| c.meta.name.clone()) else {
            continue;
        };
        if let Some(orig) = s.data.frame.column(*idx).map(|c| c.data.clone()) {
            s.caches.backups.entry(name).or_insert(orig);
        }
        s.data
            .frame
            .set_column_data(*idx, data.clone())
            .map_err(err)?;
    }
    let flag = |v: &[bool]| {
        v.iter()
            .map(|&b| if b { 1.0 } else { 0.0 })
            .collect::<Vec<f32>>()
    };
    set_column(s, "Bead", flag(&res.is_bead))?;
    set_column(s, "BeadKeep", flag(&res.keep))?;
    s.caches.clear_derived();
    s.caches.comp.clear();
    if let Some(spec) = s.comp.clone() {
        recompute_comp(s, &spec)?;
    }
    RpcOut::json(&json!({
        "report": res.report,
        "corrected": res.corrected.iter().filter_map(|(i, _)| s.data.frame.column(*i).map(|c| c.meta.name.clone())).collect::<Vec<_>>(),
    }))
}

pub(crate) fn restore_columns(sess: &mut Session, req: SampleReq) -> Result<RpcOut, RpcError> {
    let s = sess.sample(&req.sample)?;
    let backups = std::mem::take(&mut s.caches.backups);
    for (name, data) in backups {
        if let Some(idx) = s.data.frame.column_index(&name) {
            s.data.frame.set_column_data(idx, data).map_err(err)?;
        }
    }
    s.caches.clear_derived();
    s.caches.comp.clear();
    if let Some(spec) = s.comp.clone() {
        recompute_comp(s, &spec)?;
    }
    RpcOut::json(&json!({}))
}

fn recompute_comp(
    s: &mut crate::rpc::Sample,
    spec: &flowstate_compensation::CompSpec,
) -> Result<(), RpcError> {
    let cols = flowstate_compensation::apply(&s.data.frame, spec).map_err(err)?;
    for (idx, data) in cols {
        if let Some(c) = s.data.frame.column(idx) {
            s.caches
                .comp
                .insert(c.meta.name.clone(), std::sync::Arc::new(data));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
pub(crate) struct DebarcodeReq {
    sample: String,
    /// `{n, m}` for an n-choose-m key, or explicit `rows` of 0/1.
    key: Value,
    channels: Vec<String>,
    #[serde(default)]
    cofactor: Option<f64>,
    #[serde(default)]
    sep_cutoff: Option<f64>,
    #[serde(default)]
    mahal_cutoff: Option<f64>,
}

pub(crate) fn debarcode(sess: &mut Session, req: DebarcodeReq) -> Result<RpcOut, RpcError> {
    use flowstate_cytof as cy;
    let s = sess.sample(&req.sample)?;
    let key = if let Some(rows) = req.key.get("rows").and_then(Value::as_array) {
        let rows: Vec<Vec<bool>> = rows
            .iter()
            .map(|r| {
                r.as_array()
                    .map(|a| a.iter().map(|v| v.as_i64().unwrap_or(0) != 0).collect())
                    .unwrap_or_default()
            })
            .collect();
        cy::BarcodeKey::new(rows).map_err(err)?
    } else {
        let n = req.key.get("n").and_then(Value::as_u64).unwrap_or(6) as usize;
        let m = req.key.get("m").and_then(Value::as_u64).unwrap_or(3) as usize;
        cy::BarcodeKey::from_choose(n, m).map_err(err)?
    };
    let cfg = cy::DebarcodeConfig {
        channels: req.channels,
        cofactor: req.cofactor.unwrap_or(5.0),
        sep_cutoff: req.sep_cutoff,
        mahal_cutoff: req.mahal_cutoff,
    };
    let res = cy::debarcode(&s.data.frame, &key, &cfg).map_err(err)?;
    let assign: Vec<f32> = res
        .assignment
        .iter()
        .map(|a| a.map_or(f32::NAN, |v| (v + 1) as f32))
        .collect();
    set_column(s, "Barcode", assign)?;
    set_column(s, "BC_separation", res.separation.clone())?;
    set_column(s, "BC_mahalanobis", res.mahalanobis.clone())?;
    s.caches.clear_derived();
    RpcOut::json(&json!({
        "counts": res.counts, "yields": res.yields,
        "sep_cutoff": res.sep_cutoff, "mahal_cutoff": res.mahal_cutoff,
        "n_barcodes": key.rows.len(),
    }))
}

#[derive(Deserialize)]
pub(crate) struct GaussReq {
    sample: String,
    #[serde(default)]
    filter: Option<Value>,
    #[serde(default)]
    n_mad: Option<f64>,
}

pub(crate) fn gaussian_filter(sess: &mut Session, req: GaussReq) -> Result<RpcOut, RpcError> {
    use flowstate_cytof as cy;
    let s = sess.sample(&req.sample)?;
    let filter: cy::GaussianFilter = match req.filter {
        Some(v) => {
            serde_json::from_value(v).map_err(|e| RpcError::new("bad_request", e.to_string()))?
        }
        None => cy::auto_gaussian_filter(&s.data.frame, req.n_mad.unwrap_or(4.0)),
    };
    let mask = cy::gaussian_filter(&s.data.frame, &filter).map_err(err)?;
    let keep: Vec<f32> = (0..s.data.frame.n_events())
        .map(|i| if mask.get(i) { 1.0 } else { 0.0 })
        .collect();
    let n_keep = mask.count();
    set_column(s, "GaussOK", keep)?;
    s.caches.clear_derived();
    RpcOut::json(&json!({ "filter": filter, "n_keep": n_keep }))
}

pub(crate) fn parse_wsp(bin: &[u8], gatingml: bool) -> Result<RpcOut, RpcError> {
    let xml = std::str::from_utf8(bin).map_err(|e| RpcError::new("bad_request", e.to_string()))?;
    let imp = if gatingml {
        flowstate_wsp::import_gatingml(xml)
    } else {
        flowstate_wsp::import_wsp(xml)
    }
    .map_err(|e| RpcError::new("wsp", e.to_string()))?;
    RpcOut::json(&imp)
}
