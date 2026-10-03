use crate::FcsError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Version {
    Fcs2_0,
    Fcs3_0,
    Fcs3_1,
    /// Any other `FCSx.y` string; parsed leniently as 3.x.
    Other,
}

/// The fixed 58-byte HEADER. Offsets are byte positions into the file; a zero
/// `data_end` means the TEXT keywords `$BEGINDATA/$ENDDATA` must be used (files > 99,999,999 bytes).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Header {
    pub version: Version,
    pub version_str: String,
    pub text_begin: usize,
    pub text_end: usize,
    pub data_begin: usize,
    pub data_end: usize,
    pub analysis_begin: usize,
    pub analysis_end: usize,
}

impl Header {
    pub const LEN: usize = 58;

    pub fn parse(bytes: &[u8]) -> Result<Self, FcsError> {
        if bytes.len() < Self::LEN {
            return Err(FcsError::TooShort(bytes.len()));
        }
        let version_str = String::from_utf8_lossy(&bytes[0..6]).to_string();
        let version = match version_str.as_str() {
            "FCS2.0" => Version::Fcs2_0,
            "FCS3.0" => Version::Fcs3_0,
            "FCS3.1" => Version::Fcs3_1,
            v if v.starts_with("FCS") => Version::Other,
            _ => return Err(FcsError::BadMagic(version_str)),
        };
        let field = |name: &'static str, start: usize| -> Result<usize, FcsError> {
            let raw = String::from_utf8_lossy(&bytes[start..start + 8]).to_string();
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(0);
            }
            trimmed.parse::<usize>().map_err(|_| FcsError::BadOffset {
                field: name,
                value: raw,
            })
        };
        Ok(Self {
            version,
            version_str,
            text_begin: field("text_begin", 10)?,
            text_end: field("text_end", 18)?,
            data_begin: field("data_begin", 26)?,
            data_end: field("data_end", 34)?,
            analysis_begin: field("analysis_begin", 42)?,
            analysis_end: field("analysis_end", 50)?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_standard_header() {
        let mut h = b"FCS3.1    ".to_vec();
        h.extend_from_slice(b"      58    1023    1024   99999       0       0");
        let p = Header::parse(&h).unwrap();
        assert_eq!(p.version, Version::Fcs3_1);
        assert_eq!(
            (p.text_begin, p.text_end, p.data_begin, p.data_end),
            (58, 1023, 1024, 99999)
        );
        assert_eq!(p.analysis_begin, 0);
    }

    #[test]
    fn rejects_non_fcs() {
        let b = vec![b'x'; 58];
        assert!(matches!(Header::parse(&b), Err(FcsError::BadMagic(_))));
        assert!(matches!(
            Header::parse(&b[..10]),
            Err(FcsError::TooShort(10))
        ));
    }
}
