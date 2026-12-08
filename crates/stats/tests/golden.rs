use flowstate_stats::{hist1d, hist2d, quantiles, subsample_indices, summary};
use serde_json::Value;

fn g() -> Value {
    serde_json::from_str(include_str!("golden.json")).expect("golden parses")
}
fn f32s(v: &Value) -> Vec<f32> {
    v.as_array()
        .expect("arr")
        .iter()
        .map(|x| x.as_f64().expect("num") as f32)
        .collect()
}
fn f64s(v: &Value) -> Vec<f64> {
    v.as_array()
        .expect("arr")
        .iter()
        .map(|x| x.as_f64().expect("num"))
        .collect()
}
fn words(v: &Value) -> Vec<u64> {
    v.as_array()
        .expect("arr")
        .iter()
        .map(|x| x.as_str().expect("str").parse().expect("u64"))
        .collect()
}
fn close(a: Option<f64>, b: f64, what: &str) {
    let a = a.unwrap_or_else(|| panic!("{what} is None"));
    assert!(
        (a - b).abs() <= 1e-9 * b.abs().max(1.0),
        "{what}: got {a} want {b}"
    );
}

fn check_summary(s: &flowstate_stats::Summary, want: &Value, tag: &str) {
    assert_eq!(
        s.count,
        want["count"].as_u64().expect("count") as usize,
        "{tag}"
    );
    for (name, got) in [
        ("mean", s.mean),
        ("sd", s.sd),
        ("cv", s.cv),
        ("rcv", s.rcv),
        ("median", s.median),
        ("geomean", s.geomean),
        ("min", s.min),
        ("max", s.max),
        ("p5", s.p5),
        ("p10", s.p10),
        ("p25", s.p25),
        ("p75", s.p75),
        ("p90", s.p90),
        ("p95", s.p95),
        ("p99", s.p99),
    ] {
        close(
            got,
            want[name].as_f64().expect("num"),
            &format!("{tag}.{name}"),
        );
    }
}

#[test]
fn summary_matches_numpy() {
    let g = g();
    let (x, w) = (f32s(&g["x"]), words(&g["words"]));
    check_summary(&summary(&x, None), &g["stats_all"], "all");
    check_summary(&summary(&x, Some(&w)), &g["stats_mask"], "mask");
}

#[test]
fn histograms_match_numpy() {
    let g = g();
    let (x, y, w) = (f32s(&g["x"]), f32s(&g["y"]), words(&g["words"]));
    let (xr, yr) = (f64s(&g["xr"]), f64s(&g["yr"]));
    let (xr, yr) = ([xr[0], xr[1]], [yr[0], yr[1]]);
    let as_f32 = |k: &str| f32s(&g[k]);
    assert_eq!(hist1d(&x, None, xr, 40), as_f32("hist1d"));
    assert_eq!(hist1d(&x, Some(&w), xr, 40), as_f32("hist1d_mask"));
    assert_eq!(hist2d(&x, &y, None, xr, yr, 30, 20), as_f32("hist2d"));
    assert_eq!(
        hist2d(&x, &y, Some(&w), xr, yr, 30, 20),
        as_f32("hist2d_mask")
    );
}

#[test]
fn hist_edges_and_degenerate_inputs() {
    let x = [0.0f32, 1.0, 0.5, f32::NAN, 2.0, -0.1];
    // upper edge inclusive, out-of-range and NaN excluded
    assert_eq!(hist1d(&x, None, [0.0, 1.0], 2), vec![1.0, 2.0]);
    assert_eq!(hist1d(&x, None, [1.0, 1.0], 2), vec![0.0, 0.0]);
    assert!(hist1d(&x, None, [0.0, 1.0], 0).is_empty());
    assert_eq!(
        hist2d(&x, &x, None, [0.0, 1.0], [0.0, 1.0], 2, 2),
        vec![1.0, 0.0, 0.0, 2.0]
    );
    let none: [u64; 1] = [0];
    assert!(
        hist1d(&x, Some(&none), [0.0, 1.0], 2)
            .iter()
            .all(|&c| c == 0.0)
    );
}

