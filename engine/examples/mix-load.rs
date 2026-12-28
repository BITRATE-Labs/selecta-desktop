//! cargo run --release -p selecta-engine --example mix-load -- [block_frames] [--reverse] [--device | --output]
//!
//! Time the mixer with generated in-memory tracks, or use --device to time
//! only the device rate converter. --output compares master processing paths.
//! No file I/O, drivers or hardware involved.
//! Percentages refer to one block's deadline, not machine-wide CPU usage.
use anyhow::{Result, ensure};
use selecta_engine::*;
use serde_json::json;
use std::{sync::Arc, time::Instant};

#[derive(Clone, Copy, PartialEq)]
enum Input {
    Plain,
    Cue,
    Locked,
    Faster,
    FasterLocked,
    Shift,
    Drums,
    DrumsLocked,
    Pause,
}

fn cases() -> Vec<(&'static str, usize, Input, MasterBus)> {
    use Input::*;
    let full = MasterBus::performance();
    let limited = MasterBus {
        headroom: full.headroom,
        ..MasterBus::default()
    };
    let dry = MasterBus {
        limiter: false,
        ..limited
    };
    vec![
        ("idle-dry", 0, Plain, dry),
        ("idle", 0, Plain, full),
        ("after-pause", 1, Pause, full),
        ("native-dry", 1, Plain, dry),
        ("limiter-only", 1, Plain, limited),
        (
            "three-band",
            1,
            Plain,
            MasterBus {
                multiband: true,
                ..full
            },
        ),
        (
            "with-lift",
            1,
            Plain,
            MasterBus {
                upward: true,
                rider_max: 6.,
                ..full
            },
        ),
        (
            "no-compressor",
            1,
            Plain,
            MasterBus {
                compressor: false,
                ..full
            },
        ),
        (
            "no-rider",
            1,
            Plain,
            MasterBus {
                rider: false,
                ..full
            },
        ),
        ("native", 1, Plain, full),
        ("cue", 1, Cue, full),
        ("native-locked", 1, Locked, full),
        ("faster", 1, Faster, full),
        ("faster-locked", 1, FasterLocked, full),
        ("transpose", 1, Shift, full),
        ("drums", 1, Drums, full),
        ("drums-faster-locked", 1, DrumsLocked, full),
        ("native-2", 2, Plain, full),
        ("faster-locked-2", 2, FasterLocked, full),
        ("native-4", 4, Plain, full),
        ("faster-locked-4", 4, FasterLocked, full),
    ]
}

fn output_cases() -> Vec<(&'static str, usize, Input, MasterBus)> {
    use Input::Plain;
    let current = MasterBus::performance();
    let previous = MasterBus {
        headroom: 5.,
        compressor: true,
        makeup: 2.5,
        threshold: -12.,
        ratio: 2.,
        attack_ms: 8.,
        upward: true,
        multiband: true,
        rider_max: 6.,
        ..current
    };
    vec![
        (
            "dry",
            1,
            Plain,
            MasterBus {
                limiter: false,
                headroom: current.headroom,
                ..MasterBus::default()
            },
        ),
        ("prior", 1, Plain, previous),
        ("native", 1, Plain, current),
        ("prior-2", 2, Plain, previous),
        ("native-2", 2, Plain, current),
        ("prior-4", 4, Plain, previous),
        ("native-4", 4, Plain, current),
    ]
}

fn source(index: usize) -> Result<Arc<Clip>> {
    let frames = bars(41.) as usize;
    let mut data = Vec::with_capacity(frames);
    demo::synth(index, frames, |s| {
        data.push(s.map(|x| f32::from(x) / 32768.));
        Ok(())
    })?;
    Ok(Arc::new(Clip::new(Id([index as u8 + 1; 32]), data)))
}

fn prepare(sources: &[Arc<Clip>], input: Input, output: MasterBus) -> Mixer {
    use Input::*;
    let mut mix = Mixer::default();
    mix.board.output = output;
    for (i, clip) in sources.iter().enumerate() {
        let marks = demo::marks(i);
        mix.clips[i] = Some(clip.clone());
        mix.board.decks[i] = Deck {
            id: clip.id,
            rev: 1,
            starts: 1,
            length: clip.data.len(),
            marks,
            pos: marks.drop,
            playing: true,
            lock: matches!(input, Locked | FasterLocked | DrumsLocked),
            pitch: if matches!(input, Faster | FasterLocked | DrumsLocked) {
                5.
            } else {
                0.
            },
            key_shift: if input == Shift { 2 } else { 0 },
            parts: if matches!(input, Drums | DrumsLocked) {
                parts::DRUMS
            } else {
                parts::ALL
            },
            trim: if input == Pause { 2. } else { 1. },
            ..Deck::default()
        };
    }
    mix.phones.cue[0] = input == Cue;
    mix
}

// Include both stereo buses. Shifting through the same source at native
// speed with Key Lock on or off must give the same fingerprint.
fn fingerprint(mut hash: u64, block: &[Output]) -> u64 {
    for frame in block {
        for x in frame.master.into_iter().chain(frame.phones) {
            hash = hash.rotate_left(7) ^ u64::from(x.to_bits());
            hash = hash.wrapping_mul(0x100000001b3);
        }
    }
    hash
}

