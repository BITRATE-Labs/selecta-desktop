//! Master chain measurements for tuning the performance() defaults as a set.
//! Measurement only: every candidate value is set at runtime on MasterBus.
//! SELECTA_CHAIN_STACK="a;b;c;d" four tracks with valid BPMs, stacked tempo-synced
//! SELECTA_CHAIN_SINGLES="a;b;..." tracks measured alone
//! SELECTA_CHAIN_OUT=<dir> renders
//! cargo test --release -p selecta-engine --test chain_probe -- --ignored --nocapture <name>
//! Loudness is ungated-block BS.1770 K-weighting with the -70/-10 gates
//! ("LUFS" below), true peak is 4x windowed-sinc interpolation (dBTP-ish).
use selecta_engine::*;
use std::sync::Arc;

struct Track {
    entry: Entry,
    clip: Arc<Clip>,
    name: String,
}

fn tracks(var: &str) -> Option<Vec<Track>> {
    let list = std::env::var(var).ok()?;
    Some(
        list.split(';')
            .filter(|p| !p.is_empty())
            .map(|p| {
                let path = std::path::Path::new(p);
                let entry = scan(path).unwrap();
                let clip = decode(&entry).unwrap();
                let name: String = path
                    .file_stem()
                    .unwrap()
                    .to_string_lossy()
                    .chars()
                    .take(28)
                    .collect();
                println!(
                    "# {:6.2} BPM {:6.1} s {}",
                    entry.marks.bpm,
                    clip.frames() as f64 / RATE as f64,
                    name
                );
                Track { entry, clip, name }
            })
            .collect(),
    )
}

fn db(x: f64) -> f64 {
    20. * x.max(1e-12).log10()
}
fn lin(db: f32) -> f32 {
    10f32.powf(db / 20.)
}

/// Decks 0..n hold the tracks a third in (or at `start`), 1..n synced to deck 0.
fn mixer(ts: &[&Track], bus: MasterBus, lock: bool, pitch: f64, start: Option<f64>) -> Mixer {
    let mut m = Mixer::default();
    m.board.output = bus;
    m.board.tempo_master = Some(0);
    for (i, t) in ts.iter().enumerate() {
        let step = beat(t.entry.marks.bpm);
        let pos = start.unwrap_or_else(|| {
            let beats =
                ((t.clip.frames() as f64 / 3. - t.entry.marks.grid) / step / 16.).round() * 16.;
            t.entry.marks.grid + beats * step
        });
        m.clips[i] = Some(t.clip.clone());
        m.board.decks[i] = Deck {
            id: t.entry.id,
            length: t.clip.frames(),
            playing: true,
            pos,
            marks: t.entry.marks,
            rev: 1,
            starts: 1,
            lock,
            pitch: if i == 0 { pitch } else { 0. },
            sync: i != 0,
            leader: 0,
            ..Default::default()
        };
    }
    m
}

// ---------------------------------------------------------------- meters

#[derive(Clone, Copy, Default)]
struct Biquad {
    b: [f64; 3],
    a: [f64; 2],
    z: [f64; 2],
}
impl Biquad {
    fn new(b: [f64; 3], a: [f64; 2]) -> Self {
        Self { b, a, z: [0.; 2] }
    }
    fn run(&mut self, x: f64) -> f64 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        y
    }
}

const TAPS: usize = 32;
fn sinc_table() -> [[f32; TAPS]; 3] {
    let mut c = [[0f32; TAPS]; 3];
    for (p, row) in c.iter_mut().enumerate() {
        let t = 15. + 0.25 * (p + 1) as f64;
        for (j, v) in row.iter_mut().enumerate() {
            let x = t - j as f64;
            let s = if x == 0. {
                1.
            } else {
                (std::f64::consts::PI * x).sin() / (std::f64::consts::PI * x)
            };
            let w = 0.5 * (1. + (std::f64::consts::PI * x / 16.5).cos());
            *v = (s * w) as f32;
        }
    }
    c
}

struct Meter {
    k: [[Biquad; 2]; 2],
    slice: f64,
    slice_n: usize,
    slices: Vec<f64>,
    power: f64,
    n: usize,
    peak: f32,
    tp: f32,
    hist: [[f32; TAPS]; 2],
    coef: [[f32; TAPS]; 3],
    knee: f32,
    over_knee: usize,
}
impl Meter {
    fn new(knee: f32) -> Self {
        let shelf = Biquad::new(
            [1.53512485958697, -2.69169618940638, 1.19839281085285],
            [-1.69065929318241, 0.73248077421585],
        );
        let hp = Biquad::new([1., -2., 1.], [-1.99004745483398, 0.99007225036621]);
        Self {
            k: [[shelf, hp]; 2],
            slice: 0.,
            slice_n: 0,
            slices: vec![],
            power: 0.,
            n: 0,
            peak: 0.,
            tp: 0.,
            hist: [[0.; TAPS]; 2],
            coef: sinc_table(),
            knee,
            over_knee: 0,
        }
    }
    fn add(&mut self, s: Stereo) {
        for c in 0..2 {
            let x = s[c];
            let shelf = self.k[c][0].run(f64::from(x));
            let kx = self.k[c][1].run(shelf);
            self.slice += kx * kx;
            self.power += f64::from(x * x);
            self.peak = self.peak.max(x.abs());
            self.over_knee += usize::from(x.abs() > self.knee);
            let h = &mut self.hist[c];
            h.copy_within(1.., 0);
            h[TAPS - 1] = x;
            for row in &self.coef {
                let y: f32 = row.iter().zip(h.iter()).map(|(a, b)| a * b).sum();
                self.tp = self.tp.max(y.abs());
            }
        }
        self.n += 1;
        self.slice_n += 1;
        if self.slice_n == RATE as usize / 10 {
            self.slices.push(self.slice / self.slice_n as f64);
            self.slice = 0.;
            self.slice_n = 0;
        }
    }
    fn lufs(&self) -> f64 {
        let blocks: Vec<f64> = self
            .slices
            .windows(4)
            .map(|w| w.iter().sum::<f64>() / 4.)
            .collect();
        let l = |p: f64| -0.691 + 10. * p.max(1e-20).log10();
        let gated = |min: f64| {
            let v: Vec<f64> = blocks.iter().copied().filter(|&p| l(p) > min).collect();
            v.iter().sum::<f64>() / v.len().max(1) as f64
        };
        let abs = gated(-70.);
        l(gated(l(abs) - 10.))
    }
    fn rms(&self) -> f64 {
        10. * (self.power / (2 * self.n.max(1)) as f64).max(1e-20).log10()
    }
    fn peak_db(&self) -> f64 {
        db(f64::from(self.peak))
    }
    fn tp_db(&self) -> f64 {
        db(f64::from(self.tp.max(self.peak)))
    }
    fn knee_pct(&self) -> f64 {
        100. * self.over_knee as f64 / (2 * self.n.max(1)) as f64
    }
}