#[test]
fn summary_small_cases() {
    let s = summary(&[1.0, 2.0, 3.0, 4.0], None);
    assert_eq!(
        (s.count, s.mean, s.median, s.min, s.max),
        (4, Some(2.5), Some(2.5), Some(1.0), Some(4.0))
    );
    let e = summary(&[], None);
    assert_eq!(e.count, 0);
    assert!(e.mean.is_none() && e.median.is_none());
    let one = summary(&[5.0], None);
    assert!(one.sd.is_none() && one.mean == Some(5.0) && one.mode == Some(5.0));
    let neg = summary(&[-1.0, -2.0, f32::NAN, f32::INFINITY], None);
    assert_eq!(neg.count, 2);
    assert!(neg.geomean.is_none());
    assert_eq!(neg.n_pos, 0);
    // geometric mean over the positive events only; n_pos says how many that is
    let mix = summary(&[-1.0, 0.0, 2.0, 8.0, f32::NAN], None);
    assert_eq!((mix.count, mix.n_pos), (4, 2));
    assert!((mix.geomean.unwrap() - 4.0).abs() < 1e-12);
    let q = quantiles(&mut [10.0, 0.0, 5.0], &[0.0, 0.5, 1.0, 0.25]);
    assert_eq!(q, vec![Some(0.0), Some(5.0), Some(10.0), Some(2.5)]);
}

#[test]
fn outer_percentiles_leave_out_a_few_far_events() {
    // 0..=999 plus two far outliers: the 0.1st/99.9th percentiles stay with the bulk
    let mut v: Vec<f32> = (0..1000).map(|i| i as f32).collect();
    v.push(1e6);
    v.push(-1e6);
    let s = summary(&v, None);
    let (lo, hi) = (s.p0_1.unwrap(), s.p99_9.unwrap());
    assert!((0.0..2.0).contains(&lo), "p0.1 {lo}");
    assert!((997.0..1000.0).contains(&hi), "p99.9 {hi}");
    assert_eq!(s.min, Some(-1e6));
    assert_eq!(s.max, Some(1e6));
}

#[test]
fn subsample_is_sorted_deterministic_and_exact() {
    let a = subsample_indices(100_000, 1000, 42);
    assert_eq!(a.len(), 1000);
    assert!(a.windows(2).all(|w| w[0] < w[1]) && *a.last().unwrap() < 100_000);
    assert_eq!(a, subsample_indices(100_000, 1000, 42));
    assert_ne!(a, subsample_indices(100_000, 1000, 43));
    assert_eq!(subsample_indices(5, 10, 1), vec![0, 1, 2, 3, 4]);
    assert!(subsample_indices(10, 0, 1).is_empty());
    // spread: both halves of the index range are represented
    assert!(a.iter().filter(|&&i| i < 50_000).count().abs_diff(500) < 100);
}

mod props {
    use super::*;
    use proptest::prelude::*;
    proptest! {
        #[test]
        fn hist_total_equals_in_range_count(v in prop::collection::vec(-10.0f32..110.0, 0..400), bins in 1usize..50) {
            let h = hist1d(&v, None, [0.0, 100.0], bins);
            let inside = v.iter().filter(|x| (0.0..=100.0).contains(*x)).count();
            prop_assert_eq!(h.iter().sum::<f32>() as usize, inside);
        }
        #[test]
        fn quantile_is_between_min_and_max(v in prop::collection::vec(-1e3f32..1e3, 1..300), p in 0.0f64..1.0) {
            let mut w = v.clone();
            let q = quantiles(&mut w, &[p])[0].unwrap();
            let (lo, hi) = (v.iter().cloned().fold(f32::INFINITY, f32::min) as f64, v.iter().cloned().fold(f32::NEG_INFINITY, f32::max) as f64);
            prop_assert!(q >= lo - 1e-9 && q <= hi + 1e-9);
        }
    }
}
