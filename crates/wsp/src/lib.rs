//! Import of FlowJo workspaces (`.wsp`, v10) and ISAC GatingML 2.0 documents into the engine's
//! gate and transform model (`docs/engineering/engine-api.md`).
//!
//! Three stages, mirroring `docs/engineering/wsp-format.md`:
//! 1. a typed, lossless-enough parse of the XML (`wsp::parse`, `gml::parse`);
//! 2. resolution of FlowJo/GatingML quirks (transform mapping, raw -> scale coordinates,
//!    `Comp-` prefixes, ellipse foci -> centre/axes, complements, boolean path references);
//! 3. emission of [`WspImport`], whose gates are `flowstate_gating::Gate<TransformSpec>` and
//!    serialise to exactly the JSON the engine RPC accepts.
//!
//! Nothing here panics on malformed input: every failure is a [`WspError`] or a warning.

#![forbid(unsafe_code)]

mod gml;
mod model;
mod shapes;
mod wsp;
mod xmlu;

pub use gml::import_gatingml;
pub use model::{
    ImportedComp, ImportedGate, ImportedGroup, ImportedSample, WspError, WspImport, decode_xml,
};
pub use wsp::import_wsp;
