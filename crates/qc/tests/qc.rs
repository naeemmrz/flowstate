use flowstate_qc::{
    Channel, ChannelKind, FlowRateBinning, QcError, QcInput, QcParams, QcReport, QcResult, run_qc,
};
use rand::Rng;
use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;

const N: usize = 30_000;
const STEP: f64 = 0.01;
const RANGE: f64 = 262_144.0;

struct Data {
    time: Vec<f32>,
    fsc_a: Vec<f32>,
    fsc_h: Vec<f32>,
    ssc_a: Vec<f32>,
    fl1: Vec<f32>,
    fl2: Vec<f32>,
    burst: Vec<usize>,
    step: Vec<usize>,
    drift: Vec<usize>,
    saturated: Vec<usize>,
    low_scatter: Vec<usize>,
    doublets: Vec<usize>,
}

fn normal(rng: &mut ChaCha8Rng, mean: f64, sd: f64) -> f64 {
    let u1: f64 = rng.random::<f64>().max(1e-12);
    let u2: f64 = rng.random();
    mean + sd * (-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos()
}

fn synth(inject: bool, seed: u64) -> Data {
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut d = Data {
        time: vec![],
        fsc_a: vec![],
        fsc_h: vec![],
        ssc_a: vec![],
        fl1: vec![],
        fl2: vec![],
        burst: vec![],
        step: vec![],
        drift: vec![],
        saturated: vec![],
        low_scatter: vec![],
        doublets: vec![],
    };
    let mut t = 0.0f64;
    for i in 0..N {
        let mut gap = -(rng.random::<f64>().max(1e-12)).ln() * STEP;
        let in_burst = inject && (10_000..11_000).contains(&i);
        if in_burst {
            gap /= 5.0;
            d.burst.push(i);
        }
        t += gap;
        d.time.push((t / STEP) as f32);
        let a = normal(&mut rng, 100_000.0, 8_000.0).clamp(1.0, RANGE - 2.0);
        let mut h = a / (1.0 + normal(&mut rng, 0.0, 0.02));
        let mut ssc = normal(&mut rng, 50_000.0, 6_000.0).clamp(1.0, RANGE - 2.0);
        let mut fl1 = normal(&mut rng, 1000.0, 100.0);
        let mut fl2 = normal(&mut rng, 500.0, 80.0);
        if inject {
            if (20_250..22_250).contains(&i) {
                fl1 += 400.0;
                d.step.push(i);
            }
            if i >= 26_000 {
                let shift = 600.0 * (i - 26_000) as f64 / 4_000.0;
                fl1 += shift;
                if shift >= 250.0 {
                    d.drift.push(i);
                }
            }
            if i < 9_000 && i % 211 == 3 {
                fl2 = RANGE - 1.0;
                d.saturated.push(i);
            }
            if (12_000..19_000).contains(&i) && i % 307 == 5 {
                ssc = 0.0;
                d.low_scatter.push(i);
            }
            if (i < 9_000 || (12_000..20_000).contains(&i)) && i % 97 == 7 {
                h = a / 1.9;
                d.doublets.push(i);
            }
        }
        d.fsc_a.push(a as f32);
        d.fsc_h.push(h as f32);
        d.ssc_a.push(ssc as f32);
        d.fl1.push(fl1 as f32);
        d.fl2.push(fl2 as f32);
    }
    d
}

fn input(d: &Data, with_time: bool) -> QcInput<'_> {
    let ch = |name, data: &'static [f32], kind| Channel {
        name,
        data,
        range: Some(RANGE),
        kind,
    };
    let _ = ch;
    QcInput {
        n_events: d.time.len(),
        time: with_time.then_some(d.time.as_slice()),
        time_step: STEP,
        channels: vec![
            Channel {
                name: "FSC-A",
                data: &d.fsc_a,
                range: Some(RANGE),
                kind: ChannelKind::Scatter,
            },
            Channel {
                name: "SSC-A",
                data: &d.ssc_a,
                range: Some(RANGE),
                kind: ChannelKind::Scatter,
            },
            Channel {
                name: "FL1",
                data: &d.fl1,
                range: Some(RANGE),
                kind: ChannelKind::Fluor,
            },
            Channel {
                name: "FL2",
                data: &d.fl2,
                range: Some(RANGE),
                kind: ChannelKind::Fluor,
            },
        ],
        fsc_a: Some(&d.fsc_a),
        fsc_h: Some(&d.fsc_h),
    }
}

