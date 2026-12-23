//! Full-file reader: HEADER + TEXT + DATA -> `Dataset` (column-major f32 frame).
//!
//! Decoding policy (see docs/engineering/correctness-traps.md):
//! * integers are masked to `$PnR` (next power of two) before any other step;
//! * `$PnE` log decode (`10^(f1*v/range)*f2`, `f2 == 0 -> 1`) applies to integer data only;
//! * `$PnG` gain divides integer channels whose `$PnE` is `0,0`;
//! * float/double channels are taken verbatim (a non-zero `$PnE` or `$PnG` on F/D data is ignored with a warning);
//! * only the first dataset is read (`$NEXTDATA` is ignored).

use crate::{FcsError, FcsMeta, Keywords, Version};
use flowstate_frame::{ColumnMeta, EventFrame};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// Largest parameter count we accept; guards allocation on corrupt `$PAR`.
const MAX_PARAMS: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ParamKind {
    Scatter,
    Fluor,
    Time,
    Mass,
    Other,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParamMeta {
    /// 1-based `$Pn` index.
    pub index: usize,
    /// `$PnN` (made unique within the file if the file repeats a name).
    pub name: String,
    pub stain: Option<String>,
    /// `$PnR`; 0 when absent or unparseable.
    pub range: f64,
    pub kind: ParamKind,
    /// True when `$PnE` log decoding was applied to this channel.
    pub log_decoded: bool,
}

/// Spillover matrix as stored in the file. Row = fluorochrome (source), column = detector;
/// `values` is row-major `n*n`; compensated = observed * inverse(S).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Spillover {
    pub detectors: Vec<String>,
    pub values: Vec<f64>,
}

#[derive(Debug, Clone)]
pub struct Dataset {
    pub version: String,
    pub keywords: Keywords,
    pub frame: EventFrame,
    pub params: Vec<ParamMeta>,
    pub spillover: Option<Spillover>,
    /// Non-fatal oddities encountered while reading (offset discrepancies, ignored `$PnE` ...).
    pub warnings: Vec<String>,
}

#[derive(Clone, Copy)]
enum Codec {
    F32,
    F64,
    Uint { bits: u32, mask: Option<u64> },
}

struct Channel {
    codec: Codec,
    width: usize,
    offset: usize,
    perm: [usize; 8],
    /// `perm` is plain little / big endian (fast paths).
    le: bool,
    be: bool,
    log: Option<(f64, f64)>, // (f1/range, f2)
    gain: Option<f64>,
}

fn parse_f64(s: &str) -> Option<f64> {
    s.trim().parse::<f64>().ok().filter(|v| v.is_finite())
}

fn parse_usize_lenient(s: &str) -> Option<usize> {
    let t = s.trim();
    t.parse::<usize>().ok().or_else(|| {
        parse_f64(t)
            .filter(|v| *v >= 0.0 && v.fract() == 0.0)
            .map(|v| v as usize)
    })
}

fn parse_byteord(s: &str) -> Result<Vec<usize>, FcsError> {
    let bad = || FcsError::BadByteOrder(s.to_string());
    let list: Result<Vec<usize>, _> = s.split(',').map(|p| p.trim().parse::<usize>()).collect();
    let list = list.map_err(|_| bad())?;
    if list.is_empty() || list.len() > 8 || list.iter().any(|v| *v == 0 || *v > list.len()) {
        return Err(bad());
    }
    Ok(list)
}

/// Significance (0 = least significant) of the k-th byte read from the file, for a value of `width` bytes.
fn byte_perm(order: &[usize], width: usize) -> [usize; 8] {
    let mut perm = [0usize; 8];
    let mut seen = [false; 9];
    let is_perm = order.len() == width
        && order.iter().all(|&v| {
            let fresh = !seen[v];
            seen[v] = true;
            fresh
        });
    if is_perm {
        for (p, o) in perm.iter_mut().zip(order) {
            *p = o - 1;
        }
    } else {
        let little = order.first() <= order.last();
        for (k, p) in perm.iter_mut().enumerate().take(width) {
            *p = if little { k } else { width - 1 - k };
        }
    }
    perm
}

