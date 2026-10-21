use flowstate_cytof::*;
use flowstate_frame::{ColumnMeta, EventFrame};
use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;

fn gauss(rng: &mut ChaCha8Rng) -> f64 {
    let u: f64 = rng.random_range(1e-12..1.0);
    let v: f64 = rng.random_range(0.0..1.0);
    (-2.0 * u.ln()).sqrt() * (2.0 * std::f64::consts::PI * v).cos()
}

fn frame(cols: Vec<(String, Vec<f32>)>) -> EventFrame {
    let mut f = EventFrame::new(cols[0].1.len());
    for (n, d) in cols {
        f.push_column(
            ColumnMeta {
                name: n,
                stain: None,
                range: None,
            },
            d,
        )
        .unwrap();
    }
    f
}

const BEADS: [&str; 5] = ["Ce140Di", "Eu151Di", "Eu153Di", "Ho165Di", "Lu175Di"];
const BASE: [f64; 5] = [4000.0, 6000.0, 5000.0, 7000.0, 3000.0];

/// Cells plus injected beads every ~40 events whose intensity drifts linearly from 1.0 to 0.7.
fn bead_run(n: usize, doublets: bool) -> (EventFrame, Vec<f64>, Vec<usize>) {
    let mut rng = ChaCha8Rng::seed_from_u64(7);
    let mut cols: Vec<Vec<f32>> = vec![Vec::new(); 5];
    let mut marker = Vec::with_capacity(n);
    let mut truth = Vec::with_capacity(n);
    let mut bead_idx = Vec::new();
    for i in 0..n {
        let slope = 1.0 - 0.3 * i as f64 / n as f64;
        truth.push(slope);
        let bead = i % 40 == 20;
        let dbl = doublets && i % 1000 == 520;
        if bead {
            bead_idx.push(i);
        }
        for (c, col) in cols.iter_mut().enumerate() {
            let v = if bead || dbl {
                let mult = if dbl { 2.0 } else { 1.0 };
                BASE[c] * slope * mult * (1.0 + 0.03 * gauss(&mut rng))
            } else {
                (gauss(&mut rng) * 0.5).abs()
            };
            col.push(v as f32);
        }
        let m = if bead {
            5.0
        } else {
            400.0 * (0.5 * gauss(&mut rng)).exp()
        };
        marker.push((m * slope) as f32);
    }
    let mut named: Vec<(String, Vec<f32>)> =
        BEADS.iter().map(|s| s.to_string()).zip(cols).collect();
    named.push(("Time".into(), (0..n).map(|i| i as f32 * 10.0).collect()));
    named.push(("CD3".into(), marker));
    (frame(named), truth, bead_idx)
}

#[test]
fn bead_slopes_recovered_and_beads_flattened() {
    let n = 16_000;
    let (f, truth, beads) = bead_run(n, false);
    let cfg = BeadConfig {
        window: 51,
        baseline: Some(BASE.to_vec()),
        remove_beads: false,
        ..BeadConfig::default()
    };
    let r = normalize_beads(&f, &cfg).unwrap();
    assert_eq!(r.report.n_beads, beads.len());
    assert_eq!(r.report.n_bead_doublets, 0);
    assert!(r.is_bead.iter().filter(|&&b| b).count() == beads.len());
    // interior beads: slope within 1% of the injected drift
    let half = 51 / 2;
    for (j, &(idx, s)) in r.report.slopes_over_time.iter().enumerate() {
        if j < half + 2 || j + half + 2 >= beads.len() {
            continue;
        }
        assert!(
            (s / truth[idx] - 1.0).abs() < 0.01,
            "bead {j}: {s} vs {}",
            truth[idx]
        );
    }
    // time-column and Time/Event_length are untouched, bead channels become flat
    assert!(
        r.corrected
            .iter()
            .all(|(c, _)| f.columns()[*c].meta.name != "Time")
    );
    let corr = |name: &str| {
        let ci = f.column_index(name).unwrap();
        &r.corrected.iter().find(|(c, _)| *c == ci).unwrap().1
    };
    let eu = corr("Eu151Di");
    let med = |range: std::ops::Range<usize>| {
        let mut v: Vec<f64> = beads
            .iter()
            .filter(|i| range.contains(i))
            .map(|&i| eu[i] as f64)
            .collect();
        v.sort_by(|a, b| a.total_cmp(b));
        v[v.len() / 2]
    };
    let (first, last) = (med(0..n / 4), med(3 * n / 4..n));
    assert!((first / last - 1.0).abs() < 0.02, "{first} vs {last}");
    // the marker channel was divided by the slope too (cells drift down by the same factor)
    let cd3 = corr("CD3");
    let cell = |range: std::ops::Range<usize>| {
        let mut v: Vec<f64> = range
            .filter(|i| i % 40 != 20)
            .map(|i| cd3[i] as f64)
            .collect();
        v.sort_by(|a, b| a.total_cmp(b));
        v[v.len() / 2]
    };
    assert!((cell(0..n / 4) / cell(3 * n / 4..n) - 1.0).abs() < 0.05);
}