fn measure(name: &str, mut mix: Mixer, block: &mut [Output], pause: bool) -> Result<u64> {
    let frames = block.len();
    let n = RATE as usize / frames;
    let mut times = Vec::with_capacity(8 * n);
    let first = Instant::now();
    mix.render(block);
    let first_us = first.elapsed().as_secs_f64() * 1e6;
    for _ in 1..n {
        mix.render(block);
    }
    if pause {
        // A previously active strip may behave differently from a cold one
        // after the compressor and filters spend several seconds releasing.
        mix.board.decks[0].playing = false;
        for _ in 0..20 * n {
            mix.render(block);
        }
    }
    let mut hash = 0;
    let mut peak = 0f32;
    for _ in 0..8 * n {
        let start = Instant::now();
        let levels = mix.render(block);
        times.push(start.elapsed().as_nanos() as u64);
        peak = peak.max(levels.master);
        hash = fingerprint(hash, block);
    }
    let playing = mix.board.decks.iter().filter(|d| d.playing).count();
    ensure!(
        (peak > 0.001) == (playing > 0) && peak.is_finite(),
        "{name}: check output"
    );
    let mut row = timing(name, RATE, frames, first_us, &mut times);
    row["playing"] = json!(playing);
    row["peak"] = json!(peak);
    row["fingerprint"] = json!(format!("{hash:016x}"));
    println!("{row}");
    Ok(hash)
}

fn timing(
    name: &str,
    hz: u32,
    frames: usize,
    first_us: f64,
    times: &mut [u64],
) -> serde_json::Value {
    times.sort_unstable();
    let budget = frames as f64 * 1e9 / f64::from(hz);
    let mean = times.iter().sum::<u64>() as f64 / times.len() as f64;
    let at = |pct: usize| times[(times.len() - 1) * pct / 100] as f64 / 1e3;
    json!({
            "case": name, "rate": hz, "blockFrames": frames, "blocks": times.len(),
            "budgetUs": budget / 1e3, "firstUs": first_us, "meanUs": mean / 1e3,
            "medianUs": at(50), "p95Us": at(95), "p99Us": at(99), "maxUs": at(100),
            "meanLoadPct": mean * 100. / budget, "p99LoadPct": at(99) * 1e5 / budget,
            "overBudget": times.iter().filter(|&&t| t as f64 > budget).count(),
    })
}

// Match the desktop's master and headphone converter, including its running
// sample clock. A room keeps filtering through moments of zero drift.
fn device(name: &str, hz: u32, follow: Option<f64>, block: &mut [Output]) {
    let mut adapter = rate::DeviceRate::<2>::new(RATE, hz);
    adapter.follow(follow.is_some());
    let signal: Vec<_> = (0..4096)
        .map(|i| {
            let x = (i as f32 * 0.125).sin();
            [[x, -x], [0.25 * x, 0.5 * x]]
        })
        .collect();
    let step = HZ / f64::from(hz) * follow.unwrap_or(1.);
    let mut phase = 1.;
    let mut next = 0usize;
    let n = hz as usize / block.len();
    let mut times = Vec::with_capacity(8 * n);
    let mut hash = 0;
    let mut first_us = 0.;
    for index in 0..9 * n {
        let start = Instant::now();
        for frame in block.iter_mut() {
            while phase >= 1. {
                adapter.push(signal[next % signal.len()]);
                next += 1;
                phase -= 1.;
            }
            [frame.master, frame.phones] = adapter.at(phase);
            phase += step;
        }
        let ns = start.elapsed().as_nanos() as u64;
        if index == 0 {
            first_us = ns as f64 / 1e3;
        } else if index >= n {
            times.push(ns);
            hash = fingerprint(hash, block);
        }
    }
    let mut row = timing(name, hz, block.len(), first_us, &mut times);
    row["delayFrames"] = json!(adapter.delay());
    row["roomRatio"] = json!(follow);
    row["fingerprint"] = json!(format!("{hash:016x}"));
    println!("{row}");
}

fn main() -> Result<()> {
    let mut cases = if std::env::args().any(|a| a == "--output") {
        output_cases()
    } else {
        cases()
    };
    let mut adapters = [
        ("solo-48", 48000, None),
        ("room-48", 48000, Some(1.)),
        ("room-48-drift", 48000, Some(1.003)),
        ("solo-44", 44100, None),
        ("room-44-drift", 44100, Some(1.003)),
    ];
    let mut device_only = false;
    let mut frames = 240;
    for arg in std::env::args().skip(1) {
        if arg == "--reverse" {
            cases.reverse();
            adapters.reverse();
        } else if arg == "--output" {
            continue;
        } else if arg == "--device" {
            device_only = true;
        } else {
            frames = arg.parse::<usize>()?;
        }
    }
    ensure!((32..=BLOCK).contains(&frames), "Use 32 to {BLOCK} frames");
    let mut block = vec![Output::default(); frames];
    if device_only {
        for (name, hz, follow) in adapters {
            device(name, hz, follow, &mut block);
        }
        return Ok(());
    }
    let sources = (0..4).map(source).collect::<Result<Vec<_>>>()?;
    let mut native = None;
    for (name, count, input, output) in cases {
        let mix = prepare(&sources[..count], input, output);
        let hash = measure(name, mix, &mut block, input == Input::Pause)?;
        if matches!(name, "native" | "native-locked") {
            ensure!(
                *native.get_or_insert(hash) == hash,
                "Native Key Lock changed samples"
            );
        }
    }
    Ok(())
}
