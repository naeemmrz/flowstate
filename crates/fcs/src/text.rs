//! TEXT segment: delimiter-separated keyword/value pairs. The delimiter is the first
//! byte; a doubled delimiter inside a value is an escaped literal delimiter (FCS 3.x).
//! Keyword names are case-insensitive per the spec; we store them upper-cased but keep
//! the original spelling for round-tripping.

use crate::FcsError;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Default)]
pub struct Keywords {
    pub delimiter: u8,
    /// Upper-cased key -> value, in insertion order of first appearance.
    map: BTreeMap<String, String>,
    order: Vec<String>,
    /// Original spelling of each key.
    original: BTreeMap<String, String>,
}

impl Keywords {
    pub fn parse(text: &[u8]) -> Result<Self, FcsError> {
        let delim = *text.first().ok_or(FcsError::EmptyText)?;
        let body = &text[1..];
        // Split on the delimiter, then merge empty tokens that come from doubled delimiters.
        let mut tokens: Vec<Vec<u8>> = Vec::new();
        let mut cur: Vec<u8> = Vec::new();
        let mut i = 0;
        while i < body.len() {
            let b = body[i];
            if b == delim {
                if i + 1 < body.len() && body[i + 1] == delim {
                    // escaped delimiter inside a value
                    cur.push(delim);
                    i += 2;
                    continue;
                }
                tokens.push(std::mem::take(&mut cur));
                i += 1;
            } else {
                cur.push(b);
                i += 1;
            }
        }
        // Some writers pad TEXT with NUL/whitespace after the final delimiter; that is not a keyword.
        if cur.iter().any(|b| *b != 0 && !b.is_ascii_whitespace()) {
            tokens.push(cur);
        }
        let mut kw = Keywords {
            delimiter: delim,
            ..Default::default()
        };
        let mut it = tokens.into_iter();
        while let Some(k) = it.next() {
            let key = String::from_utf8_lossy(&k).trim().to_string();
            if key.is_empty() {
                continue;
            }
            let Some(v) = it.next() else {
                return Err(FcsError::DanglingKeyword(key));
            };
            let value = String::from_utf8_lossy(&v).to_string();
            kw.insert(&key, value);
        }
        Ok(kw)
    }

    pub fn insert(&mut self, key: &str, value: String) {
        let upper = key.to_ascii_uppercase();
        if !self.map.contains_key(&upper) {
            self.order.push(upper.clone());
            self.original.insert(upper.clone(), key.to_string());
        }
        self.map.insert(upper, value);
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.map.get(&key.to_ascii_uppercase()).map(String::as_str)
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }

    /// (original-spelling key, value) in first-seen order.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.order
            .iter()
            .map(|k| (self.original[k].as_str(), self.map[k].as_str()))
    }

    pub fn required(&self, key: &'static str) -> Result<&str, FcsError> {
        self.get(key).ok_or(FcsError::MissingKeyword(key))
    }

    pub fn required_usize(&self, key: &'static str) -> Result<usize, FcsError> {
        let v = self.required(key)?;
        v.trim().parse().map_err(|_| FcsError::BadKeyword {
            key: key.into(),
            value: v.into(),
        })
    }

    /// `$PnN` for 1-based parameter index n.
    pub fn param_name(&self, n: usize) -> Option<&str> {
        self.get(&format!("$P{n}N"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pairs_and_escaped_delimiters() {
        let text = b"/$PAR/3/$TOT/100/$P1N/FSC-A/$P1S/Forward//Scatter/$DATATYPE/F/";
        let kw = Keywords::parse(text).unwrap();
        assert_eq!(kw.get("$PAR"), Some("3"));
        assert_eq!(kw.get("$p1n"), Some("FSC-A"));
        assert_eq!(kw.get("$P1S"), Some("Forward/Scatter"));
        assert_eq!(kw.required_usize("$TOT").unwrap(), 100);
        assert_eq!(kw.iter().next(), Some(("$PAR", "3")));
    }

    #[test]
    fn trailing_nul_padding_is_ignored() {
        let kw = Keywords::parse(b"\\$PAR\\3\\$TOT\\9\\\0").unwrap();
        assert_eq!(kw.get("$TOT"), Some("9"));
        assert_eq!(kw.len(), 2);
    }

    #[test]
    fn dangling_key_is_an_error() {
        assert!(
            matches!(Keywords::parse(b"|$PAR|3|$TOT"), Err(FcsError::DanglingKeyword(k)) if k == "$TOT")
        );
    }
}