// ---------------------------------------------------------------- rider emulation

/// The engine's rider rule, run outside the engine through the master volume
/// (board.master sits ahead of the compressor and limiter, after a flat tone
/// stage), so values that are compile-time constants can be tried. Control rate
/// is 1 ms, using the deepest limiter reduction in each millisecond.
#[derive(Clone, Copy, Debug)]
struct Emu {
    target_db: f32,
    attack_s: f32,
    release_db_s: f32,
    max_db: f32,
    hold_s: f32,
    /// Level gate: release only while the pre-rider chain input peak (slow
    /// fall `fall_db_s`) is within `margin_db` of the limiter threshold, or
    /// once it has been quiet for `freeze_s`. Infinite margin = no gate.
    margin_db: f32,
    fall_db_s: f32,
    freeze_s: f32,
}
const CURRENT_RIDER: Emu = Emu {
    target_db: 0.3,
    attack_s: 0.75,
    release_db_s: 0.5,
    max_db: 12.,
    hold_s: 0.,
    margin_db: f32::INFINITY,
    fall_db_s: 6.,
    freeze_s: 20.,
};
struct EmuState {
    g: f32,
    held: u32,
    peak: f32,
    quiet: u32,
}
impl EmuState {
    /// `pre` is the deepest pre-rider chain-input peak in these `n` samples,
    /// `threshold` the limiter threshold.
    fn step(&mut self, e: &Emu, limiter: f32, pre: f32, threshold: f32, n: usize) {
        let target = lin(-e.target_db);
        let step = 1. / (e.attack_s * RATE as f32);
        let rise = lin(e.release_db_s / RATE as f32);
        let floor = lin(-e.max_db);
        let fall = lin(-e.fall_db_s / RATE as f32);
        let freeze = (e.freeze_s * RATE as f32) as u32;
        for _ in 0..n {
            self.peak = (self.peak * fall).max(pre);
            if self.peak >= threshold * lin(-e.margin_db) {
                self.quiet = 0;
            } else {
                self.quiet = (self.quiet + 1).min(freeze);
            }
            if limiter < target {
                let excess = 1. - limiter / target;
                self.g = (self.g * (1. - excess * step)).max(floor);
                self.held = (e.hold_s * RATE as f32) as u32;
            } else if self.held > 0 {
                self.held -= 1;
            } else if self.quiet == 0 || self.quiet == freeze {
                self.g = (self.g * rise).min(1.);
            }
        }
    }
}

// ---------------------------------------------------------------- runner

#[derive(Clone, Copy, Default)]
struct Tick {
    lim: f32,
    comp: f32,
    rider: f32,
    out: f32, // mean square of the master in this 10 ms
    inp: f32, // mean square of the summed channels
    pre: f32, // peak of the pre-rider chain input (channel sum * headroom)
}

fn sum_peak(f: &Output) -> f32 {
    let s = [0, 1].map(|k| f.a[k] + f.b[k] + f.c[k] + f.d[k]);
    s[0].abs().max(s[1].abs())
}

struct Run {
    trace: Vec<Tick>,
    out: Meter,
    input: Meter,
    from: usize,
    kept: Vec<Stereo>,
}
impl Run {
    fn window(&self) -> &[Tick] {
        &self.trace[self.from.min(self.trace.len())..]
    }
    fn busy(&self) -> f64 {
        let w = self.window();
        100. * w.iter().filter(|t| t.lim > 0.05).count() as f64 / w.len() as f64
    }
    fn mean(&self, f: impl Fn(&Tick) -> f32) -> f64 {
        let w = self.window();
        w.iter().map(|t| f64::from(f(t))).sum::<f64>() / w.len() as f64
    }
    fn max(&self, f: impl Fn(&Tick) -> f32) -> f32 {
        self.window().iter().map(f).fold(0., f32::max)
    }
    fn over1(&self) -> f64 {
        let w = self.window();
        100. * w.iter().filter(|t| t.lim > 1.).count() as f64 / w.len() as f64
    }
    /// Seconds from the start until the rider first reaches 90 % of its deepest travel.
    fn settle(&self) -> f64 {
        let m = self.trace.iter().map(|t| t.rider).fold(0., f32::max);
        if m < 0.5 {
            return 0.;
        }
        self.trace
            .iter()
            .position(|t| t.rider >= 0.9 * m)
            .map_or(-1., |i| i as f64 / 100.)
    }
    fn row(&self) -> String {
        format!(
            "in {:6.2} LUFS {:6.2} dBTP | out {:6.2} LUFS rms {:6.2} tp {:6.2} crest {:5.2} | lim busy {:5.1}% mean {:5.2} max {:5.2} >1dB {:5.1}% | knee {:6.2}% | comp {:5.2}/{:5.2} | rider {:5.2}/{:5.2} settle {:5.1}s",
            self.input.lufs(),
            self.input.tp_db(),
            self.out.lufs(),
            self.out.rms(),
            self.out.tp_db(),
            self.out.tp_db() - self.out.rms(),
            self.busy(),
            self.mean(|t| t.lim),
            self.max(|t| t.lim),
            self.over1(),
            self.out.knee_pct(),
            self.mean(|t| t.comp),
            self.max(|t| t.comp),
            self.mean(|t| t.rider),
            self.max(|t| t.rider),
            self.settle()
        )
    }
}

fn knee_of(bus: &MasterBus) -> f32 {
    lin(bus.ceiling - 1.5)
}

