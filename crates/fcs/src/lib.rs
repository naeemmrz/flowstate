//! FCS 2.0/3.0/3.1 reader and writer: HEADER, TEXT keywords, DATA decoding (`read`) and export (`write_fcs`).

#![forbid(unsafe_code)]

pub mod dataset;
pub mod header;
pub mod text;
pub mod write;

pub use dataset::{Dataset, Decoder, ParamKind, ParamMeta, Spillover, read};
pub use header::{Header, Version};
pub use text::Keywords;
pub use write::{format_g9, write_csv, write_csv_with, write_fcs};

#[derive(Debug, thiserror::Error)]
pub enum FcsError {
    #[error("the file is too short for an FCS header ({0} bytes): it is empty or truncated")]
    TooShort(usize),
    #[error("not an FCS file: version field {0:?}")]
    BadMagic(String),
    #[error("invalid offset field {field}: {value:?}")]
    BadOffset { field: &'static str, value: String },
    #[error(
        "the file is truncated or its header is damaged: the TEXT segment (bytes {}–{}) lies outside the file ({} bytes)",
        group(*.begin), group(*.end), group(*.len)
    )]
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
    #[error("corrupt header: keyword {key} has the unreadable value {value:?}")]
    BadKeyword { key: String, value: String },
    #[error("unsupported $DATATYPE {0:?} (only I, F and D are supported)")]
    UnsupportedDatatype(String),
    #[error("unsupported $MODE {0:?} (only list mode L is supported)")]
    UnsupportedMode(String),
    #[error("parameter {param} has unsupported bit width {bits} (supported: 8, 16, 32, 64)")]
    UnsupportedBits { param: usize, bits: usize },
    #[error("invalid $BYTEORD {0:?}")]
    BadByteOrder(String),
    #[error("{}", truncated(*.begin, *.needed, *.file_len))]
    DataOutOfRange {
        begin: usize,
        needed: usize,
        file_len: usize,
    },
    #[error(
        "the file is damaged: the HEADER says the data starts at byte {} but $BEGINDATA says {}, and the data does not fit the file either way",
        group(*.header), group(*.text)
    )]
    DataStartMismatch { header: usize, text: usize },
    #[error(
        "the header says {n_params} parameters ({stride} bytes per event) but the DATA segment holds {} bytes, {} per event for {} events{}; $PAR or $TOT is wrong, so the data would be read shifted",
        group(*.data_len), per_event(*.data_len, *.n_events), group(*.n_events), as_params(*.data_len, *.n_events, *.stride, *.n_params)
    )]
    ParamMismatch {
        n_params: usize,
        stride: usize,
        n_events: usize,
        data_len: usize,
    },
    #[error(transparent)]
    Frame(#[from] flowstate_frame::FrameError),
}

/// `1234567` -> `1,234,567`.
pub fn group(n: usize) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

fn truncated(begin: usize, needed: usize, file_len: usize) -> String {
    let found = file_len.saturating_sub(begin);
    if needed == usize::MAX {
        return "corrupt header: $TOT × parameter widths overflow (the event count is not plausible)"
            .to_string();
    }
    let pct = if needed > 0 {
        (found as f64 / needed as f64 * 100.0).floor().min(99.0)
    } else {
        0.0
    };
    format!(
        "the file is truncated (expected {} bytes of data, found {}; {pct:.0} % present): copy it again from the instrument",
        group(needed),
        group(found)
    )
}

fn per_event(data_len: usize, n_events: usize) -> String {
    let per = data_len as f64 / n_events.max(1) as f64;
    if per.fract() == 0.0 {
        format!("{} bytes", per as usize)
    } else {
        format!("{per:.1} bytes")
    }
}

/// ", i.e. 8 parameters" when the data holds a whole number of parameters of the header's width.
fn as_params(data_len: usize, n_events: usize, stride: usize, n_params: usize) -> String {
    let width = stride / n_params.max(1);
    if n_events == 0 || width == 0 || width * n_params != stride {
        return String::new();
    }
    let per = data_len / n_events;
    if per * n_events == data_len && per.is_multiple_of(width) {
        format!(" (that is {} parameters)", per / width)
    } else {
        String::new()
    }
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
        let keywords = match Keywords::parse(&bytes[b..=e]) {
            // Some writers (the CyTOF software among them) give a TEXT end that is also the first
            // DATA byte, which then reads as a keyword with no value. TEXT cannot extend into
            // DATA, so read it again up to one byte before.
            Err(FcsError::DanglingKeyword(_))
                if header.data_begin > b && e >= header.data_begin =>
            {
                Keywords::parse(&bytes[b..header.data_begin])?
            }
            other => other?,
        };
        Ok(Self { header, keywords })
    }

    pub fn n_params(&self) -> Result<usize, FcsError> {
        self.keywords.required_usize("$PAR")
    }

    pub fn n_events(&self) -> Result<usize, FcsError> {
        self.keywords.required_usize("$TOT")
    }
}
