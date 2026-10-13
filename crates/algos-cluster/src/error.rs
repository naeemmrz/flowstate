#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum ClusterError {
    #[error("cancelled")]
    Cancelled,
    #[error("non-finite value at row {row}, column {col}")]
    NonFinite { row: usize, col: usize },
    #[error("data length {got} does not match n*d = {expected}")]
    Shape { expected: usize, got: usize },
    #[error("invalid parameter: {0}")]
    InvalidParam(String),
}