#[test]
fn bead_doublets_flagged_and_removed_and_default_baseline_works() {
    let (f, _, beads) = bead_run(16_000, true);
    let r = normalize_beads(
        &f,
        &BeadConfig {
            window: 51,
            ..BeadConfig::default()
        },
    )
    .unwrap();
    assert!(
        r.report.n_bead_doublets >= 14,
        "{}",
        r.report.n_bead_doublets
    );
    assert_eq!(
        r.report.n_beads + r.report.n_bead_doublets,
        r.is_bead.iter().filter(|&&b| b).count()
    );
    // remove_beads is the default, so every bead event is dropped
    assert!(beads.iter().all(|&i| !r.keep[i]));
    let kept = r.keep.iter().filter(|&&k| k).count();
    assert_eq!(kept, 16_000 - r.is_bead.iter().filter(|&&b| b).count());
    // deterministic
    let r2 = normalize_beads(
        &f,
        &BeadConfig {
            window: 51,
            ..BeadConfig::default()
        },
    )
    .unwrap();
    assert_eq!(
        r.slopes.iter().map(|s| s.to_bits()).collect::<Vec<_>>(),
        r2.slopes.iter().map(|s| s.to_bits()).collect::<Vec<_>>()
    );
    // errors are typed
    let bad = BeadConfig {
        channels: vec!["Xx999".into()],
        ..BeadConfig::default()
    };
    assert_eq!(
        normalize_beads(&f, &bad).unwrap_err(),
        CytofError::MissingChannel("Xx999".into())
    );
}

fn barcoded(n: usize, noise: f64, seed: u64) -> (Vec<Vec<f32>>, Vec<usize>, BarcodeKey) {
    let key = BarcodeKey::from_choose(6, 3).unwrap();
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut cols = vec![Vec::new(); 6];
    let mut truth = Vec::with_capacity(n);
    for _ in 0..n {
        let b = rng.random_range(0..key.n_barcodes());
        truth.push(b);
        for (c, col) in cols.iter_mut().enumerate() {
            let base = if key.rows[b][c] { 6.0 } else { 1.0 };
            col.push((base + noise * gauss(&mut rng)).max(0.0) as f32);
        }
    }
    (cols, truth, key)
}

#[test]
fn debarcoding_accuracy_and_yields() {
    let (cols, truth, key) = barcoded(20_000, 0.35, 3);
    let refs: Vec<&[f32]> = cols.iter().map(Vec::as_slice).collect();
    let r = debarcode_columns(&refs, &key, None, None).unwrap();
    let assigned: Vec<usize> = (0..truth.len())
        .filter(|&i| r.assignment[i].is_some())
        .collect();
    let correct = assigned
        .iter()
        .filter(|&&i| r.assignment[i] == Some(truth[i] as u32))
        .count();
    assert!(assigned.len() > 19_000, "yield {}", assigned.len());
    assert!(correct as f64 / assigned.len() as f64 >= 0.99);
    let total: f64 = r.yields.iter().sum();
    assert!((total - assigned.len() as f64 / 20_000.0).abs() < 1e-12);

    // more noise: lower yield, accuracy among assigned stays high
    let (cols_n, truth_n, _) = barcoded(20_000, 1.6, 3);
    let refs_n: Vec<&[f32]> = cols_n.iter().map(Vec::as_slice).collect();
    let rn = debarcode_columns(&refs_n, &key, Some(0.15), None).unwrap();
    let yn: f64 = rn.yields.iter().sum();
    assert!(
        yn < total,
        "noisy yield {yn} should be below clean yield {total}"
    );
    let good = (0..truth_n.len())
        .filter(|&i| rn.assignment[i] == Some(truth_n[i] as u32))
        .count();
    assert!(good > 0);

    // determinism
    let r2 = debarcode_columns(&refs, &key, None, None).unwrap();
    assert_eq!(r.assignment, r2.assignment);
}