/// Render `seconds` in 10 ms ticks; stats from `from` seconds on.
fn run(
    m: &mut Mixer,
    seconds: f64,
    from: f64,
    emu: Option<Emu>,
    keep: bool,
    mut sched: impl FnMut(f64, &mut Mixer),
) -> Run {
    let knee = knee_of(&m.board.output);
    let base = m.board.master;
    // Pre-rider chain input = channel sum * headroom * master volume.
    let pre_gain = lin(-m.board.output.headroom) * base;
    let mut st = EmuState {
        g: 1.,
        held: 0,
        peak: 0.,
        quiet: 0,
    };
    let mut r = Run {
        trace: vec![],
        out: Meter::new(knee),
        input: Meter::new(knee),
        from: (from * 100.) as usize,
        kept: vec![],
    };
    let mut frames = vec![Output::default(); BLOCK];
    let ticks = (seconds * 100.) as usize;
    for tick in 0..ticks {
        sched(tick as f64 / 100., m);
        let mut t = Tick::default();
        if let Some(e) = emu {
            for chunk in frames.chunks_mut(48) {
                m.board.master = base * st.g;
                let lv = m.render(chunk);
                let pre = chunk.iter().map(sum_peak).fold(0., f32::max) * pre_gain;
                st.step(&e, lin(-lv.limiting), pre, knee, chunk.len());
                t.lim = t.lim.max(lv.limiting);
                t.comp = t.comp.max(lv.compression);
            }
            m.board.master = base;
            t.rider = -20. * st.g.log10();
        } else {
            let lv = m.render(&mut frames);
            t.lim = lv.limiting;
            t.comp = lv.compression;
            t.rider = lv.rider;
        }
        let mut ms = 0f64;
        let mut is = 0f64;
        for f in &frames {
            let s = [0, 1].map(|k| f.a[k] + f.b[k] + f.c[k] + f.d[k]);
            is += f64::from(s[0] * s[0] + s[1] * s[1]);
            ms += f64::from(f.master[0] * f.master[0] + f.master[1] * f.master[1]);
            if tick >= r.from {
                r.out.add(f.master);
                r.input.add(s);
            }
            if keep {
                r.kept.push(f.master);
            }
        }
        t.out = (ms / (2 * frames.len()) as f64) as f32;
        t.inp = (is / (2 * frames.len()) as f64) as f32;
        t.pre = frames.iter().map(sum_peak).fold(0., f32::max) * pre_gain;
        r.trace.push(t);
    }
    r
}

fn write_wav(dir: &std::path::Path, name: &str, x: &[Stereo], gain_db: f64) {
    std::fs::create_dir_all(dir).unwrap();
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: RATE,
        bits_per_sample: 24,
        sample_format: hound::SampleFormat::Int,
    };
    let mut w = hound::WavWriter::create(dir.join(name), spec).unwrap();
    // tempo_probe convention: every file 0.4 (-7.96 dB) down so nothing clips.
    let g = 0.4 * 10f32.powf(gain_db as f32 / 20.);
    for v in x.iter().flatten() {
        w.write_sample(((v * g).clamp(-1., 1.) * 8388607.).round() as i32)
            .unwrap();
    }
    w.finalize().unwrap();
}

// ---------------------------------------------------------------- configs

fn perf() -> MasterBus {
    MasterBus::performance()
}
fn bare() -> MasterBus {
    MasterBus {
        limiter: false,
        compressor: false,
        clip: false,
        rider: false,
        headroom: 0.,
        ..perf()
    }
}
fn stages() -> Vec<(&'static str, MasterBus)> {
    vec![
        ("bare (all off, headroom 0)", bare()),
        (
            "headroom 5 only",
            MasterBus {
                headroom: 5.,
                ..bare()
            },
        ),
        (
            "hr5 + compressor only",
            MasterBus {
                headroom: 5.,
                compressor: true,
                ..bare()
            },
        ),
        (
            "hr5 + limiter only (no clip)",
            MasterBus {
                headroom: 5.,
                limiter: true,
                ..bare()
            },
        ),
        (
            "hr5 + limiter + clip",
            MasterBus {
                headroom: 5.,
                limiter: true,
                clip: true,
                ..bare()
            },
        ),
        (
            "perf, rider off",
            MasterBus {
                rider: false,
                ..perf()
            },
        ),
        ("perf (shipped)", perf()),
    ]
}

// ---------------------------------------------------------------- tests

/// Scenario 1: each single track, whole file, original tempo, stage by stage.
#[test]
#[ignore = "needs SELECTA_CHAIN_SINGLES"]
fn singles_by_stage() {
    let Some(ts) = tracks("SELECTA_CHAIN_SINGLES") else {
        return;
    };
    for t in &ts {
        let secs = (t.clip.frames() as f64 / RATE as f64 - 1.).floor();
        println!("== {} ({secs:.0} s, whole file)", t.name);
        for (name, bus) in stages() {
            let mut m = mixer(&[t], bus, false, 0., Some(0.));
            let r = run(&mut m, secs, 0., None, false, |_, _| {});
            println!("{name:30} | {}", r.row());
        }
    }
}

/// Scenario 2: Key Lock at 0, +6, -6 % against free tempo, 60 s from a third in.
#[test]
#[ignore = "needs SELECTA_CHAIN_SINGLES"]
fn singles_key_lock() {
    let Some(ts) = tracks("SELECTA_CHAIN_SINGLES") else {
        return;
    };
    for t in &ts {
        println!("== {}", t.name);
        for (lock, pitch) in [(false, 0.), (true, 0.), (true, 6.), (true, -6.)] {
            let mut m = mixer(&[t], perf(), lock, pitch, None);
            let r = run(&mut m, 60., 10., None, false, |_, _| {});
            println!("lock {:5} {pitch:+3.0}% | {}", lock, r.row());
        }
    }
}

/// Scenario 3: every subset of the four stack tracks at full fader. All four
/// decks always play (same tempo and positions); faders pick the subset.
#[test]
#[ignore = "needs SELECTA_CHAIN_STACK"]
fn stacks() {
    let Some(ts) = tracks("SELECTA_CHAIN_STACK") else {
        return;
    };
    let refs: Vec<&Track> = ts.iter().collect();
    let mut solo_power = [0f64; 4];
    let mut masks: Vec<u8> = (1..16).collect();
    masks.sort_by_key(|m| m.count_ones());
    for mask in masks {
        let n = mask.count_ones();
        for rider in [false, true] {
            let mut m = mixer(&refs, MasterBus { rider, ..perf() }, true, 0., None);
            for (i, d) in m.board.decks.iter_mut().enumerate().take(4) {
                d.fader = if mask & (1 << i) != 0 { 1. } else { 0. };
            }
            let r = run(&mut m, 60., 15., None, false, |_, _| {});
            let input = r.input.lufs();
            if n == 1 && !rider {
                solo_power[mask.trailing_zeros() as usize] = 10f64.powf(input / 10.);
            }
            let uncorrelated = 10.
                * (0..4)
                    .filter(|i| mask & (1 << i) != 0)
                    .map(|i| solo_power[i])
                    .sum::<f64>()
                    .log10();
            println!(
                "N={n} mask {mask:04b} rider {:3} | vs power sum {:+5.2} dB | {}",
                if rider { "on" } else { "off" },
                input - uncorrelated,
                r.row()
            );
        }
    }
}

