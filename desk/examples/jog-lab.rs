//! cargo run --release -p selecta-desk --example jog-lab -- [folder] [before]
//!
//! Turns simulated jog wheels on the real mixer without a sound device and
//! measures how the record follows the hand. A folder also gets WAV files.
use anyhow::Result;
use selecta_desk::jog::{JogSettings, TurnFilter};
use selecta_engine::*;
use std::{sync::Arc, time::Duration};

const RATE: usize = 48000;
const MS: usize = RATE / 1000;
const TURN: f64 = 1.8;

/// How a wheel reports: counts in a turn, and milliseconds between looks at it.
struct Wheel {
    name: &'static str,
    turn: u32,
    poll: usize,
}
/// Reports reach the desk up to `usb` ms late, and the mixer up to `net` ms
/// after that, at its next block of sound.
struct Path {
    name: &'static str,
    usb: usize,
    net: usize,
}
const BLOCK_MS: usize = 10;
struct Hand {
    name: &'static str,
    seconds: f64,
    /// Seconds of record under the hand after `t` seconds.
    at: fn(f64) -> f64,
    /// Steady part to judge, in ms.
    steady: std::ops::Range<usize>,
}

#[derive(Default)]
struct Run {
    /// Seconds of record that passed the needle, one value per ms.
    pos: Vec<f64>,
    sound: Vec<f32>,
    /// ms when the last report arrived, and all the travel it added up to.
    last: usize,
    told: f64,
}

fn render(wheel: &Wheel, path: &Path, hand: &Hand, clip: &Arc<Clip>) -> Result<Run> {
    let mut m = Mixer::default();
    let start = clip.frames() as f64 / 2.;
    m.board.decks[0] = Deck {
        id: clip.id,
        length: clip.frames(),
        rev: 1,
        starts: 1,
        playing: true,
        fader: 1.,
        pos: start,
        ..Deck::default()
    };
    m.clips[0] = Some(clip.clone());
    let deck = m.board.decks[0];
    m.board
        .apply(Actor::Solo, Change::new(0, Op::Touch, 1.).on(&deck))?;
    let mut filter = TurnFilter::default();
    let settings = JogSettings {
        ticks: wheel.turn,
        ..Default::default()
    };
    let total = (hand.seconds * 1000.) as usize + 600;
    let mut run = Run::default();
    let (mut seen, mut seed) = (0i64, 7u32);
    let mut late = |limit: usize| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed >> 16) as usize % (limit + 1)
    };
    let (mut heard, mut due) = (0, 0);
    let mut queue = std::collections::VecDeque::new();
    let mut out = [Output::default(); MS];
    for ms in 0..total {
        if ms.is_multiple_of(wheel.poll) {
            let t = (ms as f64 / 1000.).min(hand.seconds);
            let count = ((hand.at)(t) / TURN * f64::from(wheel.turn)).floor() as i64;
            if count != seen {
                heard = heard.max(ms + late(path.usb));
                due = due.max(heard + late(path.net));
                queue.push_back((due, heard, count - seen));
                seen = count;
            }
        }
        if ms.is_multiple_of(BLOCK_MS) {
            while queue.front().is_some_and(|q| q.0 <= ms) {
                let (_, at, ticks) = queue.pop_front().unwrap_or_default();
                let now = Duration::from_millis(at as u64);
                if let Some((turn, glide)) = filter.motion_at(now, settings, true, ticks as f64) {
                    let deck = m.board.decks[0];
                    let mut change = Change::new(0, Op::Wheel, turn).on(&deck);
                    change.jog_breaks_sync = Some(false);
                    change.glide = (!before()).then_some(glide);
                    m.board.apply(Actor::Solo, change)?;
                    run.last = ms;
                    run.told += turn / RATE as f64;
                }
            }
        }
        m.render(&mut out);
        run.sound.extend(out.iter().map(|o| o.a[0]));
        run.pos.push((m.board.decks[0].pos - start) / RATE as f64);
    }
    Ok(run)
}

