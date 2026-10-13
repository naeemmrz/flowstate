use std::collections::BTreeMap;

use flowstate_gating::Gate;
use flowstate_transform::TransformSpec;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum WspError {
    #[error("not well-formed XML: {0}")]
    Xml(String),
    #[error("not a {expected} document (root element is <{found}>)")]
    WrongRoot {
        expected: &'static str,
        found: String,
    },
    #[error("invalid document: {0}")]
    Invalid(String),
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