/// Scenario 3b: the four-stack with its input raised by the 6 and 8 deck
/// extrapolations (through the master volume, which sits ahead of the chain).
#[test]
#[ignore = "needs SELECTA_CHAIN_STACK"]
fn stack_extrapolated_input() {
    let Some(ts) = tracks("SELECTA_CHAIN_STACK") else {
        return;
    };
    let refs: Vec<&Track> = ts.iter().collect();
    for (label, extra) in [
        ("4 as is", 0.),
        ("6 uncorr +1.76", 1.761),
        ("8 uncorr +3.01", 3.010),
        ("6 corr +3.52", 3.522),
        ("8 corr +6.02", 6.021),
        ("+9", 9.),
        ("+12", 12.),
    ] {
        let mut m = mixer(&refs, perf(), true, 0., None);
        m.board.master *= lin(extra);
        let r = run(&mut m, 60., 15., None, false, |_, _| {});
        println!("{label:16} | {}", r.row());
    }
}

fn breakdown_sched(t: f64, m: &mut Mixer) {
    // 0-20 s all four, 20-32 s only deck 1 at fader 0.25 (-12 dB), 32 s all slam back.
    let quiet = (20. ..32.).contains(&t);
    for (i, d) in m.board.decks.iter_mut().enumerate() {
        d.fader = match (quiet, i) {
            (false, _) => 1.,
            (true, 0) => 0.25,
            _ => 0.,
        };
    }
}

fn breakdown_report(label: &str, r: &Run) -> String {
    let tr = &r.trace;
    let sec = |a: f64, b: f64| &tr[(a * 100.) as usize..(b * 100.) as usize];
    let mean = |s: &[Tick], f: fn(&Tick) -> f32| {
        s.iter().map(|t| f64::from(f(t))).sum::<f64>() / s.len() as f64
    };
    let ms = |s: &[Tick]| 10. * mean(s, |t| t.out).log10();
    let is = |s: &[Tick]| 10. * mean(s, |t| t.inp).log10();
    let steady = sec(10., 20.);
    let quiet = sec(22., 32.);
    let back = sec(32., 50.);
    let steady_max = steady.iter().map(|t| t.lim).fold(0., f32::max);
    let back_max = sec(32., 34.).iter().map(|t| t.lim).fold(0., f32::max);
    let over1 = sec(32., 40.).iter().filter(|t| t.lim > 1.).count() as f64 / 100.;
    let steady_over1 = steady.iter().filter(|t| t.lim > 1.).count() as f64 / 10. / 100. * 8.;
    let rider_steady = mean(steady, |t| t.rider);
    let rider_end_quiet = tr[3199].rider;
    let resettle = back
        .iter()
        .position(|t| t.rider >= rider_steady as f32 - 0.5)
        .map_or(-1., |i| i as f64 / 100.);
    let in_drop = is(steady) - is(quiet);
    format!(
        "{label:28} | input drop {:5.2} | out rms steady {:6.2} quiet {:6.2} (drop {:5.2}) | rider steady {:5.2} at end of quiet {:5.2} (gave back {:5.2}) | limiter steady max {:5.2}, >1dB {:4.2} s per 8 s | re-entry max {:5.2}, >1dB {:4.2} s in first 8 s | rider back within 0.5 dB {:5.2} s | lim mean 32-36 s {:4.2}",
        in_drop,
        ms(steady),
        ms(quiet),
        ms(steady) - ms(quiet),
        rider_steady,
        rider_end_quiet,
        rider_steady - f64::from(rider_end_quiet),
        steady_max,
        steady_over1,
        back_max,
        over1,
        resettle,
        mean(sec(32., 36.), |t| t.lim)
    )
}

/// Scenario 4: four tracks, a 12 s breakdown (about 18 dB down), slam back.
/// Real rider, rider off, the emulated current rider (validation) and holds.
#[test]
#[ignore = "needs SELECTA_CHAIN_STACK"]
fn breakdown() {
    let Some(ts) = tracks("SELECTA_CHAIN_STACK") else {
        return;
    };
    let refs: Vec<&Track> = ts.iter().collect();
    let off = MasterBus {
        rider: false,
        ..perf()
    };
    let mut cases: Vec<(String, MasterBus, Option<Emu>)> = vec![
        ("real rider (shipped)".into(), perf(), None),
        ("rider off".into(), off, None),
        ("EMU current rider".into(), off, Some(CURRENT_RIDER)),
    ];
    for (hold, release) in [
        (2., 0.5),
        (4., 0.5),
        (8., 0.5),
        (0., 0.25),
        (4., 0.25),
        (4., 1.),
    ] {
        cases.push((
            format!("EMU hold {hold} s rel {release} dB/s"),
            off,
            Some(Emu {
                hold_s: hold,
                release_db_s: release,
                ..CURRENT_RIDER
            }),
        ));
    }
    for (label, bus, emu) in cases {
        let mut m = mixer(&refs, bus, true, 0., None);
        let r = run(&mut m, 50., 10., emu, false, breakdown_sched);
        println!("{}", breakdown_report(&label, &r));
        let line: Vec<String> = [15., 20., 22., 26., 30., 32., 33., 34., 36., 40., 45., 49.9]
            .iter()
            .map(|&s| format!("{s}s {:4.1}", r.trace[(s * 100.) as usize].rider))
            .collect();
        println!("    rider: {}", line.join(" "));
    }
}

