//! Derived-column helpers plus QC and CyTOF steps. Results become derived columns on each sample so
//! every view can gate and plot them (analysis runs live in `runjob`).

use flowstate_fcs::{ParamKind, ParamMeta};
use flowstate_frame::ColumnMeta;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::rpc::{ParamInfo, RpcError, RpcOut, Session, param_info};

#[derive(Deserialize)]
pub(crate) struct SampleReq {
    sample: String,
}

#[derive(Deserialize)]
pub(crate) struct DropReq {
    sample: String,
    names: Vec<String>,
}

fn err(e: impl std::fmt::Display) -> RpcError {
    RpcError::new("analysis", e.to_string())
}

pub(crate) fn set_column(
    s: &mut crate::rpc::Sample,
    name: &str,
    data: Vec<f32>,
) -> Result<(), RpcError> {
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
        "quality": res.quality,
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
        None => {
            let missing = cy::missing_gaussian_params(&s.data.frame);
            if !missing.is_empty() {
                return Err(RpcError::new(
                    "missing_channels",
                    cy::missing_gaussian_message(&missing),
                ));
            }
            cy::auto_gaussian_filter(&s.data.frame, req.n_mad.unwrap_or(4.0))
        }
    };
    if filter == cy::GaussianFilter::default() {
        return Err(RpcError::new(
            "bad_request",
            "Set at least one bound for the Gaussian filter.",
        ));
    }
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
