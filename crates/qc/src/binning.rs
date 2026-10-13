use crate::QcInput;

/// Events in time order with their times in seconds.
pub(crate) struct TimeOrder {
    /// `order[pos]` = original event index at sorted position `pos`.
    pub order: Vec<u32>,
    pub times_s: Vec<f64>,
    pub time_step: f64,
}

/// Build the time ordering, or `None` (with a warning) when there is no usable Time column.
pub(crate) fn time_order(input: &QcInput<'_>, warnings: &mut Vec<String>) -> Option<TimeOrder> {
    let t = input.time?;
    if t.is_empty() {
        return None;
    }
    if t.iter().any(|v| !v.is_finite()) {
        warnings.push("Time column contains non-finite values".into());
        return None;
    }
    let mut order: Vec<u32> = (0..t.len() as u32).collect();
    if !t.windows(2).all(|w| w[0] <= w[1]) {
        order.sort_by(|&a, &b| t[a as usize].total_cmp(&t[b as usize]));
        warnings.push("Time column is not monotonic; events were ordered by time".into());
    }
    let times_s = order
        .iter()
        .map(|&i| f64::from(t[i as usize]) * input.time_step)
        .collect();
    Some(TimeOrder {
        order,
        times_s,
        time_step: input.time_step,
    })
}

/// Bin start positions (plus the end sentinel) with `n` events per bin; a final bin smaller than
/// half a bin is merged into the previous one.
pub(crate) fn event_bins(total: usize, n: usize) -> Vec<usize> {
    let mut starts: Vec<usize> = (0..total).step_by(n.max(1)).collect();
    if starts.len() > 1 && total - starts[starts.len() - 1] < n / 2 {
        starts.pop();
    }
    starts.push(total);
    starts
}

/// Fixed-duration bins starting at the first event; empty bins are kept (zero events).
pub(crate) fn second_bins(times_s: &[f64], s: f64) -> Vec<usize> {
    let Some(&t0) = times_s.first() else {
        return vec![0];
    };
    let last = times_s[times_s.len() - 1];
    let n_bins = (((last - t0) / s).floor() as usize + 1).min(10_000_000);
    let mut starts = Vec::with_capacity(n_bins + 1);
    let mut pos = 0usize;
    for b in 0..n_bins {
        let edge = t0 + b as f64 * s;
        while pos < times_s.len() && times_s[pos] < edge {
            pos += 1;
        }
        starts.push(pos);
    }
    starts.push(times_s.len());
    starts
}
