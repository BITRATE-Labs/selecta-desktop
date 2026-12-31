//! cargo run --release -p selecta-engine --example master-lab -- <tracks.json> [name='{"lift_threshold":-20}' ...]
//! cargo run --release -p selecta-engine --example master-lab -- --render <folder> [name='{...}' ...]
//!
//! Compare settings of the master chain on whole tracks, each alone at full
//! fader, and on synced two-track blends, all matched in loudness. The list
//! holds library entries (`Entry`). Only numbers come out. Each name overrides
//! fields of `MasterBus::performance()`, which always runs first as "default".
//! `"match":false` turns loudness matching off. --render writes WAVs of
//! generated music instead.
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
            bus: serde_json::from_value(bus)?,
        })
    }
}

struct Song {
    marks: Marks,
    clip: Arc<Clip>,
}
impl Song {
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

/// The loud part of a track, and what is at least 8 dB below it.
fn parts(song: &Song) -> [Vec<usize>; 2] {
    let level = f64::from(song.clip.find_loudness(None).unwrap_or(-70.));
    let w = loudness::windows(&song.clip.data, 30);
    let pick = |f: &dyn Fn(f64) -> bool| (0..w.len()).filter(|&i| f(w[i] - level)).collect();
    [pick(&|x| x > -2.), pick(&|x| (-30. ..-8.).contains(&x))]
}

type Rows = Mutex<Vec<(usize, usize, [f64; 16])>>;

fn alone(song: &Song, cases: &[Case], rows: &Rows) {
    let [loud, quiet] = parts(song);
    for (c, case) in cases.iter().enumerate() {
        let run = render(case, &[(song, 0.)], song.clip.frames(), |_, _| {});
        for (part, windows) in [&loud, &quiet].into_iter().enumerate() {
            if let Some(row) = read(&run, case, windows) {
                rows.lock().unwrap().push((part, c, row));
            }
        }
    }
}

/// Both at full fader from their loudest 30 s on. The bass is swapped halfway.
fn blend(a: &Song, b: &Song, cases: &[Case], rows: &Rows) {
    const LENGTH: usize = 40 * RATE as usize;
    let start = |s: &Song| {
        let w = loudness::windows(&s.clip.data, 300);
        let best = (0..w.len()).max_by(|&i, &j| w[i].total_cmp(&w[j]));
        s.marks.snap((best.unwrap_or(0) * 4800) as f64).max(0.)
    };
    let (a, b) = ((a, start(a)), (b, start(b)));
    for (c, case) in cases.iter().enumerate() {
        let run = render(case, &[a, b], LENGTH, |board, n| {
            let first = n < LENGTH / 2;
            board.decks[0].low = if first { 1. } else { 0. };
            board.decks[1].low = if first { 0. } else { 1. };
        });
        let windows: Vec<_> = (0..LENGTH / 4800 - 30).collect();
        if let Some(row) = read(&run, case, &windows) {
            rows.lock().unwrap().push((2, c, row));
        }
    }
}

fn measure(list: &str, cases: &[Case]) -> Result<()> {
    let mut list: Vec<Entry> = serde_json::from_slice(&std::fs::read(list)?)?;
    // Neighbours play together, so let them have about the same tempo.
    list.sort_by(|a, b| a.marks.bpm.total_cmp(&b.marks.bpm));
    let (next, rows) = (AtomicUsize::new(0), Rows::default());
    let open = |e: &Entry| {
        decode(e).ok().map(|clip| Song {
            marks: e.marks,
            clip,
        })
    };
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| {
                loop {
                    let n = 2 * next.fetch_add(1, Ordering::Relaxed);
                    let Some(pair) = list
                        .get(n..(n + 2).min(list.len()))
                        .filter(|p| !p.is_empty())
                    else {
                        return;
                    };
                    let songs: Vec<_> = pair.iter().filter_map(open).collect();
                    for song in &songs {
                        alone(song, cases, &rows);
                    }
                    if let [a, b] = &songs[..] {
                        blend(a, b, cases, &rows);
                    }
                }
            });
        }
    });
    let rows = rows.into_inner().unwrap();
    for (part, title) in ["Loud part, alone", "Breakdown, alone", "Two-track blend"]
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
            let mine: Vec<_> = rows.iter().filter(|r| (r.0, r.1) == (part, c)).collect();
            let column = |k: usize| mean(mine.iter().map(|r| r.2[k]));
            let centre = column(0);
            let sd = mean(mine.iter().map(|r| (r.2[0] - centre).powi(2))).sqrt();
            println!(
                "{:14}{:>4}{sd:>7.2}{}",
                case.name,
                mine.len(),
                (0..HEADS.len())
                    .map(|k| format!("{:>9.2}", column(k)))
                    .collect::<String>()
            );
        }
    }
    Ok(())
}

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
fn listen(dir: &Path, cases: &[Case]) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    let songs = [study(0)?, study(1)?];
    for case in cases {
        for (what, n, from) in [("breakdown", 1, 12.), ("blend", 2, 32.)] {
            let at = bars(from) as f64;
            let decks: Vec<_> = songs[..n].iter().map(|s| (s, at)).collect();
            let run = render(case, &decks, 40 * RATE as usize, |_, _| {});
            let spec = hound::WavSpec {
                channels: 2,
                sample_rate: RATE,
                bits_per_sample: 24,
                sample_format: hound::SampleFormat::Int,
            };
            let path = dir.join(format!("{what} - {}.wav", case.name));
            let mut wav = hound::WavWriter::create(&path, spec)?;
            for x in run.master.iter().flatten() {
                wav.write_sample((x.clamp(-1., 1.) * 8_388_607.) as i32)?;
            }
            wav.finalize()?;
            println!("{}", path.display());
        }
    }
    Ok(())
}

fn main() -> Result<()> {
    let mut args: Vec<_> = std::env::args().skip(1).collect();
    let render = args.first().is_some_and(|a| a == "--render");
    if render {
        args.remove(0);
    }
    let target = args
        .first()
        .context("Name a list of tracks, or --render and a folder")?;
    let mut cases = vec![Case::read("default={}")?];
    for arg in &args[1..] {
        cases.push(Case::read(arg)?);
    }
    if render {
        listen(Path::new(target), &cases)
    } else {
        measure(target, &cases)
    }
}