#[test]
fn barcode_quality_separates_barcoded_from_ordinary_markers() {
    let (cols, _, key) = barcoded(20_000, 0.35, 5);
    let refs: Vec<&[f32]> = cols.iter().map(Vec::as_slice).collect();
    let q = debarcode_columns(&refs, &key, None, None).unwrap().quality;
    assert!(q.looks_barcoded, "{q:?}");
    assert!(
        q.channel_bimodality
            .iter()
            .all(|&b| b > BIMODALITY_THRESHOLD)
    );

    // unimodal marker channels (one population each)
    let mut rng = ChaCha8Rng::seed_from_u64(9);
    let flat: Vec<Vec<f32>> = (0..6)
        .map(|_| {
            (0..20_000)
                .map(|_| (3.0 + 0.5 * gauss(&mut rng)) as f32)
                .collect()
        })
        .collect();
    let refs: Vec<&[f32]> = flat.iter().map(Vec::as_slice).collect();
    let q = debarcode_columns(&refs, &key, None, None).unwrap().quality;
    assert!(!q.looks_barcoded, "{q:?}");
    assert!(!q.warnings.is_empty());

    // bimodal phenotype markers that are positive independently of each other (not a 3-of-6 code)
    let pos = [0.3, 0.5, 0.15, 0.6, 0.4, 0.25];
    let markers: Vec<Vec<f32>> = pos
        .iter()
        .map(|&p| {
            (0..20_000)
                .map(|_| {
                    let base = if rng.random::<f64>() < p { 5.0 } else { 1.0 };
                    (base + 0.5 * gauss(&mut rng)) as f32
                })
                .collect()
        })
        .collect();
    let refs: Vec<&[f32]> = markers.iter().map(Vec::as_slice).collect();
    let q = debarcode_columns(&refs, &key, None, None).unwrap().quality;
    assert!(!q.looks_barcoded, "{q:?}");
}

#[test]
fn debarcode_rejects_invalid_barcodes_and_works_from_frame() {
    // events with four hot channels do not match any 3-of-6 barcode cleanly
    let (mut cols, truth, key) = barcoded(6_000, 0.3, 11);
    for (c, col) in cols.iter_mut().enumerate() {
        col[..300].fill(if c < 4 { 6.0 } else { 1.0 });
    }
    let named: Vec<(String, Vec<f32>)> = cols
        .iter()
        .enumerate()
        .map(|(i, c)| (format!("BC{i}"), c.clone()))
        .collect();
    let f = frame(named);
    let cfg = DebarcodeConfig {
        channels: (0..6).map(|i| format!("BC{i}")).collect(),
        cofactor: 0.0,
        ..Default::default()
    };
    let r = debarcode(&f, &key, &cfg).unwrap();
    let kept_bad = (0..300).filter(|&i| r.assignment[i].is_some()).count();
    assert!(kept_bad < 30, "{kept_bad} invalid events slipped through");
    let ok = (300..6000)
        .filter(|&i| r.assignment[i] == Some(truth[i] as u32))
        .count();
    assert!(ok > 5_300);
    let missing = DebarcodeConfig {
        channels: vec!["nope".into(); 6],
        ..Default::default()
    };
    assert!(matches!(
        debarcode(&f, &key, &missing),
        Err(CytofError::MissingChannel(_))
    ));
}