fn run(d: &Data, params: &QcParams) -> QcResult {
    run_qc(&input(d, true), params, &mut |_| true).expect("qc runs")
}

fn recall(mask: &flowstate_frame::bitset::Bitset, truth: &[usize]) -> f64 {
    truth.iter().filter(|&&i| mask.get(i)).count() as f64 / truth.len() as f64
}

#[test]
fn clean_data_loses_little() {
    for seed in [1, 11, 21, 31, 41] {
        clean_case(seed);
    }
}

fn clean_case(seed: u64) {
    let d = synth(false, seed);
    let r = run(&d, &QcParams::default());
    let frac = r.report.n_removed as f64 / N as f64;
    assert!(
        frac < 0.02,
        "removed {frac:.4} of clean data: {:?}",
        r.report.by_reason
    );
    assert!(r.report.warnings.is_empty(), "{:?}", r.report.warnings);
}

#[test]
fn injected_anomalies_are_recovered_with_few_false_positives() {
    for seed in [2, 12, 22, 32, 42] {
        check_injected(seed);
    }
}

fn check_injected(seed: u64) {
    let d = synth(true, seed);
    let r = run(&d, &QcParams::default());
    assert!(
        recall(&r.flow_rate, &d.burst) >= 0.9,
        "burst {}",
        recall(&r.flow_rate, &d.burst)
    );
    assert!(
        recall(&r.signal, &d.step) >= 0.9,
        "step {}",
        recall(&r.signal, &d.step)
    );
    assert!(
        recall(&r.signal, &d.drift) >= 0.9,
        "drift {}",
        recall(&r.signal, &d.drift)
    );
    assert!(recall(&r.margin, &d.saturated) >= 0.99);
    assert!(recall(&r.margin, &d.low_scatter) >= 0.99);
    assert!(
        recall(&r.doublet, &d.doublets) >= 0.9,
        "doublets {}",
        recall(&r.doublet, &d.doublets)
    );

    let mut injected = vec![false; N];
    for set in [&d.burst, &d.step, &d.saturated, &d.low_scatter, &d.doublets] {
        for &i in set {
            injected[i] = true;
        }
    }
    // The whole drift ramp is anomalous even where the shift is still small.
    injected[26_000..N].fill(true);
    let clean = injected.iter().filter(|x| !**x).count();
    let fp = (0..N).filter(|&i| !injected[i] && !r.keep.get(i)).count();
    assert!(
        (fp as f64) / (clean as f64) < 0.05,
        "false positives {fp}/{clean}: {:?}",
        r.report.by_reason
    );
    assert_eq!(r.report.n_removed, N - r.keep.count());
    assert_eq!(r.keep_vec().iter().filter(|k| **k).count(), r.keep.count());
    assert!(!r.report.flagged_bins.is_empty());
    assert_eq!(
        r.report.flow_rate.bin_centers.len(),
        r.report.flow_rate.rates.len()
    );
    assert!(r.report.channel_medians.contains_key("FL1"));
}

#[test]
fn seconds_binning_also_finds_the_burst() {
    let d = synth(true, 3);
    let p = QcParams {
        flow_binning: FlowRateBinning::Seconds { s: 0.5 },
        signal: false,
        margin: false,
        doublet: false,
        ..QcParams::default()
    };
    let r = run(&d, &p);
    assert!(
        recall(&r.flow_rate, &d.burst) >= 0.9,
        "{}",
        recall(&r.flow_rate, &d.burst)
    );
}

#[test]
fn deterministic() {
    let d = synth(true, 4);
    let a = run(&d, &QcParams::default());
    let b = run(&d, &QcParams::default());
    assert_eq!(a.keep, b.keep);
    assert_eq!(
        serde_json::to_string(&a.report).unwrap(),
        serde_json::to_string(&b.report).unwrap()
    );
}

#[test]
fn no_time_channel_skips_time_checks_with_warning() {
    let d = synth(true, 5);
    let r = run_qc(&input(&d, false), &QcParams::default(), &mut |_| true).unwrap();
    assert_eq!(r.report.by_reason.flow_rate, 0);
    assert_eq!(r.report.by_reason.signal, 0);
    assert!(r.report.warnings.iter().any(|w| w.contains("Time")));
    assert!(r.report.by_reason.margin > 0 && r.report.by_reason.doublet > 0);
}

#[test]
fn non_monotonic_time_is_handled() {
    let mut d = synth(true, 6);
    let reference = run(&d, &QcParams::default());
    // Swap two distant events, keeping their data: ordering by time must still work.
    d.time.swap(100, 200);
    let r = run(&d, &QcParams::default());
    assert!(r.report.warnings.iter().any(|w| w.contains("monotonic")));
    assert!(recall(&r.flow_rate, &d.burst) >= 0.9);
    assert!(reference.report.n_removed > 0);
}

