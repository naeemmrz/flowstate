use flowstate_stats::{hist2d, summary};
use std::time::Instant;

#[test]
#[ignore = "timing only: cargo test -p flowstate-stats --release --test perf -- --ignored --nocapture"]
fn kernel_timings() {
    let n = 10_000_000usize;
    let x: Vec<f32> = (0..n).map(|i| (i as f32 * 0.618_034) % 1.0).collect();
    let y: Vec<f32> = (0..n).map(|i| (i as f32 * 0.414_213) % 1.0).collect();
    let t = Instant::now();
    let h = hist2d(&x, &y, None, [0.0, 1.0], [0.0, 1.0], 512, 512);
    println!(
        "hist2d 10M -> 512x512: {:?} (sum {})",
        t.elapsed(),
        h.iter().sum::<f32>()
    );
    let t = Instant::now();
    let s = summary(&x, None);
    println!("summary 10M: {:?} (median {:?})", t.elapsed(), s.median);
}