fn assemble(bytes: &[u8], perm: &[usize; 8]) -> u64 {
    let mut v = 0u64;
    for (k, b) in bytes.iter().enumerate() {
        v |= (*b as u64) << (8 * perm[k]);
    }
    v
}

/// Offsets of the DATA segment: first byte and (if known) last byte, both inclusive.
fn locate_data(
    meta: &FcsMeta,
    file_len: usize,
    needed: Option<usize>,
    warnings: &mut Vec<String>,
) -> Result<usize, FcsError> {
    let h = &meta.header;
    let kw_begin = meta
        .keywords
        .get("$BEGINDATA")
        .and_then(parse_usize_lenient);
    let fits = |b: usize| needed.is_none_or(|n| b.checked_add(n).is_some_and(|e| e <= file_len));
    let hdr_begin = (h.data_begin > 0 || h.data_end > 0).then_some(h.data_begin);
    match (hdr_begin, kw_begin) {
        (Some(hb), Some(kb)) if hb != kb => {
            warnings.push(format!(
                "DATA start differs: HEADER {hb} vs $BEGINDATA {kb}"
            ));
            // TEXT is authoritative for 3.x and the only source for large files; fall back if it cannot fit.
            let prefer_text = h.version != Version::Fcs2_0 || h.data_begin == 0;
            let (first, second) = if prefer_text { (kb, hb) } else { (hb, kb) };
            Ok(if fits(first) { first } else { second })
        }
        (Some(b), _) => Ok(b),
        (None, Some(b)) => Ok(b),
        (None, None) => Err(FcsError::MissingKeyword("$BEGINDATA")),
    }
}

fn classify(name: &str) -> ParamKind {
    let up = name.to_ascii_uppercase();
    if up.starts_with("FSC")
        || up.starts_with("SSC")
        || up.starts_with("BSC")
        || up.starts_with("FORWARD SCATTER")
        || up.starts_with("SIDE SCATTER")
        || up == "FS"
        || up == "SS"
        || up == "FS LIN"
        || up == "SS LIN"
    {
        return ParamKind::Scatter;
    }
    if up == "TIME" || up.starts_with("TIME ") {
        return ParamKind::Time;
    }
    if matches!(
        up.as_str(),
        "EVENT_LENGTH"
            | "CELL_LENGTH"
            | "CENTER"
            | "OFFSET"
            | "WIDTH"
            | "RESIDUAL"
            | "EVENT #"
            | "EVENT"
    ) {
        return ParamKind::Other;
    }
    if is_mass_like(name) || has_mass_tag(name) {
        return ParamKind::Mass;
    }
    ParamKind::Fluor
}

/// A metal tag inside a longer name: `pS6(Yb172)Dd`, `CD3(110:114)Dd` (HDCytoData, CATALYST),
/// `141Pr_CD3`, `CD3_Pr141Di`, `Yb172Di-pS6`. A tag in brackets may be a mass range of a
/// mass-cytometry channel group (110–114 Cd isotopes).
fn has_mass_tag(name: &str) -> bool {
    let mass = |s: &str| s.parse::<u32>().is_ok_and(|m| (60..=240).contains(&m));
    if let (Some(open), Some(close)) = (name.find('('), name.rfind(')'))
        && open < close
    {
        let inner = &name[open + 1..close];
        let after = &name[close + 1..];
        let range = inner.split(':').all(|p| p.len() >= 2 && mass(p));
        if (after.is_empty() || after == "Di" || after == "Dd") && (is_mass_like(inner) || range) {
            return true;
        }
    }
    name.split(['_', ' ', '-', '/'])
        .filter(|t| !t.is_empty() && t.len() < name.len())
        .any(|t| {
            if is_mass_like(t) {
                return true;
            }
            // mass first: 141Pr, 89Y, 191IrDi
            let d = t.bytes().take_while(u8::is_ascii_digit).count();
            if !(2..=3).contains(&d) || !mass(&t[..d]) {
                return false;
            }
            let rest = &t[d..];
            let rest = rest
                .strip_suffix("Di")
                .or_else(|| rest.strip_suffix("Dd"))
                .unwrap_or(rest);
            is_mass_like(&format!("{rest}{}", &t[..d]))
        })
}

