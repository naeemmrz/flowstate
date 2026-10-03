//! FCS file reader. M0 parses HEADER and TEXT (keywords); DATA decoding for
//! `$DATATYPE` I/F/D/A with all byte orders lands in M1 alongside golden tests.

#![forbid(unsafe_code)]

pub mod header;
pub mod text;

pub use header::{Header, Version};
pub use text::Keywords;

#[derive(Debug, thiserror::Error)]
pub enum FcsError {
    #[error("file too short for an FCS header ({0} bytes)")]
    TooShort(usize),
    #[error("not an FCS file: version field {0:?}")]
    BadMagic(String),
    #[error("invalid offset field {field}: {value:?}")]
    BadOffset { field: &'static str, value: String },
    #[error("TEXT segment [{begin}, {end}] is outside the file ({len} bytes)")]
    TextOutOfRange {
        begin: usize,
        end: usize,
        len: usize,
    },
    #[error("TEXT segment is empty")]
    EmptyText,
    #[error("keyword {0:?} has no value")]
    DanglingKeyword(String),
    #[error("required keyword {0} missing")]
    MissingKeyword(&'static str),
    #[error("keyword {key} has unparseable value {value:?}")]
    BadKeyword { key: String, value: String },
}

/// Parsed HEADER + TEXT of one dataset (DATA is not decoded).
#[derive(Debug, Clone)]
pub struct FcsMeta {
    pub header: Header,
    pub keywords: Keywords,
}

impl FcsMeta {
    pub fn parse(bytes: &[u8]) -> Result<Self, FcsError> {
        let header = Header::parse(bytes)?;
        let (b, e) = (header.text_begin, header.text_end);
        if e < b || e >= bytes.len() {
            return Err(FcsError::TextOutOfRange {
                begin: b,
                end: e,
                len: bytes.len(),
            });
        }
        let keywords = Keywords::parse(&bytes[b..=e])?;
        Ok(Self { header, keywords })
    }

    pub fn n_params(&self) -> Result<usize, FcsError> {
        self.keywords.required_usize("$PAR")
    }

    pub fn n_events(&self) -> Result<usize, FcsError> {
        self.keywords.required_usize("$TOT")
    }
}
