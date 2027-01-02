//! cargo run --release -p selecta-engine --example master-lab -- <tracks.json> [name='{"lift_threshold":-20}' ...]
//! cargo run --release -p selecta-engine --example master-lab -- --render <folder> <tracks.json> [name='{...}' ...]
//!
//! Compare settings of the master chain on whole tracks, each alone at full
//! fader, and on synced two-track blends, all matched in loudness. The list
//! holds library entries (`Entry`), or is the word generated for made-up music.
//! Only numbers come out. Each name overrides fields of
//! `MasterBus::performance()`, which always runs first as "default".
//! `"match":false` turns loudness matching off and `"master":0.8` sets the
//! master level. --render writes WAVs instead, each passage equally loud in
//! every case: a track alone, joined halfway by the next one in the list.
use anyhow::{Context, Result};
use selecta_engine::*;
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

struct Case {
    name: String,
    bus: MasterBus,
    matched: bool,
    level: f32,
}
impl Case {
    fn read(arg: &str) -> Result<Self> {
        let (name, change) = arg.split_once('=').context("Use name={...}")?;
        let mut bus = json!(MasterBus::performance());
        let change: Value = serde_json::from_str(change)?;
        for (key, value) in change.as_object().context("Use name={...}")? {
            bus[key] = value.clone();
        }
        Ok(Self {
            name: name.into(),
            matched: change["match"] != false,
            level: change["master"].as_f64().unwrap_or(1.) as f32,
            bus: serde_json::from_value(bus)?,
        })
    }
}

struct Song {
    marks: Marks,
    clip: Arc<Clip>,
}
impl Song {
    fn open(entry: &Entry) -> Option<Self> {
        let clip = decode(entry).ok()?;
        Some(Self {
            marks: entry.marks,
            clip,
        })
    }
    /// Where its loudest 30 s start.
    fn best(&self) -> f64 {
        let w = loudness::windows(&self.clip.data, 300);
        let best = (0..w.len()).max_by(|&i, &j| w[i].total_cmp(&w[j]));
        self.marks.snap((best.unwrap_or(0) * 4800) as f64).max(0.)
    }
    fn deck(&self, matched: bool) -> Deck {
        Deck {
            id: self.clip.id,
            length: self.clip.frames(),
            marks: self.marks,
            has_grid: Some(true),
            rev: 1,
            starts: 1,
            playing: true,
            fader: 1.,
            match_gain: self
                .clip
                .find_loudness(None)
                .filter(|_| matched)
                .map(loudness::gain),
            ..Deck::default()
        }
    }
}

/// What the chain did in 10 ms, in dB.
#[derive(Clone, Copy)]
struct Tick {
    limiter: f32,
    compressor: f32,
    /// Bass, body and treble.
    lift: [f32; 3],
    rider: f32,
}
impl Tick {
    fn gain(&self) -> f32 {
        self.lift.iter().sum::<f32>() / 3. - self.limiter - self.compressor - self.rider
    }
}

struct Run {
    master: Vec<Stereo>,
    ticks: Vec<Tick>,
}
/// `each` moves the controls before every block.
fn render(
    case: &Case,
    songs: &[(&Song, f64)],
    frames: usize,
    each: impl Fn(&mut Board, usize),
) -> Run {
    let mut m = Mixer::default();
    m.board.output = case.bus;
    m.board.master = case.level;
    m.board.tempo_master = Some(0);
    for (i, (song, at)) in songs.iter().enumerate() {
        m.board.decks[i] = Deck {
            pos: *at,
            sync: i > 0,
            leader: 0,
            ..song.deck(case.matched)
        };
        m.clips[i] = Some(song.clip.clone());
    }
    let mut out = [Output::default(); BLOCK];
    let mut run = Run {
        master: Vec::with_capacity(frames),
        ticks: vec![],
    };
    for n in 0..frames / BLOCK {
        each(&mut m.board, n * BLOCK);
        let l = m.render(&mut out);
        run.master.extend(out.iter().map(|o| o.master));
        let bands = l.bands.unwrap_or([[l.boost, l.compression, 0.]; 3]);
        run.ticks.push(Tick {
            limiter: l.limiting,
            compressor: bands.iter().map(|b| b[1]).sum::<f32>() / 3.,
            lift: bands.map(|b| b[0]),
            rider: l.rider,
        });
    }
    run
}