/// Acquired on a mass cytometer (`$CYT` CyTOF, Helios, Hyperion, XT).
pub(crate) fn mass_cytometer(cyt: Option<&str>) -> bool {
    cyt.is_some_and(|c| {
        let c = c.to_ascii_lowercase();
        ["cytof", "helios", "hyperion"]
            .iter()
            .any(|k| c.contains(k))
    })
}

/// `classify`, plus: a low-resolution channel (`$PnR` <= 1024) whose name does not look like a
/// detector or fluorochrome is an instrument channel (Miltenyi `HDR-T`, CyFlow `DOUBLET`).
fn classify_param(name: &str, stain: Option<&str>, range: f64) -> ParamKind {
    let kind = classify(name);
    if kind != ParamKind::Fluor || range <= 0.0 || range > 1024.0 {
        return kind;
    }
    let up = name.trim().to_ascii_uppercase();
    let detector = ["-A", "-H", "-W", "-AREA", "-HEIGHT", "-WIDTH"]
        .iter()
        .any(|s| up.ends_with(s))
        || (up.starts_with("FL") && up[2..].starts_with(|c: char| c.is_ascii_digit()));
    const FLUORS: [&str; 16] = [
        "FITC", "PE", "APC", "PERCP", "BV", "BUV", "ALEXA", "AF", "PACIFIC", "CY5", "CY7", "GFP",
        "YFP", "RFP", "DAPI", "QDOT",
    ];
    let fluor = FLUORS.iter().any(|f| up.contains(f));
    let marker =
        stain.is_some_and(|s| !s.trim().is_empty() && !s.trim().eq_ignore_ascii_case(name.trim()));
    if detector || fluor || marker {
        ParamKind::Fluor
    } else {
        ParamKind::Other
    }
}

/// `Eu151Di`, `Ir191Di`, `Pt195`, `Gd155` ... element symbol + mass number (+ optional `Di`/`Dd`).
/// Without the detector suffix the symbol must be a common CyTOF isotope element.
fn is_mass_like(name: &str) -> bool {
    const ELEMENTS: [&str; 44] = [
        "Y", "Pd", "Cd", "In", "Sn", "I", "Xe", "Cs", "Ba", "La", "Ce", "Pr", "Nd", "Sm", "Eu",
        "Gd", "Tb", "Dy", "Ho", "Er", "Tm", "Yb", "Lu", "Ir", "Pt", "Au", "Hg", "Tl", "Pb", "Bi",
        "Rh", "Ru", "Os", "Ag", "Te", "Sb", "Re", "Hf", "Ta", "W", "Zr", "Nb", "Mo", "Ga",
    ];
    let b = name.as_bytes();
    if b.is_empty() || !b[0].is_ascii_uppercase() {
        return false;
    }
    let sym_len = if b.get(1).is_some_and(u8::is_ascii_lowercase) {
        2
    } else {
        1
    };
    let digits = b[sym_len..]
        .iter()
        .take_while(|c| c.is_ascii_digit())
        .count();
    if !(2..=3).contains(&digits) {
        return false;
    }
    let suffix = &name[sym_len + digits..];
    let mass: u32 = name[sym_len..sym_len + digits].parse().unwrap_or(0);
    if !(60..=240).contains(&mass) {
        return false;
    }
    match suffix {
        "Di" | "Dd" => true,
        "" => ELEMENTS.contains(&&name[..sym_len]),
        _ => false,
    }
}