struct Score {
    delay: f64,
    error: f64,
    ripple: f64,
    still: f64,
    clicks: usize,
    stop: usize,
    missed: f64,
}
fn judge(run: &Run, hand: &Hand) -> Score {
    let truth = |ms: f64| (hand.at)((ms / 1000.).clamp(0., hand.seconds));
    let all = 0..(hand.seconds * 1000.) as usize;
    // The hand's path this much later fits the record best.
    let miss = |delay: f64, range: std::ops::Range<usize>| {
        let n = range.len() as f64;
        (range
            .map(|i| (run.pos[i] - truth(i as f64 + 1. - delay)).powi(2))
            .sum::<f64>()
            / n)
            .sqrt()
    };
    let delay = (0..300)
        .map(f64::from)
        .min_by(|a, b| miss(*a, all.clone()).total_cmp(&miss(*b, all.clone())))
        .unwrap_or_default();
    // Speed over 5 ms, against the hand's.
    let speed = |i: usize| (run.pos[i] - run.pos[i - 5]) * 200.;
    let wish = |i: usize| (truth(i as f64 + 1. - delay) - truth(i as f64 - 4. - delay)) * 200.;
    let steady = hand.steady.clone();
    let n = steady.len() as f64;
    let mean = steady.clone().map(|i| wish(i).abs()).sum::<f64>() / n;
    let rough = steady
        .clone()
        .map(|i| (speed(i) - wish(i)).powi(2))
        .sum::<f64>()
        / n;
    let still = steady
        .clone()
        .filter(|&i| wish(i).abs() > mean * 0.2 && run.pos[i] == run.pos[i - 1])
        .count();
    // A smooth tone bends little from one sample to the next. A cut does not.
    let bend = |i: usize| {
        let near = i.saturating_sub(12)..(i + 13).min(run.pos.len() - 1);
        let top = near.map(|i| (run.pos[i + 1] - run.pos[i]).abs() * 1000.);
        let step = top.fold(0., f64::max) * 440. * std::f64::consts::TAU / RATE as f64;
        0.004 + 0.75 * (step * step) as f32
    };
    let clicks = run
        .sound
        .windows(3)
        .enumerate()
        .filter(|(i, w)| (w[0] - 2. * w[1] + w[2]).abs() > bend(i / MS))
        .count();
    let end = run.pos.last().copied().unwrap_or_default();
    let rest = run
        .pos
        .iter()
        .rposition(|p| (p - end).abs() > 1e-9)
        .map_or(0, |i| i + 1);
    Score {
        delay,
        error: miss(delay, all) * 1000.,
        ripple: 100. * rough.sqrt() / mean,
        still: 100. * still as f64 / n,
        clicks,
        stop: rest.saturating_sub(run.last),
        missed: (end - run.told) * RATE as f64,
    }
}

fn tone() -> Vec<Stereo> {
    (0..RATE * 24)
        .map(|i| [(i as f32 * 440. * std::f32::consts::TAU / RATE as f32).sin() * 0.5; 2])
        .collect()
}
/// Kick, hat and a held chord at 120 beats per minute.
fn drums() -> Vec<Stereo> {
    let mut noise = 1u32;
    (0..RATE * 24)
        .map(|i| {
            let t = (i % (RATE / 2)) as f32 / RATE as f32;
            let hat = ((i + RATE / 4) % (RATE / 2)) as f32 / RATE as f32;
            noise = noise.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let kick =
                (std::f32::consts::TAU * (45. * t - 6. * (-t * 30.).exp())).sin() * (-t * 9.).exp();
            let hiss = (noise as f32 / u32::MAX as f32 - 0.5) * (-hat * 40.).exp();
            let chord: f32 = [220., 277.2, 329.6]
                .iter()
                .map(|f| (i as f32 / RATE as f32 * f * std::f32::consts::TAU).sin())
                .sum();
            [kick * 0.5 + hiss * 0.3 + chord * 0.05; 2]
        })
        .collect()
}
fn save(path: &std::path::Path, sound: &[f32]) -> Result<()> {
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: RATE as u32,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut wav = hound::WavWriter::create(path, spec)?;
    for x in sound {
        wav.write_sample((x.clamp(-1., 1.) * 32767.) as i16)?;
    }
    Ok(wav.finalize()?)
}