/// Scenario 5: one setter at a time around the shipped set.
#[test]
#[ignore = "needs SELECTA_CHAIN_STACK"]
fn sweeps() {
    let Some(ts) = tracks("SELECTA_CHAIN_STACK") else {
        return;
    };
    let refs: Vec<&Track> = ts.iter().collect();
    let p = perf();
    let mut v: Vec<(String, MasterBus)> = vec![("shipped".into(), p)];
    for x in [0., 3., 7., 9.] {
        v.push((format!("headroom {x}"), MasterBus { headroom: x, ..p }));
    }
    for x in [40., 80., 240., 480.] {
        v.push((
            format!("recovery {x} ms"),
            MasterBus {
                recovery_ms: x,
                ..p
            },
        ));
    }
    v.push(("clip off".into(), MasterBus { clip: false, ..p }));
    v.push(("rider off".into(), MasterBus { rider: false, ..p }));
    v.push((
        "compressor off".into(),
        MasterBus {
            compressor: false,
            ..p
        },
    ));
    for x in [-6., -9., -18.] {
        v.push((
            format!("comp threshold {x}"),
            MasterBus { threshold: x, ..p },
        ));
    }
    for x in [1.5, 4.] {
        v.push((format!("comp ratio {x}"), MasterBus { ratio: x, ..p }));
    }
    for x in [2., 30.] {
        v.push((format!("comp attack {x}"), MasterBus { attack_ms: x, ..p }));
    }
    for x in [60., 400.] {
        v.push((
            format!("comp release {x}"),
            MasterBus { release_ms: x, ..p },
        ));
    }
    for x in [0., 5.] {
        v.push((format!("comp makeup {x}"), MasterBus { makeup: x, ..p }));
    }
    for x in [-1., -3.] {
        v.push((format!("ceiling {x}"), MasterBus { ceiling: x, ..p }));
    }
    v.push(("upward on".into(), MasterBus { upward: true, ..p }));
    v.push((
        "multiband on".into(),
        MasterBus {
            multiband: true,
            ..p
        },
    ));
    let which = std::env::var("SELECTA_CHAIN_CASE").unwrap_or_default();
    for (case, lock_track) in [("keylock+6", true), ("4-stack", false)] {
        if !which.is_empty() && which != case {
            continue;
        }
        println!("== {case}");
        for (name, bus) in &v {
            let mut m = if lock_track {
                mixer(&refs[..1], *bus, true, 6., None)
            } else {
                mixer(&refs, *bus, true, 0., None)
            };
            let r = run(&mut m, 45., 15., None, false, |_, _| {});
            println!("{name:20} | {}", r.row());
        }
    }
}

/// Crest scan to find quieter material: decoded track alone, bare chain.
#[test]
#[ignore = "needs SELECTA_CHAIN_SINGLES"]
fn crest_scan() {
    let Some(ts) = tracks("SELECTA_CHAIN_SINGLES") else {
        return;
    };
    for t in &ts {
        let secs = (t.clip.frames() as f64 / RATE as f64 - 1.).floor();
        let mut m = mixer(&[t], bare(), false, 0., Some(0.));
        let r = run(&mut m, secs, 0., None, false, |_, _| {});
        println!(
            "{:28} | {:6.2} LUFS rms {:6.2} sample pk {:6.2} tp {:6.2} crest {:5.2}",
            t.name,
            r.input.lufs(),
            r.input.rms(),
            r.input.peak_db(),
            r.input.tp_db(),
            r.input.tp_db() - r.input.rms()
        );
    }
}

fn combos_list() -> Vec<(&'static str, MasterBus)> {
    let p = perf();
    vec![
        ("shipped", p),
        ("attack 2", MasterBus { attack_ms: 2., ..p }),
        ("attack 4", MasterBus { attack_ms: 4., ..p }),
        (
            "attack 2 rec 200",
            MasterBus {
                attack_ms: 2.,
                recovery_ms: 200.,
                ..p
            },
        ),
        (
            "attack 4 rec 200",
            MasterBus {
                attack_ms: 4.,
                recovery_ms: 200.,
                ..p
            },
        ),
        (
            "rec 200",
            MasterBus {
                recovery_ms: 200.,
                ..p
            },
        ),
        (
            "attack 2 hr 6",
            MasterBus {
                attack_ms: 2.,
                headroom: 6.,
                ..p
            },
        ),
    ]
}

/// Runtime-only combinations on Key Lock +6 (stack track 1), the four-stack
/// and every single at original tempo (60 s from a third in).
#[test]
#[ignore = "needs SELECTA_CHAIN_STACK and SELECTA_CHAIN_SINGLES"]
fn combos() {
    let Some(ts) = tracks("SELECTA_CHAIN_STACK") else {
        return;
    };
    let singles = tracks("SELECTA_CHAIN_SINGLES").unwrap_or_default();
    let refs: Vec<&Track> = ts.iter().collect();
    for (name, bus) in combos_list() {
        println!("== {name}");
        let mut m = mixer(&refs[..1], bus, true, 6., None);
        println!(
            "{:28} | {}",
            "keylock+6 Burr",
            run(&mut m, 45., 15., None, false, |_, _| {}).row()
        );
        let mut m = mixer(&refs, bus, true, 0., None);
        println!(
            "{:28} | {}",
            "4-stack",
            run(&mut m, 45., 15., None, false, |_, _| {}).row()
        );
        for t in &singles {
            let mut m = mixer(&[t], bus, false, 0., None);
            println!(
                "{:28} | {}",
                t.name,
                run(&mut m, 60., 10., None, false, |_, _| {}).row()
            );
        }
    }
}

fn candidate_a() -> MasterBus {
    MasterBus {
        attack_ms: 2.,
        recovery_ms: 200.,
        ..perf()
    }
}
/// B = A plus a rider with a 4 s hold and 0.25 dB/s release. Those are engine
/// constants, so B runs the emulated rider (engine rider off).
const RIDER_B: Emu = Emu {
    hold_s: 4.,
    release_db_s: 0.25,
    ..CURRENT_RIDER
};

/// Shipped vs candidates on the breakdown, four-stack and Key Lock cases,
/// with renders (loudness-matched to shipped when they differ by > 0.5 dB).
#[test]
#[ignore = "needs SELECTA_CHAIN_STACK"]
fn candidates() {
    let Some(ts) = tracks("SELECTA_CHAIN_STACK") else {
        return;
    };
    let out = std::env::var_os("SELECTA_CHAIN_OUT").map(std::path::PathBuf::from);
    let refs: Vec<&Track> = ts.iter().collect();
    let sets: [(&str, MasterBus, Option<Emu>); 3] = [
        ("current", perf(), None),
        ("candA", candidate_a(), None),
        (
            "candB-emulated-rider",
            MasterBus {
                rider: false,
                ..candidate_a()
            },
            Some(RIDER_B),
        ),
    ];
    type Sched = fn(f64, &mut Mixer);
    let none: Sched = |_, _| {};
    let cases: [(&str, bool, f64, f64, Sched); 3] = [
        ("4stack", false, 0., 60., none),
        ("breakdown", false, 0., 50., breakdown_sched),
        ("keylock+6-BurrOak", true, 6., 45., none),
    ];
    for (case, single, pitch, secs, sched) in cases {
        println!("== {case}");
        let mut reference = None;
        for (set, bus, emu) in sets {
            let mut m = if single {
                mixer(&refs[..1], bus, true, pitch, None)
            } else {
                mixer(&refs, bus, true, 0., None)
            };
            let r = run(&mut m, secs, 0., emu, true, sched);
            let lufs = r.out.lufs();
            let reference = *reference.get_or_insert(lufs);
            let gain = if (reference - lufs).abs() > 0.5 {
                reference - lufs
            } else {
                0.
            };
            if case == "breakdown" {
                println!("{}", breakdown_report(set, &r));
            }
            // Steady-state row (from 15 s) for the non-breakdown cases.
            let mut steady = mixer(&refs[..if single { 1 } else { 4 }], bus, true, pitch, None);
            if !single {
                steady.board.decks[0].pitch = 0.;
            }
            let s = run(&mut steady, secs.min(45.), 15., emu, false, sched);
            println!(
                "{set:22} | whole-render {lufs:6.2} LUFS, match gain {gain:+5.2} dB | steady {}",
                s.row()
            );
            if let Some(dir) = &out {
                let name = format!("{case} - {set} - match {gain:+.1}dB.wav");
                write_wav(dir, &name, &r.kept, gain);
            }
        }
    }
}