fn parse_spillover(
    kw: &Keywords,
    names: &[String],
    warnings: &mut Vec<String>,
) -> Option<Spillover> {
    for key in ["$SPILLOVER", "$SPILL", "SPILL", "SPILLOVER"] {
        let Some(raw) = kw.get(key) else { continue };
        let parts: Vec<&str> = raw.split(',').map(str::trim).collect();
        let n = parts.first().and_then(|p| p.parse::<usize>().ok())?;
        // n is the file's word: bounded before it is squared (n × n wraps in a 32-bit engine)
        if n == 0 || n > MAX_PARAMS || parts.len() != 1 + n + n * n {
            warnings.push(format!("{key} malformed (n={n}, tokens={})", parts.len()));
            return None;
        }
        let detectors: Vec<String> = parts[1..=n].iter().map(|s| s.to_string()).collect();
        let values: Option<Vec<f64>> = parts[n + 1..].iter().map(|s| parse_f64(s)).collect();
        return match values {
            Some(values) => Some(Spillover { detectors, values }),
            None => {
                warnings.push(format!("{key} has non-numeric values"));
                None
            }
        };
    }
    if let Some(raw) = kw.get("$COMP") {
        // FCS 3.0: n, then n*n values; applies to the first n parameters in file order.
        let parts: Vec<&str> = raw.split(',').map(str::trim).collect();
        let n = parts.first().and_then(|p| p.parse::<usize>().ok())?;
        if n == 0 || n > MAX_PARAMS || parts.len() != 1 + n * n || names.len() < n {
            warnings.push("$COMP malformed".to_string());
            return None;
        }
        let values: Option<Vec<f64>> = parts[1..].iter().map(|s| parse_f64(s)).collect();
        return values.map(|values| Spillover {
            detectors: names[..n].to_vec(),
            values,
        });
    }
    None
}

/// Read one FCS file completely.
pub fn read(bytes: &[u8]) -> Result<Dataset, FcsError> {
    let mut d = Decoder::begin(bytes, bytes.len())?;
    let (a, b) = d.data_range();
    d.push(&bytes[a..b]);
    d.finish()
}

/// Streaming reader: `begin` parses HEADER + TEXT from the start of the file, `push` takes the DATA
/// segment in consecutive pieces of any size, `finish` builds the dataset. Only the decoded columns
/// are held, never the whole file.
pub struct Decoder {
    meta: FcsMeta,
    params: Vec<ParamMeta>,
    channels: Vec<Channel>,
    stride: usize,
    n_events: usize,
    data_begin: usize,
    /// Keep every `step`-th event (1 = all).
    step: usize,
    /// Rows of the DATA segment seen so far (kept or not).
    rows: usize,
    cols: Vec<Vec<f32>>,
    /// Bytes of a row split across two pieces.
    carry: Vec<u8>,
    warnings: Vec<String>,
}

impl Decoder {
    /// `head` is the start of the file and must contain HEADER and TEXT; `file_len` is the full size.
    pub fn begin(head: &[u8], file_len: usize) -> Result<Self, FcsError> {
        begin(head, file_len)
    }

    /// Keep only every `step`-th event (an evenly spread subsample of a file too large to hold).
    pub fn every(mut self, step: usize) -> Self {
        self.step = step.max(1);
        for c in &mut self.cols {
            *c = Vec::with_capacity(self.n_events.div_ceil(self.step));
        }
        self
    }

    /// The DATA segment as a half-open byte range of the file.
    pub fn data_range(&self) -> (usize, usize) {
        (
            self.data_begin,
            self.data_begin + self.n_events * self.stride,
        )
    }

    /// Events in the file.
    pub fn n_events(&self) -> usize {
        self.n_events
    }

    /// Events kept (all of them unless `every` subsamples).
    pub fn n_kept(&self) -> usize {
        self.n_events.div_ceil(self.step)
    }

    /// Events decoded so far.
    pub fn decoded(&self) -> usize {
        self.cols.first().map_or(0, Vec::len)
    }

    /// Decode the next bytes of the DATA segment; bytes past the last event are ignored.
    pub fn push(&mut self, mut bytes: &[u8]) {
        let stride = self.stride;
        if !self.carry.is_empty() {
            let take = (stride - self.carry.len()).min(bytes.len());
            self.carry.extend_from_slice(&bytes[..take]);
            bytes = &bytes[take..];
            if self.carry.len() < stride {
                return;
            }
            let row = std::mem::take(&mut self.carry);
            self.row(&row);
        }
        let room = self.n_events - self.rows;
        let rows = (bytes.len() / stride).min(room);
        for r in 0..rows {
            self.row(&bytes[r * stride..(r + 1) * stride]);
        }
        if rows < room {
            self.carry.extend_from_slice(&bytes[rows * stride..]);
        }
    }

    fn row(&mut self, row: &[u8]) {
        if self.rows >= self.n_events {
            return;
        }
        self.rows += 1;
        if !(self.rows - 1).is_multiple_of(self.step) {
            return;
        }
        for (ch, col) in self.channels.iter().zip(self.cols.iter_mut()) {
            col.push(decode_value(&row[ch.offset..ch.offset + ch.width], ch));
        }
    }

