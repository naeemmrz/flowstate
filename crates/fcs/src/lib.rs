//! FCS 2.0/3.0/3.1 reader and writer: HEADER, TEXT keywords, DATA decoding (`read`) and export (`write_fcs`).

#![forbid(unsafe_code)]

pub mod dataset;
pub mod header;
pub mod text;
pub mod write;

pub use dataset::{Dataset, Decoder, ParamKind, ParamMeta, Spillover, read};
pub use header::{Header, Version};
pub use text::Keywords;
pub use write::{write_csv, write_fcs};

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
    #[error("unsupported $DATATYPE {0:?} (only I, F and D are supported)")]
    UnsupportedDatatype(String),
    #[error("unsupported $MODE {0:?} (only list mode L is supported)")]
    UnsupportedMode(String),
    #[error("parameter {param} has unsupported bit width {bits} (supported: 8, 16, 32, 64)")]
    UnsupportedBits { param: usize, bits: usize },
    #[error("invalid $BYTEORD {0:?}")]
    BadByteOrder(String),
    #[error("DATA segment needs {needed} bytes from offset {begin} but the file has {file_len}")]
    DataOutOfRange {
        begin: usize,
        needed: usize,
        file_len: usize,
    },
    #[error(transparent)]
    Frame(#[from] flowstate_frame::FrameError),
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