fn mean(x: impl IntoIterator<Item = f64>) -> f64 {
    let (mut sum, mut n) = (0., 0.);
    for v in x {
        sum += v;
        n += 1.;
    }
    if n == 0. { f64::NAN } else { sum / n }
}
fn at(x: &mut [f64], p: f64) -> f64 {
    x.sort_by(f64::total_cmp);
    x.get(((x.len() as f64 - 1.) * p).round() as usize)
        .copied()
        .unwrap_or(f64::NAN)
}

const HEADS: [&str; 16] = [
    "LUFS", "crest", "liftLow", "liftMid", "liftHigh", "comp", "comp95", "auto", "lim", "lim95",
    "lim>1%", "lim>3%", "move/s", "knee%", "over%", "peak",
];
/// One value for each of `HEADS` from the 3 s windows that start at these steps of 100 ms.
fn read(run: &Run, case: &Case, windows: &[usize]) -> Option<[f64; 16]> {
    if windows.is_empty() {
        return None;
    }
    let heard = loudness::windows(&run.master, 30);
    // Each window stands for the 100 ms in its middle.
    let ticks: Vec<_> = windows
        .iter()
        .filter_map(|w| run.ticks.get(w * 10 + 145..w * 10 + 155))
        .flatten()
        .collect();
    let sound: Vec<_> = windows
        .iter()
        .filter_map(|w| run.master.get(w * 4800 + 69_600..w * 4800 + 74_400))
        .collect();
    let of = |f: fn(&Tick) -> f32| -> Vec<f64> { ticks.iter().map(|t| f64::from(f(t))).collect() };
    let share = |x: &[f64], over: f64| 100. * mean(x.iter().map(|&v| f64::from(v > over)));
    let (mut lim, mut comp) = (of(|t| t.limiter), of(|t| t.compressor));
    let (lim95, comp95) = (at(&mut lim, 0.95), at(&mut comp, 0.95));
    let ceiling = 10f32.powf(case.bus.ceiling / 20.);
    let knee = 10f32.powf((case.bus.ceiling - 1.5) / 20.);
    let level = |over: f32| {
        100. * mean(
            sound
                .iter()
                .flat_map(|s| s.iter().flatten())
                .map(|x| f64::from(x.abs() > over)),
        )
    };
    let crest = mean(
        sound
            .iter()
            .map(|s| {
                let peak = s.iter().flatten().fold(0f32, |a, x| a.max(x.abs()));
                let power = mean(s.iter().flatten().map(|x| f64::from(x * x)));
                20. * f64::from(peak).log10() - 10. * power.log10()
            })
            .filter(|x| x.is_finite()),
    );
    // How far the whole gain travels in a second, in steps of 50 ms.
    let travel = mean(
        windows
            .iter()
            .filter_map(|w| run.ticks.get(w * 10 + 100..w * 10 + 200))
            .map(|second| {
                let gain: Vec<_> = second
                    .chunks(5)
                    .map(|c| mean(c.iter().map(|t| f64::from(t.gain()))))
                    .collect();
                gain.windows(2).map(|g| (g[1] - g[0]).abs()).sum()
            }),
    );
    let peak = sound
        .iter()
        .flat_map(|s| s.iter().flatten())
        .fold(0f32, |a, x| a.max(x.abs()));
    Some([
        mean(windows.iter().filter_map(|&w| heard.get(w).copied())),
        crest,
        mean(of(|t| t.lift[0])),
        mean(of(|t| t.lift[1])),
        mean(of(|t| t.lift[2])),
        mean(comp.iter().copied()),
        comp95,
        mean(of(|t| t.rider)),
        mean(lim.iter().copied()),
        lim95,
        share(&lim, 1.),
        share(&lim, 3.),
        travel,
        level(knee),
        level(ceiling + 1e-6),
        20. * f64::from(peak).log10(),
    ])
}

