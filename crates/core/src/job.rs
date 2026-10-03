//! Cooperative cancellation and progress for long-running work. Every long-running
//! function takes `&JobCtx` and calls `checkpoint()?` at least every ~50 ms of work.
//! The atomics live in plain memory, so in the browser (shared wasm memory) the main
//! thread can poll them without message passing.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU32, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("job cancelled")]
pub struct Cancelled;

#[derive(Debug, Default)]
pub struct JobCtx {
    cancel: Arc<AtomicBool>,
    /// 0..=10_000 (basis points) so the UI can show two decimals without floats in atomics.
    progress: Arc<AtomicU32>,
    stage: Arc<AtomicU8>,
}

impl JobCtx {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn handle(&self) -> JobHandle {
        JobHandle {
            cancel: self.cancel.clone(),
            progress: self.progress.clone(),
            stage: self.stage.clone(),
        }
    }

    #[inline]
    pub fn checkpoint(&self) -> Result<(), Cancelled> {
        if self.cancel.load(Ordering::Relaxed) {
            Err(Cancelled)
        } else {
            Ok(())
        }
    }

    pub fn set_progress(&self, fraction: f64) {
        let bp = (fraction.clamp(0.0, 1.0) * 10_000.0) as u32;
        self.progress.store(bp, Ordering::Relaxed);
    }

    pub fn set_stage(&self, stage: u8) {
        self.stage.store(stage, Ordering::Relaxed);
    }
}

/// Cheap, cloneable view for the caller (UI side).
#[derive(Debug, Clone)]
pub struct JobHandle {
    cancel: Arc<AtomicBool>,
    progress: Arc<AtomicU32>,
    stage: Arc<AtomicU8>,
}

impl JobHandle {
    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::Relaxed);
    }
    pub fn progress(&self) -> f64 {
        self.progress.load(Ordering::Relaxed) as f64 / 10_000.0
    }
    pub fn stage(&self) -> u8 {
        self.stage.load(Ordering::Relaxed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_is_observed_at_checkpoint() {
        let ctx = JobCtx::new();
        let h = ctx.handle();
        assert!(ctx.checkpoint().is_ok());
        ctx.set_progress(0.5);
        assert_eq!(h.progress(), 0.5);
        h.cancel();
        assert_eq!(ctx.checkpoint(), Err(Cancelled));
    }
}