// ---------------------------------------------------------------- rider release rules

/// All four until `cut`, then deck 0 alone at full fader.
fn four_to_one(t: f64, m: &mut Mixer) {
    for (i, d) in m.board.decks.iter_mut().enumerate() {
        d.fader = if t < 20. || i == 0 { 1. } else { 0. };
    }
}

/// All four until 20 s, silence for `gap` s, then deck 0 alone at full fader.
fn after_silence(gap: f64) -> impl FnMut(f64, &mut Mixer) {
    move |t, m| {
        for (i, d) in m.board.decks.iter_mut().enumerate() {
            d.fader = if t < 20. || (t >= 20. + gap && i == 0) {
                1.
            } else {
                0.
            };
        }
    }
}

/// Rider when the new material starts at `at` s, then seconds until it is
/// within 0.5 dB of unity, and the limiter max from `at` on.
fn entry_report(r: &Run, at: f64) -> String {
    let i = (at * 100.) as usize;
    let tr = &r.trace[i..];
    let back = tr
        .iter()
        .position(|t| t.rider <= 0.5)
        .map_or(-1., |k| k as f64 / 100.);
    let lim = tr.iter().map(|t| t.lim).fold(0., f32::max);
    format!(
        "rider at {at:4.1}s {:5.2} | within 0.5 dB of unity after {back:5.2} s | limiter max after {lim:5.2}",
        r.trace[i].rider
    )
}

/// Slow-falling peak of the pre-rider chain input relative to the limiter
/// threshold, in dB: (min, median) over `a..b` s, one value per 10 ms tick.
fn follower(r: &Run, threshold: f32, fall_db_s: f32, a: f64, b: f64) -> (f32, f32) {
    let fall = lin(-fall_db_s / 100.);
    let mut f = 0f32;
    let mut v = vec![];
    for (k, t) in r.trace.iter().enumerate() {
        f = (f * fall).max(t.pre);
        if (a * 100.) as usize <= k && k < (b * 100.) as usize {
            v.push(20. * (f / threshold).max(1e-9).log10());
        }
    }
    v.sort_by(f32::total_cmp);
    (v[0], v[v.len() / 2])
}

fn gate(margin_db: f32) -> Emu {
    Emu {
        margin_db,
        ..CURRENT_RIDER
    }
}

/// (a) plain hold against (b) level-gated release, emulated, on the four cases.
#[test]
#[ignore = "needs SELECTA_CHAIN_STACK"]
fn hold_vs_gate() {
    let Some(ts) = tracks("SELECTA_CHAIN_STACK") else {
        return;
    };
    let refs: Vec<&Track> = ts.iter().collect();
    let off = MasterBus {
        rider: false,
        ..perf()
    };
    let threshold = knee_of(&off);
    // Levels the gate sees, from the rider-off render.
    {
        let mut m = mixer(&refs, off, true, 0., None);
        let r = run(&mut m, 50., 0., None, false, breakdown_sched);
        for (fall, (a, b, what)) in [3., 6.]
            .into_iter()
            .flat_map(|f| [(10., 20., "4-stack"), (22., 32., "breakdown")].map(|p| (f, p)))
        {
            let (min, med) = follower(&r, threshold, fall, a, b);
            println!(
                "# follower fall {fall} dB/s, {what:10} vs threshold: min {min:6.2} median {med:6.2} dB"
            );
        }
        for (i, t) in refs.iter().enumerate() {
            let mut m = mixer(&refs, off, true, 0., None);
            for (k, d) in m.board.decks.iter_mut().enumerate() {
                d.fader = if k == i { 1. } else { 0. };
            }
            let r = run(&mut m, 60., 0., None, false, |_, _| {});
            for fall in [6., 10., 15.] {
                let (min, med) = follower(&r, threshold, fall, 5., 60.);
                println!(
                    "# follower fall {fall} dB/s, alone {:28} vs threshold: min {min:6.2} median {med:6.2} dB",
                    t.name
                );
            }
        }
    }
    let mut cases: Vec<(String, MasterBus, Option<Emu>)> = vec![
        ("real rider (engine)".into(), perf(), None),
        ("EMU current rider".into(), off, Some(CURRENT_RIDER)),
    ];
    let which = std::env::var("SELECTA_RIDER_RULES").unwrap_or_default();
    for hold in [8., 12., 15.]
        .into_iter()
        .filter(|_| !which.contains("nohold"))
    {
        cases.push((
            format!("EMU (a) hold {hold} s"),
            off,
            Some(Emu {
                hold_s: hold,
                ..CURRENT_RIDER
            }),
        ));
    }
    for fall in [6., 10., 15.] {
        for margin in [6., 8., 10., 12.] {
            cases.push((
                format!("EMU (b) gate -{margin} dB fall {fall} dB/s"),
                off,
                Some(Emu {
                    fall_db_s: fall,
                    ..gate(margin)
                }),
            ));
        }
    }
    for (label, bus, emu) in cases {
        println!("== {label}");
        let mut m = mixer(&refs, bus, true, 0., None);
        let r = run(&mut m, 50., 10., emu, false, breakdown_sched);
        println!("  breakdown   {}", breakdown_report("", &r));
        let mut m = mixer(&refs, bus, true, 0., None);
        let r = run(&mut m, 40., 0., emu, false, four_to_one);
        println!("  4 -> 1      {}", entry_report(&r, 20.));
        for gap in [5., 25., 30.] {
            let mut m = mixer(&refs, bus, true, 0., None);
            let r = run(&mut m, 20. + gap + 20., 0., emu, false, after_silence(gap));
            println!("  gap {gap:2} s   {}", entry_report(&r, 20. + gap));
        }
    }
}