/// Three one-pole stages, 18 dB per octave.
#[derive(Default)]
struct Slope([f32; 3]);
impl Slope {
    /// What is below this frequency, or above it.
    fn run(&mut self, mut x: f32, hz: f64, above: bool) -> f32 {
        let step = 1. - (-std::f64::consts::TAU * hz / f64::from(RATE)).exp() as f32;
        for s in &mut self.0 {
            *s += step * (x - *s);
            x = if above { x - *s } else { *s };
        }
        x
    }
}
/// Bass, body and treble, measured apart from the chain's own bands.
fn split(x: &[Stereo]) -> [Vec<f32>; 3] {
    let mut f: [Slope; 4] = Default::default();
    let mut out: [Vec<f32>; 3] = Default::default();
    for s in x {
        let v = s[0] + s[1];
        let below = f[2].run(v, 2500., false);
        out[0].push(f[0].run(v, 200., false));
        out[1].push(f[1].run(below, 200., true));
        out[2].push(f[3].run(v, 2500., true));
    }
    out
}
fn energy(x: &[f32]) -> f64 {
    x.iter().map(|x| f64::from(x * x)).sum()
}
/// Gain in dB of `now` over `was`. Distortion does not count as level.
fn gain(was: &[f32], now: &[f32]) -> f64 {
    let dot: f64 = was.iter().zip(now).map(|(a, z)| f64::from(a * z)).sum();
    20. * (dot / energy(was).max(1e-12)).max(1e-6).log10()
}
/// How far the gain moves inside one beat, in steps of 10 ms.
fn movement(was: &[f32], now: &[f32]) -> Option<f64> {
    let loudest = was.chunks(480).map(energy).fold(0., f64::max);
    let mut gains: Vec<_> = was
        .as_chunks::<480>()
        .0
        .iter()
        .zip(now.as_chunks::<480>().0)
        .filter(|(a, _)| energy(*a) > (loudest * 1e-3).max(1e-5))
        .map(|(a, z)| gain(a, z))
        .collect();
    (gains.len() > 3).then(|| at(&mut gains, 1.) - at(&mut gains, 0.))
}
/// Change of the first 20 ms of a kick against its next 100 ms.
fn kick(was: &[f32], now: &[f32]) -> Option<f64> {
    let steps: Vec<_> = was.as_chunks::<240>().0.iter().map(|x| energy(x)).collect();
    let sum = |from: usize| steps[from..from + 4].iter().sum::<f64>();
    let hit = (4..steps.len().saturating_sub(24))
        .max_by(|&i, &j| (sum(i) - sum(i - 4)).total_cmp(&(sum(j) - sum(j - 4))))?;
    let (attack, body) = (
        hit * 240..hit * 240 + 960,
        hit * 240 + 960..hit * 240 + 5760,
    );
    (sum(hit) > (4. * sum(hit - 4)).max(1e-3))
        .then(|| gain(&was[attack.clone()], &now[attack]) - gain(&was[body.clone()], &now[body]))
}
fn crest(x: &[f32]) -> f64 {
    let peak = x.iter().fold(0f32, |a, x| a.max(x.abs()));
    20. * f64::from(peak.max(1e-6)).log10() - 10. * (energy(x) / x.len() as f64).max(1e-12).log10()
}