fn spill_truth() -> Spill {
    let ch: Vec<String> = ["Nd144Di", "Nd145Di", "Nd146Di", "Sm147Di"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    #[rustfmt::skip]
    let v = vec![
        1.00, 0.03, 0.00, 0.010,
        0.02, 1.00, 0.05, 0.000,
        0.00, 0.04, 1.00, 0.060,
        0.00, 0.00, 0.02, 1.000,
    ];
    Spill {
        channels: ch,
        values: v,
    }
}

fn observe(x: &[f64], s: &Spill) -> Vec<f64> {
    let n = s.n();
    (0..n)
        .map(|j| (0..n).map(|i| x[i] * s.values[i * n + j]).sum())
        .collect()
}

#[test]
fn nnls_compensation_recovers_true_intensities() {
    let s = spill_truth();
    let n = s.n();
    let mut rng = ChaCha8Rng::seed_from_u64(5);
    let ne = 3000;
    let mut truth = vec![vec![0f32; ne]; n];
    let mut obs = vec![vec![0f32; ne]; n];
    for e in 0..ne {
        // sparse true intensities, many exact zeros so the non-negativity constraint binds after noise-free spill
        let x: Vec<f64> = (0..n)
            .map(|_| {
                if rng.random_range(0.0..1.0) < 0.5 {
                    0.0
                } else {
                    rng.random_range(10.0..2000.0)
                }
            })
            .collect();
        let y = observe(&x, &s);
        for j in 0..n {
            truth[j][e] = x[j] as f32;
            obs[j][e] = y[j] as f32;
        }
    }
    let f = frame(s.channels.iter().cloned().zip(obs).collect());
    let out = nnls_comp(&f, &s).unwrap();
    for (j, (_, comp)) in out.iter().enumerate() {
        for e in 0..ne {
            assert!(comp[e] >= 0.0);
            assert!(
                (comp[e] - truth[j][e]).abs() <= 1e-3 * truth[j][e].max(1.0),
                "ch {j} ev {e}: {} vs {}",
                comp[e],
                truth[j][e]
            );
        }
    }
}

#[test]
fn nnls_comp_nonnegative_under_noise() {
    let s = spill_truth();
    let mut rng = ChaCha8Rng::seed_from_u64(9);
    let ne = 2000;
    let cols: Vec<(String, Vec<f32>)> = s
        .channels
        .iter()
        .map(|c| {
            (
                c.clone(),
                (0..ne).map(|_| (20.0 * gauss(&mut rng)) as f32).collect(),
            )
        })
        .collect();
    let f = frame(cols);
    let a = nnls_comp(&f, &s).unwrap();
    let b = nnls_comp(&f, &s).unwrap();
    assert_eq!(a, b);
    assert!(a.iter().all(|(_, v)| v.iter().all(|&x| x >= 0.0)));
}

#[test]
fn spillover_estimated_from_single_stains() {
    let s = spill_truth();
    let n = s.n();
    let mut rng = ChaCha8Rng::seed_from_u64(21);
    let controls: Vec<(String, EventFrame)> = (0..n)
        .map(|i| {
            let ne = 1500;
            let mut cols = vec![vec![0f32; ne]; n];
            #[allow(clippy::needless_range_loop)]
            for e in 0..ne {
                // half the events carry the stain, half are empty background
                let hot = e % 2 == 0;
                let mut x = vec![0.0; n];
                if hot {
                    x[i] = rng.random_range(300.0..3000.0);
                }
                let y = observe(&x, &s);
                for (col, v) in cols.iter_mut().zip(&y) {
                    col[e] = *v as f32;
                }
            }
            (
                s.channels[i].clone(),
                frame(s.channels.iter().cloned().zip(cols).collect()),
            )
        })
        .collect();
    let single: Vec<SingleStain<'_>> = controls
        .iter()
        .map(|(c, f)| SingleStain {
            channel: c,
            frame: f,
        })
        .collect();
    let est = estimate_spillover(&single, &s.channels, 5.0, 100).unwrap();
    for (a, b) in est.values.iter().zip(&s.values) {
        assert!((a - b).abs() < 1e-3, "{a} vs {b}");
    }
    // too few positive events is a typed error
    let tiny = estimate_spillover(&single, &s.channels, 5.0, 10_000);
    assert!(matches!(tiny, Err(CytofError::TooFew(_))));
}