/// The shipped (level-gated) rider on the real engine, the four cases, the
/// steady four-stack, block-size independence and renders against the old
/// rule (emulated: EMU current rider matched the old engine to 0.01 dB).
#[test]
#[ignore = "needs SELECTA_CHAIN_STACK"]
fn rider_cases() {
    let Some(ts) = tracks("SELECTA_CHAIN_STACK") else {
        return;
    };
    let out = std::env::var_os("SELECTA_CHAIN_OUT").map(std::path::PathBuf::from);
    let refs: Vec<&Track> = ts.iter().collect();
    let off = MasterBus {
        rider: false,
        ..perf()
    };
    type Sched = fn(f64, &mut Mixer);
    let cases: [(&str, f64, Sched); 2] = [
        ("breakdown", 50., breakdown_sched),
        ("4to1", 40., four_to_one),
    ];
    for (case, secs, sched) in cases {
        println!("== {case}");
        let mut reference = None;
        for (set, bus, emu) in [
            ("rider-before", off, Some(CURRENT_RIDER)),
            ("rider-after", perf(), None),
        ] {
            let mut m = mixer(&refs, bus, true, 0., None);
            let r = run(&mut m, secs, 10., emu, true, sched);
            if case == "breakdown" {
                println!("{}", breakdown_report(set, &r));
            } else {
                println!("{set:28} | {}", entry_report(&r, 20.));
            }
            let line: Vec<String> = [15., 20., 22., 26., 30., 32., 33., 34., 36., 40., 45., 49.9]
                .iter()
                .filter(|&&s| s < secs)
                .map(|&s| format!("{s}s {:4.2}", r.trace[(s * 100.) as usize].rider))
                .collect();
            println!("    rider: {}", line.join(" "));
            let lufs = r.out.lufs();
            let reference = *reference.get_or_insert(lufs);
            let gain = if (reference - lufs).abs() > 0.5 {
                reference - lufs
            } else {
                0.
            };
            println!("    whole-render | {lufs:6.2} LUFS, match gain {gain:+5.2} dB");
            if let Some(dir) = &out {
                write_wav(
                    dir,
                    &format!("{case} - {set} - match {gain:+.1}dB.wav"),
                    &r.kept,
                    gain,
                );
            }
        }
    }
    println!("== silence then one track (real engine)");
    for gap in [5., 15., 25., 30., 40.] {
        let mut m = mixer(&refs, perf(), true, 0., None);
        let r = run(&mut m, 20. + gap + 20., 0., None, false, after_silence(gap));
        println!("gap {gap:2} s | {}", entry_report(&r, 20. + gap));
    }
    println!("== steady 4-stack 15-60 s");
    for (set, bus, emu) in [
        ("rider-before (EMU)", off, Some(CURRENT_RIDER)),
        ("rider-after", perf(), None),
    ] {
        let mut m = mixer(&refs, bus, true, 0., None);
        println!(
            "{set:20} | {}",
            run(&mut m, 60., 15., emu, false, |_, _| {}).row()
        );
    }
    println!("== block size: breakdown, 480 vs 1/37/997/4800/64 frames");
    let render = |odd: bool| {
        let mut m = mixer(&refs, perf(), true, 0., None);
        let mut all = vec![];
        for (from, to) in [(0., 20.), (20., 32.), (32., 50.)] {
            breakdown_sched(from, &mut m);
            let mut left = ((to - from) * f64::from(RATE)) as usize;
            let mut sizes = [1, 37, 997, 4800, 64].into_iter().cycle();
            while left > 0 {
                let n = if odd { sizes.next().unwrap() } else { BLOCK }.min(left);
                let mut buf = vec![Output::default(); n];
                m.render(&mut buf);
                all.extend(buf.iter().map(|f| f.master));
                left -= n;
            }
        }
        all
    };
    let (a, b) = (render(false), render(true));
    println!("block size | {} samples, identical: {}", a.len(), a == b);
}

/// Case 4 on real material: each stack track alone, whole file (its own
/// breakdowns included), rider on vs off.
#[test]
#[ignore = "needs SELECTA_CHAIN_STACK"]
fn rider_single_tracks() {
    let Some(ts) = tracks("SELECTA_CHAIN_STACK") else {
        return;
    };
    for t in &ts {
        let secs = (t.clip.frames() as f64 / RATE as f64 - 1.).floor();
        let render = |rider| {
            let mut m = mixer(&[t], MasterBus { rider, ..perf() }, false, 0., Some(0.));
            run(&mut m, secs, 0., None, true, |_, _| {})
        };
        let (on, off) = (render(true), render(false));
        println!(
            "{:28} | {secs:.0} s | rider max {:.3} dB | limiter max {:.2} | master bit-identical to rider off: {}",
            t.name,
            on.trace.iter().map(|t| t.rider).fold(0., f32::max),
            on.trace.iter().map(|t| t.lim).fold(0., f32::max),
            on.kept == off.kept
        );
    }
}

// ---------------------------------------------------------------- compressor attack THD

fn synthetic(n: usize, wave: impl Fn(usize) -> f32, bus: MasterBus) -> Mixer {
    let clip = Arc::new(Clip::new(
        Id([92; 32]),
        (0..n).map(|i| [wave(i); 2]).collect(),
    ));
    let mut m = Mixer::default();
    m.board
        .apply(Actor::Solo, Change::select(0, clip.id, Marks::default(), 1))
        .unwrap();
    let change = Change::new(0, Op::Ready, n as f64).on(&m.board.decks[0]);
    m.board.apply(Actor::System, change).unwrap();
    let change = Change::new(0, Op::Play, 0.).on(&m.board.decks[0]);
    m.board.apply(Actor::Solo, change).unwrap();
    m.board.master = 1.;
    m.board.output = bus;
    m.clips[0] = Some(clip);
    m
}

/// Energy within `band` Hz of each harmonic 2..=10 relative to the energy
/// within `band` Hz of the fundamental, in dB, over 1 s (1 Hz bins).
fn harmonics_db(x: &[f32], f0: usize, band: usize) -> f64 {
    let bin = |f: usize| {
        let w = std::f64::consts::TAU * f as f64 / f64::from(RATE);
        let (mut re, mut im) = (0f64, 0f64);
        for (i, &v) in x.iter().enumerate() {
            let p = w * i as f64;
            re += f64::from(v) * p.cos();
            im += f64::from(v) * p.sin();
        }
        re * re + im * im
    };
    let around = |f: usize| (f - band..=f + band).map(bin).sum::<f64>();
    let fund = around(f0);
    let harm: f64 = (2..=10).map(|k| around(k * f0)).sum();
    10. * (harm / fund).log10()
}