const FEEL: [&str; 13] = [
    "low50", "low95", "mid50", "mid95", "high50", "high95", "kick50", "kick95", "crest", "tilt",
    "tilt95", "drift50", "drift95",
];
/// What the chain does to the groove, in dB against the same mix at a plain
/// gain. low, mid, high: `movement` of each. kick: of the bass. crest: change in
/// a beat. tilt: bass against mids, mean, and how far single beats stray from
/// it. drift: range of the gain over eight bars.
fn feel(
    run: &Run,
    bare: &Run,
    (first, beat): (f64, f64),
    windows: &[usize],
) -> Option<[f64; FEEL.len()]> {
    let (now, was) = (split(&run.master), split(&bare.master));
    let mut moves: [Vec<f64>; 3] = Default::default();
    let (mut kicks, mut peaks, mut tilt, mut whole) = (vec![], vec![], vec![], vec![]);
    // Start 20 ms early so that a kick never sits on the edge.
    let beats = (1..)
        .map(|n| first + beat * f64::from(n) - 960.)
        .map(|from| from as usize..(from + beat) as usize)
        .take_while(|s| s.end <= run.master.len());
    for s in beats.filter(|s| windows.contains(&(s.start / 4800).saturating_sub(14))) {
        let part = |b: usize| (&was[b][s.clone()], &now[b][s.clone()]);
        let level = [0, 1, 2].map(|b| {
            let (a, z) = part(b);
            moves[b].extend(movement(a, z));
            gain(a, z)
        });
        let (a, z) = part(0);
        kicks.extend(kick(a, z));
        let (a, z) = (
            bare.master[s.clone()].as_flattened(),
            run.master[s.clone()].as_flattened(),
        );
        peaks.push(crest(z) - crest(a));
        tilt.push(level[0] - level[1]);
        whole.push(gain(a, z));
    }
    if whole.len() < 32 {
        return None;
    }
    let lean = mean(tilt.iter().copied());
    let mut stray: Vec<_> = tilt.iter().map(|t| (t - lean).abs()).collect();
    let mut drift: Vec<_> = whole
        .windows(32)
        .map(|w| at(&mut w.to_vec(), 1.) - at(&mut w.to_vec(), 0.))
        .collect();
    let [low, mid, high] = moves.each_mut().map(|m| (at(m, 0.5), at(m, 0.95)));
    let middle = at(&mut kicks, 0.5);
    kicks.iter_mut().for_each(|k| *k = k.abs());
    Some([
        low.0,
        low.1,
        mid.0,
        mid.1,
        high.0,
        high.1,
        middle,
        at(&mut kicks, 0.95),
        mean(peaks),
        lean,
        at(&mut stray, 0.95),
        at(&mut drift, 0.5),
        at(&mut drift, 0.95),
    ])
}

/// The bare sum: no master chain at all.
fn plain() -> Case {
    Case {
        name: "plain".into(),
        bus: MasterBus {
            limiter: false,
            ..MasterBus::default()
        },
        matched: true,
        level: 1.,
    }
}

/// The loud part of a track, and what is at least 8 dB below it.
fn parts(song: &Song) -> [Vec<usize>; 2] {
    let level = f64::from(song.clip.find_loudness(None).unwrap_or(-70.));
    let w = loudness::windows(&song.clip.data, 30);
    let pick = |f: &dyn Fn(f64) -> bool| (0..w.len()).filter(|&i| f(w[i] - level)).collect();
    [pick(&|x| x > -2.), pick(&|x| (-30. ..-8.).contains(&x))]
}

struct Row {
    part: usize,
    case: usize,
    level: [f64; HEADS.len()],
    feel: Option<[f64; FEEL.len()]>,
}
type Rows = Mutex<Vec<Row>>;

fn alone(song: &Song, cases: &[Case], rows: &Rows) {
    let [loud, quiet] = parts(song);
    let bare = render(&plain(), &[(song, 0.)], song.clip.frames(), |_, _| {});
    let beat = beat(song.marks.bpm);
    let first = song.marks.grid.rem_euclid(beat);
    for (c, case) in cases.iter().enumerate() {
        let run = render(case, &[(song, 0.)], song.clip.frames(), |_, _| {});
        for (part, windows) in [&loud, &quiet].into_iter().enumerate() {
            if let Some(level) = read(&run, case, windows) {
                let feel = feel(&run, &bare, (first, beat), windows);
                rows.lock().unwrap().push(Row {
                    part,
                    case: c,
                    level,
                    feel,
                });
            }
        }
    }
}