const WHEELS: [Wheel; 3] = [
    Wheel {
        name: "720",
        turn: 720,
        poll: 1,
    },
    Wheel {
        name: "3600",
        turn: 3600,
        poll: 1,
    },
    Wheel {
        name: "12900",
        turn: 12900,
        poll: 1,
    },
];
const PATHS: [Path; 3] = [
    Path {
        name: "alone",
        usb: 1,
        net: 0,
    },
    Path {
        name: "bursts",
        usb: 12,
        net: 0,
    },
    Path {
        name: "room",
        usb: 1,
        net: 30,
    },
];
fn hands() -> Vec<Hand> {
    vec![
        Hand {
            name: "0.02x",
            seconds: 4.,
            at: |t| t * 0.02,
            steady: 1000..3900,
        },
        Hand {
            name: "0.05x",
            seconds: 4.,
            at: |t| t * 0.05,
            steady: 1000..3900,
        },
        Hand {
            name: "0.1x",
            seconds: 4.,
            at: |t| t * 0.1,
            steady: 1000..3900,
        },
        Hand {
            name: "0.3x",
            seconds: 4.,
            at: |t| t * 0.3,
            steady: 1000..3900,
        },
        Hand {
            name: "1x",
            seconds: 4.,
            at: |t| t,
            steady: 1000..3900,
        },
        // From rest to 0.4x over four seconds.
        Hand {
            name: "slow start",
            seconds: 4.,
            at: |t| t * t * 0.05,
            steady: 800..3900,
        },
        // 0.15x forward and back every four seconds.
        Hand {
            name: "slow turn back",
            seconds: 4.,
            at: |t| 0.15 * (t * std::f64::consts::FRAC_PI_2).sin() / std::f64::consts::FRAC_PI_2,
            steady: 300..3900,
        },
        // Four strokes a second, at up to 3x.
        Hand {
            name: "scratch",
            seconds: 3.,
            at: |t| 3. * (1. - (t * 8. * std::f64::consts::PI).cos()) / (8. * std::f64::consts::PI),
            steady: 300..2900,
        },
        // One hard stroke from rest.
        Hand {
            name: "flick",
            seconds: 0.4,
            at: |t| if t < 0.1 { 0. } else { (t - 0.1) * 5. },
            steady: 200..390,
        },
    ]
}

/// `before` as the second word plays the turns as 0.8.7 did.
fn before() -> bool {
    std::env::args().nth(2).is_some_and(|x| x == "before")
}

fn main() -> Result<()> {
    let folder = std::env::args().nth(1).map(std::path::PathBuf::from);
    let tone = Arc::new(Clip::new(Id([1; 32]), tone()));
    let drums = Arc::new(Clip::new(Id([2; 32]), drums()));
    println!(
        "wheel  path    hand            delay ms  error ms  ripple %  still %  clicks  stops ms  missed"
    );
    for wheel in &WHEELS {
        for path in &PATHS {
            for hand in &hands() {
                let run = render(wheel, path, hand, &tone)?;
                let s = judge(&run, hand);
                println!(
                    "{:6} {:7} {:15} {:8.0} {:9.2} {:9.0} {:8.0} {:7} {:9} {:7.3}",
                    wheel.name,
                    path.name,
                    hand.name,
                    s.delay,
                    s.error,
                    s.ripple,
                    s.still,
                    s.clicks,
                    s.stop,
                    s.missed
                );
                if let Some(folder) = &folder
                    && path.usb < 5
                    && path.net == 0
                {
                    let name = format!("{} {}", wheel.name, hand.name);
                    save(&folder.join(format!("{name} tone.wav")), &run.sound)?;
                    let run = render(wheel, path, hand, &drums)?;
                    save(&folder.join(format!("{name} drums.wav")), &run.sound)?;
                }
            }
        }
    }
    Ok(())
}