/// THD of sub sines (and a kick-shaped 50 Hz burst) through the shipped chain
/// with compressor attack 8 ms (shipped) vs 2 ms, compressor off as reference.
#[test]
#[ignore = "measurement"]
fn attack_thd() {
    let p = perf();
    let sets = [
        (
            "compressor off",
            MasterBus {
                compressor: false,
                ..p
            },
        ),
        ("attack 8 ms (shipped)", p),
        ("attack 2 ms", MasterBus { attack_ms: 2., ..p }),
    ];
    let n = 4 * RATE as usize;
    for (f0, amp_db, kick) in [
        (50, -4., false),
        (50, -1., false),
        (80, -4., false),
        (80, -1., false),
        (50, -1., true),
    ] {
        let a = lin(amp_db);
        let wave = move |i: usize| {
            let t = i as f32 / RATE as f32;
            let env = if kick { (-(t % 0.5) / 0.15).exp() } else { 1. };
            a * env * (std::f32::consts::TAU * f0 as f32 * t).sin()
        };
        let band = if kick { 5 } else { 0 };
        let input: Vec<f32> = (2 * RATE as usize..3 * RATE as usize).map(wave).collect();
        println!(
            "== {f0} Hz {} at {amp_db} dBFS (deck), input harmonics {:7.2} dB",
            if kick {
                "kick envelope (tau 150 ms, 120 BPM)"
            } else {
                "sine"
            },
            harmonics_db(&input, f0, band)
        );
        for (name, bus) in sets {
            let mut m = synthetic(n, wave, bus);
            let mut buf = vec![Output::default(); n - RATE as usize];
            let mut comp = 0f32;
            for c in buf.chunks_mut(BLOCK) {
                comp = comp.max(m.render(c).compression);
            }
            let x: Vec<f32> = buf[2 * RATE as usize..3 * RATE as usize]
                .iter()
                .map(|f| f.master[0])
                .collect();
            let h = harmonics_db(&x, f0, band);
            let peak = x.iter().fold(0f32, |m, v| m.max(v.abs()));
            println!(
                "{name:22} | harmonics 2-10 vs fundamental {h:7.2} dB = THD {:6.3} % | comp max {comp:4.2} dB | out peak {:6.2} dBFS",
                100. * 10f64.powf(h / 20.),
                20. * peak.log10()
            );
        }
    }
}

/// Upward lift on quiet material: is it really a no-op with default settings?
#[test]
#[ignore = "needs SELECTA_CHAIN_SINGLES"]
fn upward_quiet() {
    let Some(ts) = tracks("SELECTA_CHAIN_SINGLES") else {
        return;
    };
    println!("# performance().upward = {}", perf().upward);
    for t in &ts {
        let secs = 60f64.min((t.clip.frames() as f64 / RATE as f64 - 1.).floor());
        let render = |upward| {
            let mut m = mixer(&[t], MasterBus { upward, ..perf() }, false, 0., Some(0.));
            let mut boost = 0f32;
            let mut out = vec![];
            for _ in 0..(secs * 10.) as usize {
                let mut buf = vec![Output::default(); RATE as usize / 10];
                boost = boost.max(m.render(&mut buf).boost);
                out.extend(buf.iter().map(|f| f.master));
            }
            (out, boost)
        };
        let ((on, boost), (off, _)) = (render(true), render(false));
        let rms = |x: &[Stereo]| {
            10. * (x
                .iter()
                .map(|s| f64::from(s[0] * s[0] + s[1] * s[1]))
                .sum::<f64>()
                / (2 * x.len()) as f64)
                .log10()
        };
        println!(
            "{:28} | first {secs:.0} s | out rms off {:6.2} on {:6.2} | lift max {boost:4.2} dB | identical {}",
            t.name,
            rms(&off),
            rms(&on),
            on == off
        );
    }
}

/// Compare the same local audio at different trims with both processors on.
/// No device, original file edits or captures of the live output.
#[test]
#[ignore = "set SELECTA_LIFT_WAV to a stereo 48 kHz float take"]
fn slow_and_fast_lift_on_take() {
    let mut wav = hound::WavReader::open(std::env::var("SELECTA_LIFT_WAV").unwrap()).unwrap();
    assert_eq!((wav.spec().sample_rate, wav.spec().channels), (48000, 2));
    let samples: Vec<f32> = wav
        .samples::<f32>()
        .take(2 * 48000 * 45)
        .map(Result::unwrap)
        .collect();
    for atten in [0., -6., -12.] {
        let amp = 10f32.powf(atten / 20.);
        let clip = Arc::new(Clip::new(
            Id([91; 32]),
            samples
                .as_chunks::<2>()
                .0
                .iter()
                .map(|x| [x[0] * amp, x[1] * amp])
                .collect(),
        ));
        let mut m = Mixer::default();
        m.board
            .apply(Actor::Solo, Change::select(0, clip.id, Marks::default(), 1))
            .unwrap();
        for (op, v) in [(Op::Ready, clip.frames() as f64), (Op::Play, 0.)] {
            let change = Change::new(0, op, v).on(&m.board.decks[0]);
            m.board
                .apply(
                    if op == Op::Ready {
                        Actor::System
                    } else {
                        Actor::Solo
                    },
                    change,
                )
                .unwrap();
        }
        m.clips[0] = Some(clip);
        m.board.output = MasterBus::performance();
        m.board.output.upward = true;
        m.board.output.lift_threshold = -14.;
        let mut buf = vec![Output::default(); 480];
        let (mut slow, mut fast, mut shared, mut together) = (0f32, 0f32, 0f32, 0);
        for _ in 0..samples.len() / 960 {
            let l = m.render(&mut buf);
            slow = slow.max(-l.rider);
            fast = fast.max(l.boost);
            shared = shared.max(l.boost + (-l.rider).max(0.));
            together += usize::from(l.boost > 0.05 && l.rider < -0.05);
        }
        println!(
            "trim {atten} dB, slow {slow:.2}, fast {fast:.2}, combined {shared:.2}, both {:.2} seconds",
            together as f32 / 100.
        );
        assert!(shared < 6.01);
    }
}