/// How long two tracks play together.
const LENGTH: usize = 40 * RATE as usize;

/// Both at full fader from their loudest 30 s on, once with the bass swapped
/// halfway and once with both basses in.
fn blend(a: &Song, b: &Song, cases: &[Case], rows: &Rows) {
    let beat = beat(a.marks.bpm);
    let (a, b) = ((a, a.best()), (b, b.best()));
    let windows: Vec<_> = (0..LENGTH / 4800 - 30).collect();
    for (part, swap) in [(2, true), (3, false)] {
        let play = |case: &Case| {
            render(case, &[a, b], LENGTH, |board, n| {
                let first = n < LENGTH / 2;
                board.decks[0].low = if first || !swap { 1. } else { 0. };
                board.decks[1].low = if first && swap { 0. } else { 1. };
            })
        };
        let bare = play(&plain());
        for (c, case) in cases.iter().enumerate() {
            let run = play(case);
            if let Some(level) = read(&run, case, &windows) {
                rows.lock().unwrap().push(Row {
                    part,
                    case: c,
                    level,
                    feel: feel(&run, &bare, (0., beat), &windows),
                });
            }
        }
    }
}

fn compare(songs: &[Song], cases: &[Case], rows: &Rows) {
    for song in songs {
        alone(song, cases, rows);
    }
    if let [a, b] = songs {
        blend(a, b, cases, rows);
    }
}
fn measure(list: &str, cases: &[Case]) -> Result<()> {
    let (next, rows) = (AtomicUsize::new(0), Rows::default());
    if list == GENERATED {
        compare(&[study(0)?, study(1)?], cases, &rows);
        report(&rows.into_inner().unwrap(), cases);
        return Ok(());
    }
    let mut list: Vec<Entry> = serde_json::from_slice(&std::fs::read(list)?)?;
    // Neighbours play together, so let them have about the same tempo.
    list.sort_by(|a, b| a.marks.bpm.total_cmp(&b.marks.bpm));
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| {
                while let Some(pair) = list.chunks(2).nth(next.fetch_add(1, Ordering::Relaxed)) {
                    let songs: Vec<_> = pair.iter().filter_map(Song::open).collect();
                    compare(&songs, cases, &rows);
                }
            });
        }
    });
    report(&rows.into_inner().unwrap(), cases);
    Ok(())
}

fn report(rows: &[Row], cases: &[Case]) {
    for (part, title) in [
        "Loud part, alone",
        "Breakdown, alone",
        "Two-track blend",
        "Two tracks, both basses",
    ]
    .into_iter()
    .enumerate()
    {
        println!("\n{title} (mean over tracks, and the spread of LUFS)");
        println!(
            "{:14}{:>4}{:>7}{}",
            "",
            "n",
            "sd",
            HEADS.map(|h| format!("{h:>9}")).concat()
        );
        for (c, case) in cases.iter().enumerate() {
            let mine: Vec<_> = rows
                .iter()
                .filter(|r| (r.part, r.case) == (part, c))
                .collect();
            let column = |k: usize| mean(mine.iter().map(|r| r.level[k]));
            let centre = column(0);
            let sd = mean(mine.iter().map(|r| (r.level[0] - centre).powi(2))).sqrt();
            println!(
                "{:14}{:>4}{sd:>7.2}{}",
                case.name,
                mine.len(),
                (0..HEADS.len())
                    .map(|k| format!("{:>9.2}", column(k)))
                    .collect::<String>()
            );
        }
        println!(
            "\n{:14}{:>8}{}",
            "against plain",
            "",
            FEEL.map(|h| format!("{h:>9}")).concat()
        );
        for (c, case) in cases.iter().enumerate() {
            let mine: Vec<_> = rows
                .iter()
                .filter(|r| (r.part, r.case) == (part, c))
                .filter_map(|r| r.feel)
                .collect();
            let column = |k: usize| mine.iter().map(move |r| r[k]).filter(|x| x.is_finite());
            let show = |what: &str, f: &dyn Fn(usize) -> f64| {
                let cells: String = (0..FEEL.len()).map(|k| format!("{:>9.2}", f(k))).collect();
                println!("{:14}{what:>8}{cells}", case.name);
            };
            show("mean", &|k| mean(column(k)));
            show("top 10%", &|k| at(&mut column(k).collect::<Vec<_>>(), 0.9));
        }
    }
}