    pub fn finish(self) -> Result<Dataset, FcsError> {
        if self.rows < self.n_events {
            return Err(FcsError::DataOutOfRange {
                begin: self.data_begin,
                needed: self.n_events * self.stride,
                file_len: self.data_begin + self.rows * self.stride + self.carry.len(),
            });
        }
        let n_kept = self.n_kept();
        let Self {
            meta,
            params,
            cols,
            mut warnings,
            step,
            n_events,
            ..
        } = self;
        if step > 1 {
            warnings.push(format!(
                "subsampled: every {step}th event kept ({n_kept} of {n_events})"
            ));
        }
        // NaN and ±Inf cannot be plotted or gated: say which channels have them.
        for (p, col) in params.iter().zip(&cols) {
            let bad = col.iter().filter(|v| !v.is_finite()).count();
            if bad > 0 && bad == col.len() {
                warnings.push(format!("{}: all values are NaN or infinite", p.name));
            } else if bad > 0 {
                warnings.push(format!(
                    "{}: {} event{} NaN or infinite values (not shown in plots)",
                    p.name,
                    crate::group(bad),
                    if bad == 1 { " has" } else { "s have" }
                ));
            }
        }
        let kw = &meta.keywords;
        let mut frame = EventFrame::new(n_kept);
        for (p, col) in params.iter().zip(cols) {
            frame.push_column(
                ColumnMeta {
                    name: p.name.clone(),
                    stain: p.stain.clone(),
                    range: (p.range > 0.0).then_some(p.range),
                },
                col,
            )?;
        }
        // Files FlowState exported already compensated carry no matrix to apply again.
        let spillover = if kw.get("FLOWSTATE_COMPENSATED").map(str::trim) == Some("1") {
            None
        } else {
            parse_spillover(
                kw,
                &params.iter().map(|p| p.name.clone()).collect::<Vec<_>>(),
                &mut warnings,
            )
        };
        Ok(Dataset {
            version: meta.header.version_str.clone(),
            keywords: meta.keywords.clone(),
            frame,
            params,
            spillover,
            warnings,
        })
    }
}

