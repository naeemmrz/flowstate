use flowstate_transform::TransformSpec;
use std::time::Instant;

#[test]
#[ignore = "timing only: cargo test -p flowstate-transform --release --test perf -- --ignored --nocapture"]
fn apply_slice_timings() {
    let n = 10_000_000usize;
    let src: Vec<f32> = (0..n)
        .map(|i| ((i as f32 * 0.618_034) % 1.0) * 270_000.0 - 5_000.0)
        .collect();
    let mut dst = vec![0f32; n];
    for s in [
        TransformSpec::Logicle {
            t: 262144.0,
            w: 0.5,
            m: 4.5,
            a: 0.0,
        },
        TransformSpec::Biex {
            max_range: 262144.0,
            positive: 4.41854,
            negative: 0.0,
            width: -10.0,
            length: 4096,
        },
        TransformSpec::Asinh { cofactor: 5.0 },
        TransformSpec::Log {
            decades: 4.5,
            top: 262144.0,
        },
    ] {
        let t = Instant::now();
        s.apply_slice(&src, &mut dst);
        println!(
            "{:<60} {:>7.1} ns/event",
            s.canonical(),
            t.elapsed().as_nanos() as f64 / n as f64
        );
    }
}
