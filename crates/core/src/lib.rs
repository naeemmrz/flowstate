//! `flowstate-core` is the only public API. `flowstate-wasm` (browser) and the Tauri
//! app (desktop) are thin transports over it; the UI never depends on which one it has.

#![forbid(unsafe_code)]

pub mod analysis;
pub mod job;
pub mod rng;
pub mod rpc;
pub mod runjob;

pub use flowstate_compensation as compensation;
pub use flowstate_fcs as fcs;
pub use flowstate_frame as frame;
pub use flowstate_gating as gating;
pub use flowstate_stats as stats;
pub use flowstate_transform as transform;

pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Smoke-test entry point used by the M0 "Hello from Rust" command.
pub fn hello(name: &str) -> String {
    format!("Hello, {name}! FlowState engine v{ENGINE_VERSION} is alive.")
}

/// Summarise an FCS file's HEADER + TEXT without decoding events.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct FcsSummary {
    pub version: String,
    pub n_params: usize,
    pub n_events: usize,
    pub datatype: Option<String>,
    pub byteord: Option<String>,
    pub cytometer: Option<String>,
    pub parameters: Vec<ParamSummary>,
    pub n_keywords: usize,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ParamSummary {
    pub index: usize,
    pub name: String,
    pub stain: Option<String>,
    pub range: Option<String>,
    pub bits: Option<String>,
    pub amplification: Option<String>,
}

pub fn summarize_fcs(bytes: &[u8]) -> Result<FcsSummary, fcs::FcsError> {
    let meta = fcs::FcsMeta::parse(bytes)?;
    let n_params = meta.n_params()?;
    let kw = &meta.keywords;
    let parameters = (1..=n_params)
        .map(|n| ParamSummary {
            index: n,
            name: kw.param_name(n).unwrap_or("").to_string(),
            stain: kw.get(&format!("$P{n}S")).map(str::to_string),
            range: kw.get(&format!("$P{n}R")).map(str::to_string),
            bits: kw.get(&format!("$P{n}B")).map(str::to_string),
            amplification: kw.get(&format!("$P{n}E")).map(str::to_string),
        })
        .collect();
    Ok(FcsSummary {
        version: meta.header.version_str.clone(),
        n_params,
        n_events: meta.n_events()?,
        datatype: kw.get("$DATATYPE").map(str::to_string),
        byteord: kw.get("$BYTEORD").map(str::to_string),
        cytometer: kw.get("$CYT").map(str::to_string),
        parameters,
        n_keywords: kw.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_mentions_version() {
        assert!(hello("world").contains(ENGINE_VERSION));
    }

    #[test]
    fn summarize_minimal_file() {
        let text = b"/$PAR/2/$TOT/5/$P1N/FSC-A/$P2N/SSC-A/$P2S/Side/$DATATYPE/F/$BYTEORD/1,2,3,4/";
        let mut f = b"FCS3.1    ".to_vec();
        let tb = 58;
        let te = tb + text.len() - 1;
        f.extend_from_slice(format!("{tb:>8}{te:>8}{:>8}{:>8}{:>8}{:>8}", 0, 0, 0, 0).as_bytes());
        f.extend_from_slice(text);
        f.push(0);
        let s = summarize_fcs(&f).unwrap();
        assert_eq!((s.n_params, s.n_events), (2, 5));
        assert_eq!(s.parameters[1].stain.as_deref(), Some("Side"));
    }
}