fn begin(head: &[u8], file_len: usize) -> Result<Decoder, FcsError> {
    let meta = FcsMeta::parse(head)?;
    let kw = &meta.keywords;
    let mut warnings = Vec::new();

    if let Some(mode) = kw.get("$MODE")
        && !mode.trim().eq_ignore_ascii_case("L")
    {
        return Err(FcsError::UnsupportedMode(mode.trim().to_string()));
    }
    // Supplemental TEXT is not read: say so, since a spillover matrix or stain names kept there
    // would otherwise go missing without a word.
    let stext = |k: &str| kw.get(k).and_then(parse_usize_lenient).unwrap_or(0);
    let (sb, se) = (stext("$BEGINSTEXT"), stext("$ENDSTEXT"));
    if se > sb && (sb, se) != (meta.header.text_begin, meta.header.text_end) {
        warnings.push(
            "the file has a supplemental TEXT segment, which is not read: keywords stored only there (a spillover matrix, for one) are missing".to_string(),
        );
    }
    let n_params = meta.n_params()?;
    if n_params == 0 || n_params > MAX_PARAMS {
        return Err(FcsError::BadKeyword {
            key: "$PAR".into(),
            value: format!(
                "{} (not a plausible parameter count)",
                crate::group(n_params)
            ),
        });
    }
    let datatype = kw.required("$DATATYPE")?.trim().to_ascii_uppercase();
    let byteord = parse_byteord(kw.required("$BYTEORD")?)?;
    let tot_kw = kw.get("$TOT").and_then(parse_usize_lenient);

    // Per-parameter descriptors.
    let mut params = Vec::with_capacity(n_params);
    let mut channels = Vec::with_capacity(n_params);
    let mut seen_names: HashSet<String> = HashSet::new();
    let mut next_suffix: HashMap<String, usize> = HashMap::new();
    let mut stride = 0usize;
    for n in 1..=n_params {
        let raw_name = kw
            .get(&format!("$P{n}N"))
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let mut name = raw_name.map_or_else(|| format!("P{n}"), str::to_string);
        if seen_names.contains(&name) {
            // the next suffix to try is remembered per name: thousands of parameters with one
            // name are then renamed in one pass, not probed from _2 each time
            let k = next_suffix.entry(name.clone()).or_insert(2);
            while seen_names.contains(&format!("{name}_{k}")) {
                *k += 1;
            }
            let k = *k;
            warnings.push(format!(
                "two parameters are named {name:?}: parameter {n} was renamed {name}_{k} (gates and templates that use the name refer to the first)"
            ));
            name = format!("{name}_{k}");
        }
        seen_names.insert(name.clone());
        let range = kw
            .get(&format!("$P{n}R"))
            .and_then(parse_f64)
            .unwrap_or(0.0);
        let bits_kw = kw.get(&format!("$P{n}B")).and_then(parse_usize_lenient);
        // FCS 3.2 lets one parameter differ from $DATATYPE (an integer Time beside float signals).
        let own_type = kw
            .get(&format!("$P{n}DATATYPE"))
            .map(|s| s.trim().to_ascii_uppercase())
            .filter(|s| !s.is_empty());
        let (codec, width) = match own_type.as_deref().unwrap_or(datatype.as_str()) {
            "F" => {
                if let Some(b) = bits_kw.filter(|b| *b != 32) {
                    warnings.push(format!(
                        "{name}: $P{n}B={b} disagrees with 32-bit float data (datatype F); read as 32-bit"
                    ));
                }
                (Codec::F32, 4)
            }
            "D" => {
                if let Some(b) = bits_kw.filter(|b| *b != 64) {
                    warnings.push(format!(
                        "{name}: $P{n}B={b} disagrees with 64-bit float data (datatype D); read as 64-bit"
                    ));
                }
                (Codec::F64, 8)
            }
            "I" => {
                let bits = bits_kw.ok_or_else(|| FcsError::BadKeyword {
                    key: format!("$P{n}B"),
                    value: "missing".into(),
                })?;
                if !matches!(bits, 8 | 16 | 32 | 64) {
                    return Err(FcsError::UnsupportedBits { param: n, bits });
                }
                let mask = (range >= 2.0 && range < 2f64.powi(bits as i32))
                    .then(|| (range.ceil() as u64).checked_next_power_of_two())
                    .flatten()
                    .map(|p| p - 1)
                    .filter(|m| *m != 0);
                (
                    Codec::Uint {
                        bits: bits as u32,
                        mask,
                    },
                    bits / 8,
                )
            }
            other => return Err(FcsError::UnsupportedDatatype(other.to_string())),
        };
        let is_int = matches!(codec, Codec::Uint { .. });
        let amp = kw.get(&format!("$P{n}E")).map(|s| {
            let mut it = s.split(',').map(|p| parse_f64(p).unwrap_or(0.0));
            (it.next().unwrap_or(0.0), it.next().unwrap_or(0.0))
        });
        let (f1, f2) = amp.unwrap_or((0.0, 0.0));
        let mut log = None;
        if f1 > 0.0 {
            if !is_int {
                warnings.push(format!("$P{n}E={f1},{f2} on float data ignored"));
            } else if range > 0.0 {
                log = Some((f1 / range, if f2 == 0.0 { 1.0 } else { f2 }));
            } else {
                return Err(FcsError::BadKeyword {
                    key: format!("$P{n}R"),
                    value: "missing (needed for $PnE log decode)".into(),
                });
            }
        }
        let mut gain = None;
        if let Some(g) = kw.get(&format!("$P{n}G")).and_then(parse_f64)
            && g > 0.0
            && (g - 1.0).abs() > f64::EPSILON
        {
            if classify(&name) == ParamKind::Time {
                warnings.push(format!("$P{n}G={g} on the time channel ignored"));
            } else if is_int && f1 == 0.0 {
                gain = Some(g);
            } else {
                warnings.push(format!("$P{n}G={g} ignored (float data or log channel)"));
            }
        }
        channels.push(Channel {
            codec,
            width,
            offset: stride,
            perm: byte_perm(&byteord, width),
            le: false,
            be: false,
            log,
            gain,
        });
        stride += width;
        params.push(ParamMeta {
            index: n,
            name: name.clone(),
            stain: kw
                .get(&format!("$P{n}S"))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            range,
            kind: match classify_param(&name, kw.get(&format!("$P{n}S")), range) {
                // every marker channel of a mass cytometer is a mass channel, whatever its name
                ParamKind::Fluor if mass_cytometer(kw.get("$CYT")) => ParamKind::Mass,
                k => k,
            },
            log_decoded: log.is_some(),
        });
    }

    // Locate DATA.
    let needed = tot_kw.and_then(|t| t.checked_mul(stride));
    let begin = locate_data(&meta, file_len, needed, &mut warnings)?;
    let n_events = match tot_kw {
        Some(t) => t,
        None => {
            let end = [
                meta.header.data_end,
                kw.get("$ENDDATA")
                    .and_then(parse_usize_lenient)
                    .unwrap_or(0),
            ]
            .into_iter()
            .max()
            .unwrap_or(0);
            // without $TOT the events are counted from the data segment, which must lie in the file
            let Some(len) = end
                .checked_sub(begin)
                .and_then(|d| d.checked_add(1))
                .filter(|_| end < file_len)
            else {
                return Err(FcsError::MissingKeyword("$TOT"));
            };
            let n = len / stride;
            if let Some(raw) = kw.get("$TOT") {
                warnings.push(format!(
                    "$TOT is unreadable ({:?}); counted {} events from the data segment",
                    raw.trim(),
                    crate::group(n)
                ));
            }
            n
        }
    };
    let total = n_events
        .checked_mul(stride)
        .ok_or(FcsError::DataOutOfRange {
            begin,
            needed: usize::MAX,
            file_len,
        })?;
    if begin.checked_add(total).is_none_or(|e| e > file_len) {
        let hdr = meta.header.data_begin;
        let txt = kw.get("$BEGINDATA").and_then(parse_usize_lenient);
        if let Some(t) = txt.filter(|t| hdr > 0 && *t != hdr) {
            return Err(FcsError::DataStartMismatch {
                header: hdr,
                text: t,
            });
        }
        return Err(FcsError::DataOutOfRange {
            begin,
            needed: total,
            file_len,
        });
    }
    // The DATA segment's declared length must match $TOT × the event width, or every event after
    // the first would be read shifted across channels.
    if tot_kw.is_some() && n_events > 0 {
        let hdr_end = (meta.header.data_begin == begin && meta.header.data_end > 0)
            .then_some(meta.header.data_end);
        let end = hdr_end.or_else(|| kw.get("$ENDDATA").and_then(parse_usize_lenient));
        if let Some(end) = end.filter(|e| *e >= begin) {
            let data_len = end - begin + 1;
            // an inclusive/exclusive slip of a byte or two is common and harmless
            if data_len > total && data_len - total >= n_events.max(8) {
                return Err(FcsError::ParamMismatch {
                    n_params,
                    stride,
                    n_events,
                    data_len,
                });
            }
            if total > data_len + 1 {
                warnings.push(format!(
                    "$ENDDATA says the data has {} bytes but $TOT × parameters need {}; read {} bytes",
                    crate::group(data_len),
                    crate::group(total),
                    crate::group(total)
                ));
            }
        }
    }
    for ch in &mut channels {
        ch.le = (0..ch.width).all(|k| ch.perm[k] == k);
        ch.be = (0..ch.width).all(|k| ch.perm[k] == ch.width - 1 - k);
    }
    let cols = params
        .iter()
        .map(|_| Vec::with_capacity(n_events))
        .collect();
    Ok(Decoder {
        meta,
        params,
        channels,
        stride,
        n_events,
        data_begin: begin,
        step: 1,
        rows: 0,
        cols,
        carry: Vec::with_capacity(stride),
        warnings,
    })
}

