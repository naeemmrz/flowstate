#![allow(dead_code)]
use std::sync::Arc;

use flowstate_gating::{Dim, DimSource, Gate, GateError, evaluate};
use flowstate_transform::TransformSpec;
use flowstate_wsp::ImportedSample;
use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;

pub fn fixture(rel: &str) -> String {
    let p = format!("{}/../../fixtures/wsp/{rel}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{p}: {e}"))
}

/// Random columns for any parameter, so every imported gate can be run through the real gating engine.
pub struct RandomSource {
    pub n: usize,
    pub seed: u64,
}

impl DimSource<TransformSpec> for RandomSource {
    fn n_events(&self) -> usize {
        self.n
    }
    fn column(&mut self, dim: &Dim<TransformSpec>) -> Result<Arc<Vec<f32>>, String> {
        let h = dim
            .param
            .bytes()
            .fold(self.seed, |a, b| a.wrapping_mul(131).wrapping_add(b as u64));
        let mut r = ChaCha8Rng::seed_from_u64(h);
        Ok(Arc::new(
            (0..self.n).map(|_| r.random_range(-0.2f32..1.2)).collect(),
        ))
    }
}

/// Every imported gate must be accepted by the gating crate (dims/shape consistent, DAG valid).
pub fn assert_evaluates(sample: &ImportedSample) -> Result<(), GateError> {
    let gates: Vec<Gate<TransformSpec>> = sample.gates.iter().map(|g| g.gate.clone()).collect();
    let mut src = RandomSource { n: 500, seed: 7 };
    evaluate(&gates, &mut src).map(|_| ())
}