#[test]
fn tiny_and_empty_inputs_do_not_panic() {
    for n in [0usize, 1, 5, 30, 120] {
        let time: Vec<f32> = (0..n).map(|i| i as f32).collect();
        let a: Vec<f32> = (0..n).map(|i| 1000.0 + i as f32).collect();
        let inp = QcInput {
            n_events: n,
            time: Some(&time),
            time_step: STEP,
            channels: vec![Channel {
                name: "FL1",
                data: &a,
                range: Some(RANGE),
                kind: ChannelKind::Fluor,
            }],
            fsc_a: Some(&a),
            fsc_h: Some(&a),
        };
        let r = run_qc(&inp, &QcParams::default(), &mut |_| true).unwrap();
        assert_eq!(r.keep.len(), n);
        assert!(r.report.n_removed <= n);
    }
}

#[test]
fn cancellation_and_validation_errors() {
    let d = synth(false, 7);
    let r = run_qc(&input(&d, true), &QcParams::default(), &mut |_| false);
    assert!(matches!(r, Err(QcError::Cancelled)));

    let short = vec![0.0f32; 10];
    let mut inp = input(&d, true);
    inp.fsc_h = Some(&short);
    let r = run_qc(&inp, &QcParams::default(), &mut |_| true);
    assert!(matches!(r, Err(QcError::LengthMismatch { .. })));

    let bad = QcParams {
        flow_k: -1.0,
        ..QcParams::default()
    };
    assert!(matches!(
        run_qc(&input(&d, true), &bad, &mut |_| true),
        Err(QcError::BadParams(_))
    ));
}

