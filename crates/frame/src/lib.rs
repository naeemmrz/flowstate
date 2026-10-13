//! `EventFrame`: the only crate that knows how events are laid out in memory.
//!
//! Events are stored column-major as `f32` so that a transform, a range gate or a
//! histogram touches one contiguous array. Algorithms elsewhere take `&[f32]`
//! column slices and never own event data.

#![forbid(unsafe_code)]

pub mod bitset;

use serde::{Deserialize, Serialize};

/// Per-column descriptor carried alongside the data.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColumnMeta {
    /// `$PnN` (exact, used for identity).
    pub name: String,
    /// `$PnS` (stain / marker label), if present.
    pub stain: Option<String>,
    /// `$PnR` as parsed (may be absent or garbage for some vendors).
    pub range: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Column {
    pub meta: ColumnMeta,
    pub data: Vec<f32>,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct EventFrame {
    n_events: usize,
    columns: Vec<Column>,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum FrameError {
    #[error("column length {got} does not match frame length {expected}")]
    LengthMismatch { expected: usize, got: usize },
    #[error("duplicate column name {0:?}")]
    DuplicateName(String),
}

impl EventFrame {
    pub fn new(n_events: usize) -> Self {
        Self {
            n_events,
            columns: Vec::new(),
        }
    }

    pub fn n_events(&self) -> usize {
        self.n_events
    }

    pub fn n_columns(&self) -> usize {
        self.columns.len()
    }

    pub fn columns(&self) -> &[Column] {
        &self.columns
    }

    pub fn column(&self, idx: usize) -> Option<&Column> {
        self.columns.get(idx)
    }

    pub fn column_by_name(&self, name: &str) -> Option<&Column> {
        self.columns.iter().find(|c| c.meta.name == name)
    }

    /// Position of the column named `name` (exact match on `$PnN`).
    pub fn column_index(&self, name: &str) -> Option<usize> {
        self.columns.iter().position(|c| c.meta.name == name)
    }

    /// Replace the data of column `idx` (length must match the frame).
    pub fn set_column_data(&mut self, idx: usize, data: Vec<f32>) -> Result<(), FrameError> {
        if data.len() != self.n_events {
            return Err(FrameError::LengthMismatch {
                expected: self.n_events,
                got: data.len(),
            });
        }
        if let Some(c) = self.columns.get_mut(idx) {
            c.data = data;
        }
        Ok(())
    }

    pub fn push_column(&mut self, meta: ColumnMeta, data: Vec<f32>) -> Result<usize, FrameError> {
        if data.len() != self.n_events {
            return Err(FrameError::LengthMismatch {
                expected: self.n_events,
                got: data.len(),
            });
        }
        if self.columns.iter().any(|c| c.meta.name == meta.name) {
            return Err(FrameError::DuplicateName(meta.name));
        }
        self.columns.push(Column { meta, data });
        Ok(self.columns.len() - 1)
    }

    /// Row-major iteration is only for tests and small exports; never use it in hot paths.
    pub fn row(&self, i: usize) -> Vec<f32> {
        self.columns.iter().map(|c| c.data[i]).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(n: &str) -> ColumnMeta {
        ColumnMeta {
            name: n.into(),
            stain: None,
            range: None,
        }
    }

    #[test]
    fn push_and_lookup() {
        let mut f = EventFrame::new(3);
        f.push_column(meta("FSC-A"), vec![1.0, 2.0, 3.0]).unwrap();
        f.push_column(meta("SSC-A"), vec![4.0, 5.0, 6.0]).unwrap();
        assert_eq!(f.n_columns(), 2);
        assert_eq!(f.column_by_name("SSC-A").unwrap().data[1], 5.0);
        assert_eq!(f.row(2), vec![3.0, 6.0]);
    }

    #[test]
    fn index_and_replace() {
        let mut f = EventFrame::new(2);
        f.push_column(meta("A"), vec![1.0, 2.0]).unwrap();
        f.push_column(meta("B"), vec![3.0, 4.0]).unwrap();
        assert_eq!(f.column_index("B"), Some(1));
        assert_eq!(f.column_index("Z"), None);
        f.set_column_data(1, vec![9.0, 8.0]).unwrap();
        assert_eq!(f.column(1).unwrap().data, vec![9.0, 8.0]);
        assert!(f.set_column_data(0, vec![1.0]).is_err());
    }

    #[test]
    fn rejects_bad_lengths_and_duplicates() {
        let mut f = EventFrame::new(2);
        assert_eq!(
            f.push_column(meta("A"), vec![1.0]),
            Err(FrameError::LengthMismatch {
                expected: 2,
                got: 1
            })
        );
        f.push_column(meta("A"), vec![1.0, 2.0]).unwrap();
        assert_eq!(
            f.push_column(meta("A"), vec![1.0, 2.0]),
            Err(FrameError::DuplicateName("A".into()))
        );
    }
}
