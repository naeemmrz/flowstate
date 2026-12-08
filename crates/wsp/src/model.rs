use std::collections::BTreeMap;

use flowstate_gating::Gate;
use flowstate_transform::TransformSpec;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum WspError {
    #[error("{}", xml_message(.0))]
    Xml(String),
    #[error(
        "this is not a {expected} file (it starts with <{found}>); check that you picked the right file"
    )]
    WrongRoot {
        expected: &'static str,
        found: String,
    },
    #[error("{0}")]
    Invalid(String),
}

/// What to do about an XML error, with the parser's text in brackets.
fn xml_message(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("dtd") {
        format!(
            "the file declares a DTD (entities), which FlowState does not read for safety; re-save the workspace from FlowJo ({raw})"
        )
    } else if lower.contains("unexpected end of stream") || lower.contains("unexpected end") {
        format!(
            "the file is truncated (the XML ends early): copy it again, or re-save it from FlowJo ({raw})"
        )
    } else {
        format!(
            "the file is not a readable workspace (broken XML): it may be damaged or not a .wsp at all; re-save it from FlowJo ({raw})"
        )
    }
}

/// XML text of a workspace file: UTF-8 (with or without a BOM) or UTF-16 (with a BOM, or
/// detected from the `<?xml` prolog).
pub fn decode_xml(bytes: &[u8]) -> Result<std::borrow::Cow<'_, str>, WspError> {
    use std::borrow::Cow;
    let utf16 = |b: &[u8], le: bool| -> Result<Cow<'_, str>, WspError> {
        let units: Vec<u16> = b
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| {
                if le {
                    u16::from_le_bytes([c[0], c[1]])
                } else {
                    u16::from_be_bytes([c[0], c[1]])
                }
            })
            .collect();
        String::from_utf16(&units)
            .map(Cow::Owned)
            .map_err(|_| WspError::Invalid("the file says it is UTF-16 text but is not readable as such; re-save it from FlowJo".into()))
    };
    match bytes {
        [0xEF, 0xBB, 0xBF, rest @ ..] => std::str::from_utf8(rest)
            .map(Cow::Borrowed)
            .map_err(|_| not_text()),
        [0xFF, 0xFE, rest @ ..] => utf16(rest, true),
        [0xFE, 0xFF, rest @ ..] => utf16(rest, false),
        [b'<', 0, ..] => utf16(bytes, true),
        [0, b'<', ..] => utf16(bytes, false),
        _ => std::str::from_utf8(bytes)
            .map(Cow::Borrowed)
            .map_err(|_| not_text()),
    }
}

fn not_text() -> WspError {
    WspError::Invalid(
        "the file is not text (it is binary, or in an encoding FlowState cannot read): it is not a workspace, or it is damaged".into(),
    )
}

/// A spillover matrix in the engine's `CompSpec` shape: `values` is row-major `n*n`,
/// row = fluorochrome (source), column = detector; compensated = observed * inverse(S).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportedComp {
    pub name: String,
    pub detectors: Vec<String>,
    pub values: Vec<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportedGate {
    pub gate: Gate<TransformSpec>,
    /// Population path as FlowJo shows it, e.g. `Time/Singlets/CD3+` (GatingML: the gate id).
    pub path: String,
    /// FlowJo group that owns the gate; `None` for a sample-specific (tailored/custom) gate.
    pub owning_group: Option<String>,
    /// Events FlowJo recorded for this population (`<Population count>`), for verification.
    pub expected_count: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportedSample {
    pub name: String,
    pub sample_id: String,
    pub uri: Option<String>,
    pub keywords: BTreeMap<String, String>,
    pub groups: Vec<String>,
    pub compensation: Option<ImportedComp>,
    /// Transform per `$PnN`, in engine form.
    pub transforms: BTreeMap<String, TransformSpec>,
    /// Gates in tree order (parents before children).
    pub gates: Vec<ImportedGate>,
    /// Total events FlowJo recorded for the sample node.
    pub expected_total: Option<u64>,
    /// `gate id -> FlowJo event count`.
    pub counts: BTreeMap<String, u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportedGroup {
    pub name: String,
    pub samples: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WspImport {
    /// `flowjo-wsp` or `gating-ml`.
    pub format: String,
    pub workspace_name: String,
    pub flowjo_version: Option<String>,
    pub samples: Vec<ImportedSample>,
    pub groups: Vec<ImportedGroup>,
    pub warnings: Vec<String>,
    /// Gates on Time are already in raw ticks: a FlowJo workspace (converted with `$TIMESTEP`) or
    /// FlowState's own Gating-ML. Other Gating-ML writers (FlowKit, FlowJo) give Time in seconds.
    #[serde(default)]
    pub time_in_ticks: bool,
}

/// Collects warnings, deduplicating by key so a workspace with 200 samples does not repeat itself.
#[derive(Default)]
pub(crate) struct Warnings {
    seen: std::collections::HashSet<String>,
    pub list: Vec<String>,
}

impl Warnings {
    pub fn once(&mut self, key: impl Into<String>, msg: impl Into<String>) {
        if self.seen.insert(key.into()) {
            self.list.push(msg.into());
        }
    }
    pub fn warn(&mut self, msg: impl Into<String>) {
        self.list.push(msg.into());
    }
}
