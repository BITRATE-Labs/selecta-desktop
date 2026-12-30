//! Estimate tempo from the autocorrelation of onsets. The second pass uses
//! the same data and needs no extra FFT or access to the audio file.

// Prefer common beat counts only in the initial candidate search.
fn tempo_weight(bpm: f32) -> f32 {
    if bpm < 98. {
        0.66
    } else if bpm < 112. {
        0.93
    } else if bpm > 188. {
        0.9
    } else {
        1.
    }
}

pub(super) struct Tempo {
    pub bpm: f64,
    pub pulse: f32,
    pub slower_pulse: f32,
}

pub(super) fn rate(corr: &[f32], dt: f32) -> Option<Tempo> {
    let at = |lag: f32| {
        let i = lag as usize;
        if i + 1 >= corr.len() / 2 {
            0.
        } else {
            corr[i] + (lag - i as f32) * (corr[i + 1] - corr[i])
        }
    };
    let pulse = |bpm: f32| {
        let step = 60. / (dt * bpm);
        let mut score = 0.;
        let mut total = 0f32;
        for (multiple, w) in [
            (1., 2.),
            (2., 1.6),
            (4., 1.65),
            (8., 1.4),
            (16., 1.25),
            (32., 1.),
            (64., 0.9),
            (96., 0.55),
            (128., 0.7),
        ] {
            let lag = step * multiple;
            if lag >= corr.len() as f32 * 0.48 {
                continue;
            }
            score += at(lag) * w;
            total += w;
        }
        score / total.max(1.0_f32)
    };
    let mut best = (0., 0.);
    for hundredth in 8000..=20000 {
        let bpm = hundredth as f32 / 100.;
        let prior = tempo_weight(bpm);
        // Long repeating patterns can line up at a different meter. A
        // subdivision and an odd beat help separate those candidates.
        let step = 60. / (dt * bpm);
        let score =
            (pulse(bpm) + 0.20 * at(step * 0.5).max(0.) + 0.08 * at(step * 3.).max(0.)) * prior;
        if score > best.1 {
            best = (bpm, score);
        }
    }
    if best.0 == 0. || pulse(best.0) < 0.043 {
        return None;
    }
    let mut bpm = best.0;
    if bpm > 187. && pulse(bpm / 2.) > 0.8 * pulse(bpm) {
        bpm /= 2.;
    }
    if bpm <= 94. && pulse(2. * bpm) > pulse(bpm) * 0.47 {
        bpm *= 2.;
    }
    if (104.0..=123.0).contains(&bpm)
        && pulse(1.5 * bpm) > pulse(bpm) * 0.84
        && pulse(1.5 * bpm) > 0.15
    {
        bpm *= 1.5;
    }
    // Short or weak recordings can lack three agreeing spans. Keep the
    // original tolerance for those uncertain results only.
    let bpm = refine(corr, dt, bpm).unwrap_or_else(|| {
        if (bpm.round() - bpm).abs() < 0.031 {
            bpm.round()
        } else {
            bpm
        }
    });
    let bpm = (bpm as f64 * 100.).round() / 100.;
    Some(Tempo {
        bpm,
        pulse: pulse(bpm as f32),
        slower_pulse: pulse((bpm * 2. / 3.) as f32),
    })
}

// The broad search counts many short lags, whose strongest bin can be a
// fraction of a beat off by the end of a track. Locate the peaks between
// bins over longer spans before rounding to a hundredth of a BPM.
fn refine(corr: &[f32], dt: f32, bpm: f32) -> Option<f32> {
    const SPANS: [f32; 11] = [16., 32., 48., 64., 96., 128., 160., 192., 224., 256., 320.];
    let mut estimates = [0.; SPANS.len()];
    let mut used = 0;
    for beats in SPANS {
        let lag = beats * 60. / (dt * bpm);
        if lag >= 0.48 * corr.len() as f32 {
            break;
        }
        // Check only the immediate neighborhood of the tempo already chosen.
        // One extra bin on each side lets us interpolate the peak.
        let radius = (lag * 0.08 / bpm).ceil() as usize + 1;
        let center = lag.round() as usize;
        let lo = center.checked_sub(radius)?.max(1);
        let hi = center + radius;
        let i = (lo..=hi).max_by(|&a, &b| corr[a].total_cmp(&corr[b]))?;
        let [left, peak, right] = [corr[i - 1], corr[i], corr[i + 1]];
        if peak < 0.035 || peak <= left || peak <= right {
            continue;
        }
        let shift = (right - left) * 0.5 / (2. * peak - left - right);
        let estimate = beats * 60. / (dt * (i as f32 + shift));
        if (estimate - bpm).abs() <= 0.08 {
            estimates[used] = estimate;
            used += 1;
        }
    }
    if used < 3 {
        return None;
    }
    // Repeated fills can favor a single span. Require at least three
    // estimates within about one hundredth of the median.
    let estimates = &mut estimates[..used];
    estimates.sort_unstable_by(f32::total_cmp);
    let middle = estimates[estimates.len() / 2];
    let mut total = 0.;
    let mut count = 0;
    for &estimate in estimates.iter() {
        if (estimate - middle).abs() <= 0.012 {
            total += estimate;
            count += 1;
        }
    }
    (count >= 3).then(|| total / count as f32)
}