#[test]
fn params_and_report_round_trip_through_json() {
    let p = QcParams::default();
    let back: QcParams = serde_json::from_str(&serde_json::to_string(&p).unwrap()).unwrap();
    assert_eq!(p, back);
    let partial: QcParams =
        serde_json::from_str(r#"{"signal":false,"flow_binning":{"mode":"seconds","s":1.0}}"#)
            .unwrap();
    assert!(!partial.signal && partial.flow_rate);
    let d = synth(true, 8);
    let r = run(&d, &p);
    let rep: QcReport = serde_json::from_str(&serde_json::to_string(&r.report).unwrap()).unwrap();
    assert_eq!(rep.n_removed, r.report.n_removed);
    assert_eq!(rep.by_reason, r.report.by_reason);
    assert_eq!(rep.flagged_bins.len(), r.report.flagged_bins.len());
}

/// Two well-separated populations in near-equal shares (45/55): a per-bin median flips between the modes
/// from bin to bin, which must not read as drift; a real shift of the whole channel still must.
fn bimodal(shift_from: Option<usize>, seed: u64) -> (Vec<f32>, Vec<f32>) {
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let (mut time, mut fl) = (Vec::with_capacity(N), Vec::with_capacity(N));
    let mut t = 0.0f64;
    for i in 0..N {
        t += -(rng.random::<f64>().max(1e-12)).ln() * STEP;
        time.push((t / STEP) as f32);
        let mut v = if rng.random::<f64>() < 0.45 {
            normal(&mut rng, 500.0, 60.0)
        } else {
            normal(&mut rng, 5_000.0, 300.0)
        };
        if shift_from.is_some_and(|s| i >= s) {
            v *= 1.5;
        }
        fl.push(v as f32);
    }
    (time, fl)
}

fn bimodal_qc(time: &[f32], fl: &[f32]) -> QcResult {
    let inp = QcInput {
        n_events: time.len(),
        time: Some(time),
        time_step: STEP,
        channels: vec![Channel {
            name: "FL1",
            data: fl,
            range: Some(RANGE),
            kind: ChannelKind::Fluor,
        }],
        fsc_a: None,
        fsc_h: None,
    };
    let p = QcParams {
        flow_rate: false,
        margin: false,
        doublet: false,
        ..QcParams::default()
    };
    run_qc(&inp, &p, &mut |_| true).unwrap()
}

#[test]
fn bimodal_channel_is_not_flagged_but_a_real_shift_is() {
    for seed in [1, 2, 3, 4, 5] {
        let (time, fl) = bimodal(None, seed);
        let r = bimodal_qc(&time, &fl);
        let frac = r.report.by_reason.signal as f64 / N as f64;
        assert!(
            frac < 0.01,
            "seed {seed}: {frac:.4} of a stable bimodal channel flagged"
        );

        let (time, fl) = bimodal(Some(25_000), seed);
        let r = bimodal_qc(&time, &fl);
        let shifted: Vec<usize> = (25_000..N).collect();
        assert!(
            recall(&r.signal, &shifted) >= 0.9,
            "seed {seed}: shift recall {}",
            recall(&r.signal, &shifted)
        );
        let early = (0..24_000).filter(|&i| r.signal.get(i)).count();
        assert!(
            early < 500,
            "seed {seed}: {early} false positives before the shift"
        );
    }
}

/// Two stable channels; FL1's median shifts up by 20% over 10% of the run (events 15,000..18,000).
fn two_channels(shift: bool, seed: u64) -> (Vec<f32>, Vec<f32>, Vec<f32>) {
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let (mut time, mut fl1, mut fl2) = (vec![], vec![], vec![]);
    let mut t = 0.0f64;
    for i in 0..N {
        t += -(rng.random::<f64>().max(1e-12)).ln() * STEP;
        time.push((t / STEP) as f32);
        let mut a = normal(&mut rng, 1000.0, 250.0);
        if shift && (15_000..18_000).contains(&i) {
            a *= 1.2;
        }
        fl1.push(a as f32);
        fl2.push(normal(&mut rng, 400.0, 120.0) as f32);
    }
    (time, fl1, fl2)
}

fn two_channel_qc(time: &[f32], fl1: &[f32], fl2: &[f32]) -> QcResult {
    let ch = |name, data| Channel {
        name,
        data,
        range: Some(RANGE),
        kind: ChannelKind::Fluor,
    };
    let inp = QcInput {
        n_events: time.len(),
        time: Some(time),
        time_step: STEP,
        channels: vec![ch("FL1", fl1), ch("FL2", fl2)],
        fsc_a: None,
        fsc_h: None,
    };
    let p = QcParams {
        flow_rate: false,
        margin: false,
        doublet: false,
        ..QcParams::default()
    };
    run_qc(&inp, &p, &mut |_| true).unwrap()
}

#[test]
fn injected_median_shift_is_found_and_attributed_without_false_positives() {
    for seed in [3, 13, 23, 33, 43] {
        let (time, fl1, fl2) = two_channels(false, seed);
        let r = two_channel_qc(&time, &fl1, &fl2);
        assert_eq!(
            r.report.by_reason.signal, 0,
            "seed {seed}: clean data flagged"
        );

        let (time, fl1, fl2) = two_channels(true, seed);
        let r = two_channel_qc(&time, &fl1, &fl2);
        let shifted: Vec<usize> = (15_000..18_000).collect();
        assert!(
            recall(&r.signal, &shifted) >= 0.9,
            "seed {seed}: shift recall {}",
            recall(&r.signal, &shifted)
        );
        let outside = (0..N)
            .filter(|i| !(14_600..18_400).contains(i) && r.signal.get(*i))
            .count();
        assert_eq!(outside, 0, "seed {seed}: flags outside the shift");
        let bins: Vec<_> = r
            .report
            .flagged_bins
            .iter()
            .filter(|b| b.reason == "signal")
            .collect();
        assert!(!bins.is_empty());
        assert!(
            bins.iter().all(|b| b.channels == ["FL1"]),
            "seed {seed}: {:?}",
            bins.iter().map(|b| &b.channels).collect::<Vec<_>>()
        );
    }
}

#[test]
fn single_noisy_bins_are_not_drift() {
    // A short spike (one bin) in an otherwise stable channel is below the minimum run length.
    let (time, mut fl1, fl2) = two_channels(false, 7);
    for v in &mut fl1[10_000..10_200] {
        *v *= 1.5;
    }
    let r = two_channel_qc(&time, &fl1, &fl2);
    assert_eq!(r.report.by_reason.signal, 0);
    let p = QcParams {
        signal_min_run: 1,
        flow_rate: false,
        margin: false,
        doublet: false,
        ..QcParams::default()
    };
    let inp = QcInput {
        n_events: N,
        time: Some(&time),
        time_step: STEP,
        channels: vec![Channel {
            name: "FL1",
            data: &fl1,
            range: Some(RANGE),
            kind: ChannelKind::Fluor,
        }],
        fsc_a: None,
        fsc_h: None,
    };
    assert!(
        run_qc(&inp, &p, &mut |_| true)
            .unwrap()
            .report
            .by_reason
            .signal
            > 0
    );
}