#[inline]
fn decode_value(raw: &[u8], ch: &Channel) -> f32 {
    match ch.codec {
        Codec::F32 => {
            let a = [raw[0], raw[1], raw[2], raw[3]];
            if ch.le {
                f32::from_le_bytes(a)
            } else if ch.be {
                f32::from_be_bytes(a)
            } else {
                f32::from_bits(assemble(raw, &ch.perm) as u32)
            }
        }
        Codec::F64 => {
            let bits = if ch.le {
                u64::from_le_bytes([
                    raw[0], raw[1], raw[2], raw[3], raw[4], raw[5], raw[6], raw[7],
                ])
            } else if ch.be {
                u64::from_be_bytes([
                    raw[0], raw[1], raw[2], raw[3], raw[4], raw[5], raw[6], raw[7],
                ])
            } else {
                assemble(raw, &ch.perm)
            };
            f64::from_bits(bits) as f32
        }
        Codec::Uint { bits, mask } => {
            let mut u = assemble(raw, &ch.perm);
            if bits < 64 {
                u &= (1u64 << bits) - 1;
            }
            if let Some(m) = mask {
                u &= m;
            }
            let mut x = u as f64;
            if let Some((f1_over_r, f2)) = ch.log {
                x = libm::pow(10.0, f1_over_r * x) * f2;
            } else if let Some(g) = ch.gain {
                x /= g;
            }
            x as f32
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mass_names() {
        for n in ["Eu151Di", "Ir191Di", "Pt195", "Gd155Di", "Y89Di"] {
            assert_eq!(classify(n), ParamKind::Mass, "{n}");
        }
        for n in [
            "pS6(Yb172)Dd",
            "CD3(110:114)Dd",
            "CD45(In115)Dd",
            "DNA-1(Ir191)Dd",
            "141Pr_CD3",
            "89Y_CD45",
            "CD3_Pr141Di",
            "Yb172Di-pS6",
        ] {
            assert_eq!(classify(n), ParamKind::Mass, "{n}");
        }
        for n in [
            "CD3",
            "FITC-A",
            "PE",
            "Alexa 488",
            "CD45RA",
            "B220",
            "BV421-A",
            "IL2 BV421 FLR-A",
            "PE-Cy5.5-A",
            "Qdot605-A",
            "BUV395-A",
            "CD8 PerCP-Cy55 FLR-A",
            "AF647",
            "APC-R700-A",
            "V500-A",
            "CD4 (clone RPA-T4)",
        ] {
            assert_eq!(classify(n), ParamKind::Fluor, "{n}");
        }
        assert!(mass_cytometer(Some("CyTOF")));
        assert!(mass_cytometer(Some("Helios 2")));
        assert!(!mass_cytometer(Some("LSRII")));
        assert!(!mass_cytometer(None));
        assert_eq!(classify("FSC-A"), ParamKind::Scatter);
        assert_eq!(classify("Time"), ParamKind::Time);
        assert_eq!(classify("Event_length"), ParamKind::Other);
        assert_eq!(classify("Center"), ParamKind::Other);
    }

    #[test]
    fn low_range_instrument_channels() {
        assert_eq!(
            classify_param("HDR-T", Some("HDR-T"), 32.0),
            ParamKind::Other
        );
        assert_eq!(
            classify_param("DOUBLET", Some("DOUBLET"), 255.0),
            ParamKind::Other
        );
        for n in ["FL1-H", "V2-A", "B1-W", "FL4"] {
            assert_eq!(classify_param(n, None, 1024.0), ParamKind::Fluor, "{n}");
        }
        assert_eq!(classify_param("X", Some("CD3"), 1024.0), ParamKind::Fluor);
        assert_eq!(classify_param("DOUBLET", None, 262144.0), ParamKind::Fluor);
        assert_eq!(classify_param("FSC-H", None, 1024.0), ParamKind::Scatter);
    }

    #[test]
    fn byte_orders() {
        assert_eq!(byte_perm(&[1, 2, 3, 4], 4)[..4], [0, 1, 2, 3]);
        assert_eq!(byte_perm(&[4, 3, 2, 1], 4)[..4], [3, 2, 1, 0]);
        assert_eq!(byte_perm(&[3, 4, 1, 2], 4)[..4], [2, 3, 0, 1]);
        assert_eq!(byte_perm(&[1, 2, 3, 4], 2)[..2], [0, 1]);
        assert_eq!(byte_perm(&[4, 3, 2, 1], 2)[..2], [1, 0]);
    }
}