const GENERATED: &str = "generated";
/// Generated music, driven into a clipper as a loud release is. The 16 bars
/// before its drop are a breakdown.
fn study(index: usize) -> Result<Song> {
    let mut data = vec![];
    demo::synth(index, (demo::LENGTH * HZ) as usize, |s| {
        let quiet = (bars(16.)..bars(32.)).contains(&(data.len() as u64));
        let level = if quiet { 0.2 } else { 1. };
        data.push(s.map(|x| level * (f32::from(x) / 32768. * 10.).tanh()));
        Ok(())
    })?;
    Ok(Song {
        marks: demo::marks(index),
        clip: Arc::new(Clip::new(Id([index as u8 + 1; 32]), data)),
    })
}
fn listen(dir: &Path, list: &str, cases: &[Case]) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    let songs = if list == GENERATED {
        vec![study(0)?, study(1)?, study(0)?]
    } else {
        let list: Vec<Entry> = serde_json::from_slice(&std::fs::read(list)?)?;
        list.iter().filter_map(Song::open).collect()
    };
    for (n, pair) in songs.windows(2).enumerate() {
        let decks = [(&pair[0], pair[0].best()), (&pair[1], pair[1].best())];
        let runs: Vec<_> = cases
            .iter()
            .map(|case| {
                render(case, &decks, LENGTH, |board, at| {
                    board.decks[1].fader = if at < LENGTH / 2 { 0. } else { 1. };
                })
                .master
            })
            .collect();
        let loud: Vec<_> = runs
            .iter()
            .map(|x| loudness::windows(x, LENGTH / 4800)[0])
            .collect();
        let least = loud.iter().copied().fold(f64::MAX, f64::min);
        for ((case, run), loud) in cases.iter().zip(&runs).zip(loud) {
            let path = dir.join(format!("passage-{}-{}.wav", n + 1, case.name));
            save(&path, run, 10f64.powf((least - loud) / 20.) as f32)?;
            println!("{} {loud:.2} LUFS", path.display());
        }
    }
    Ok(())
}
fn save(path: &Path, sound: &[Stereo], level: f32) -> Result<()> {
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: RATE,
        bits_per_sample: 24,
        sample_format: hound::SampleFormat::Int,
    };
    let mut wav = hound::WavWriter::create(path, spec)?;
    for x in sound.iter().flatten() {
        wav.write_sample(((x * level).clamp(-1., 1.) * 8_388_607.) as i32)?;
    }
    Ok(wav.finalize()?)
}

fn main() -> Result<()> {
    let mut args: Vec<_> = std::env::args().skip(1).collect();
    let folder = (args.first().is_some_and(|a| a == "--render") && args.len() > 1)
        .then(|| args.drain(..2).nth(1).unwrap());
    let list = args
        .first()
        .context("Name a list of tracks, or the word generated")?;
    let mut cases = vec![Case::read("default={}")?];
    for arg in &args[1..] {
        cases.push(Case::read(arg)?);
    }
    match folder {
        Some(folder) => listen(Path::new(&folder), list, &cases),
        None => measure(list, &cases),
    }
}
