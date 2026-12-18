//! Short release-only listening and callback probe on original music.
//! Set SELECTA_DESKTOP_LISTEN to an empty directory to keep the stereo comparisons.
use super::*;
use hound::{SampleFormat, WavSpec, WavWriter};
use std::time::Instant;

#[test]
#[ignore = "writes a listening comparison only when requested"]
fn compare_key_lock_and_master() -> Result<()> {
    let Some(dir) = std::env::var_os("SELECTA_DESKTOP_LISTEN") else {
        return Ok(());
    };
    let dir = std::path::PathBuf::from(dir);
    std::fs::create_dir_all(&dir)?;
    // Synthesize the same score at its target and original tempos. Each
    // version starts at the exact drop, with no decoder or network involved.
    let track = |i: usize, bpm: f64| -> Result<_> {
        let start = (beat(bpm) * 128.).round() as usize;
        let mut samples = Vec::new();
        let mut n = 0;
        demo::synth_at(i, bpm, start + RATE as usize * 10, |v| {
            if n >= start {
                samples.push(v.map(|x| f32::from(x) / 32768.))
            }
            n += 1;
            Ok(())
        })?;
        Ok(Arc::new(Clip::new(Id([17 + i as u8; 32]), samples)))
    };
    let tempo = [174., 164., 168., 172.];
    let tracks = tempo
        .iter()
        .enumerate()
        .map(|(i, &b)| track(i, b))
        .collect::<Result<Vec<_>>>()?;
    let natural = track(1, 174.)?;
    let mut times = Vec::new();
    let mut frames = [Output::default(); BLOCK];
    for (version, channels, parts, label) in [
        (3, 1, false, "Before"),
        (4, 1, false, "After"),
        (4, 1, false, "Natural"),
        (3, 2, false, "DoubleBefore"),
        (4, 2, false, "DoubleAfter"),
        (4, 2, false, "DoubleNatural"),
        (4, 4, false, "Four"),
        (4, 4, true, "FourSplit"),
    ] {
        let mut m = Mixer::default();
        m.replay_version(version);
        m.board.output = MasterBus::performance();
        m.board.tempo_master = Some(0);
        for (i, t) in tracks.iter().take(channels.max(2)).enumerate() {
            let (t, bpm) = if i == 1 && label.ends_with("Natural") {
                (&natural, 174.)
            } else {
                (t, tempo[i])
            };
            m.clips[i] = Some(t.clone());
            m.board.decks[i] = Deck {
                id: t.id,
                length: t.frames(),
                marks: Marks {
                    bpm,
                    ..Default::default()
                },
                playing: true,
                lock: true,
                sync: i != 0,
                leader: 0,
                fader: if i == 0 && channels == 1 { 0. } else { 1. },
                low: if i == 1 { 1. } else { 0. },
                parts: if parts { [1, 2, 4, 5][i] } else { 7 },
                ..Default::default()
            };
            assert!((m.board.bpm(i) - 174.).abs() < 1e-8);
        }
        let mut out = WavWriter::create(
            dir.join(format!("{label}.wav")),
            WavSpec {
                channels: 2,
                sample_rate: RATE,
                bits_per_sample: 24,
                sample_format: SampleFormat::Int,
            },
        )?;
        let (mut total, mut peak) = (0_f64, 0_f32);
        times.clear();
        for _ in 0..800 {
            let before = Instant::now();
            m.render(&mut frames);
            times.push(before.elapsed().as_secs_f64() * 1000.);
            for x in frames.iter().flat_map(|v| v.master) {
                assert!(x.is_finite() && x.abs() <= 0.8415);
                peak = peak.max(x.abs());
                total += f64::from(x * x);
                out.write_sample((x * 8388607.).round() as i32)?;
            }
        }
        out.finalize()?;
        times.sort_unstable_by(f64::total_cmp);
        let rms = 10. * (total / (2. * 8. * HZ)).log10();
        eprintln!(
            "{label:10} rms={rms:6.2} dBFS peak={:6.2} dBFS / 10ms block median={:.3} p99={:.3} worst={:.3} ms",
            20. * peak.log10(),
            times[400],
            times[792],
            times[799]
        );
    }
    Ok(())
}
