//! How the master chain copes with 1 to 4 loud tracks stacked, with the
//! automatic gain rider off and on. Measurement only.
//! SELECTA_STACK="a.flac;b.flac;c.wav;d.flac" cargo test --release -p selecta-engine --test stack_probe -- --ignored --nocapture
//! Optional SELECTA_STACK_OUT=<dir> keeps master renders.
use selecta_engine::*;
use std::sync::Arc;

struct Loaded {
    entry: Entry,
    clip: Arc<Clip>,
}

fn load() -> Option<Vec<Loaded>> {
    let list = std::env::var("SELECTA_STACK").ok()?;
    Some(
        list.split(';')
            .map(|p| {
                let entry = scan(std::path::Path::new(p)).unwrap();
                let clip = decode(&entry).unwrap();
                println!(
                    "{:6.2} BPM grid={} {}",
                    entry.marks.bpm, entry.has_grid, entry.title
                );
                Loaded { entry, clip }
            })
            .collect(),
    )
}

/// Every deck synced to deck 1 with Key Lock, started on a beat a third in.
fn mixer(tracks: &[Loaded], rider: bool) -> Mixer {
    let mut m = Mixer::default();
    m.board.output = MasterBus {
        rider,
        ..MasterBus::performance()
    };
    m.board.tempo_master = Some(0);
    for (i, t) in tracks.iter().enumerate() {
        let step = beat(t.entry.marks.bpm);
        let beats = ((t.clip.frames() as f64 / 3. - t.entry.marks.grid) / step / 16.).round() * 16.;
        m.clips[i] = Some(t.clip.clone());
        m.board.decks[i] = Deck {
            id: t.entry.id,
            length: t.clip.frames(),
            playing: true,
            pos: t.entry.marks.grid + beats * step,
            marks: t.entry.marks,
            rev: 1,
            starts: 1,
            lock: true,
            sync: i != 0,
            leader: 0,
            ..Default::default()
        };
    }
    m
}

#[derive(Default)]
struct Stats {
    blocks: usize,
    limit: f64,
    limit_max: f32,
    comp: f64,
    comp_max: f32,
    rider: f64,
    rider_min: f32,
    rider_max: f32,
    clipped: usize,
    power: f64,
    samples: usize,
}
impl Stats {
    fn add(&mut self, levels: &Levels, frames: &[Output], knee: f32) {
        if self.blocks == 0 {
            self.rider_min = f32::MAX;
        }
        self.blocks += 1;
        self.limit += f64::from(levels.limiting);
        self.limit_max = self.limit_max.max(levels.limiting);
        self.comp += f64::from(levels.compression);
        self.comp_max = self.comp_max.max(levels.compression);
        self.rider += f64::from(levels.rider);
        self.rider_min = self.rider_min.min(levels.rider);
        self.rider_max = self.rider_max.max(levels.rider);
        for x in frames.iter().flat_map(|f| f.master) {
            self.clipped += usize::from(x.abs() > knee);
            self.power += f64::from(x * x);
            self.samples += 1;
        }
    }
    fn limit_mean(&self) -> f64 {
        self.limit / self.blocks as f64
    }
    fn rms(&self) -> f64 {
        10. * (self.power / self.samples as f64).log10()
    }
    fn row(&self) -> String {
        format!(
            "limiter {:5.2}/{:5.2} dB | compressor {:5.2}/{:5.2} dB | soft clip {:6.3}% | rider {:5.2} dB ({:5.2}-{:5.2}) | rms {:6.2} dBFS",
            self.limit_mean(),
            self.limit_max,
            self.comp / self.blocks as f64,
            self.comp_max,
            100. * self.clipped as f64 / self.samples as f64,
            self.rider / self.blocks as f64,
            self.rider_min,
            self.rider_max,
            self.rms()
        )
    }
}

fn writer(name: &str) -> Option<hound::WavWriter<std::io::BufWriter<std::fs::File>>> {
    let dir = std::path::PathBuf::from(std::env::var_os("SELECTA_STACK_OUT")?);
    std::fs::create_dir_all(&dir).unwrap();
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: RATE,
        bits_per_sample: 24,
        sample_format: hound::SampleFormat::Int,
    };
    Some(hound::WavWriter::create(dir.join(name), spec).unwrap())
}

fn write(wav: &mut Option<hound::WavWriter<std::io::BufWriter<std::fs::File>>>, frames: &[Output]) {
    if let Some(w) = wav {
        for x in frames.iter().flat_map(|f| f.master) {
            w.write_sample((x * 8388607.).round() as i32).unwrap();
        }
    }
}

const KNEE: f32 = 0.70794576; // -3 dBFS: the soft clip knee at the default ceiling

/// 30 s of 1 to 4 tracks at headroom 5 with soft clip, measured from 10 s.
#[test]
#[ignore = "needs real tracks in SELECTA_STACK"]
fn stacked_tracks_rider_off_and_on() {
    let Some(tracks) = load() else { return };
    for rider in [false, true] {
        for n in 1..=tracks.len().min(DECKS) {
            let mut m = mixer(&tracks[..n], rider);
            let mut frames = vec![Output::default(); BLOCK];
            let mut s = Stats::default();
            let name = format!("{n} tracks rider {}.wav", if rider { "on" } else { "off" });
            let mut wav = (n == 4).then(|| writer(&name)).flatten();
            for block in 0..30 * RATE as usize / BLOCK {
                let levels = m.render(&mut frames);
                if block >= 10 * RATE as usize / BLOCK {
                    s.add(&levels, &frames, KNEE);
                }
                write(&mut wav, &frames);
            }
            println!(
                "rider {:3}, {n} tracks | {}",
                if rider { "on" } else { "off" },
                s.row()
            );
        }
    }
}

/// One track, then four from 10 s to 25 s, then one again until 60 s.
fn one_four_one(tracks: &[Loaded], rider: bool, wav: Option<&str>) {
    let mut m = mixer(&tracks[..tracks.len().min(DECKS)], rider);
    let mut frames = vec![Output::default(); BLOCK];
    let mut wav = wav.and_then(writer);
    let mut seconds = vec![];
    for second in 0..60 {
        let stacked = (10..25).contains(&second);
        for d in &mut m.board.decks[1..] {
            d.fader = if stacked { 1. } else { 0. };
        }
        let mut s = Stats::default();
        for _ in 0..RATE as usize / BLOCK {
            let levels = m.render(&mut frames);
            s.add(&levels, &frames, KNEE);
            write(&mut wav, &frames);
        }
        seconds.push(s);
    }
    let settle = (10..25)
        .find(|&t| seconds[t].limit_mean() < 0.5)
        .map_or(-1, |t| t as i64 - 10 + 1);
    let mut steady = Stats::default();
    for s in &seconds[15..25] {
        steady.blocks += s.blocks;
        steady.limit += s.limit;
        steady.limit_max = steady.limit_max.max(s.limit_max);
        steady.rider += s.rider;
        steady.rider_min = if steady.rider_min == 0. {
            s.rider_min
        } else {
            steady.rider_min.min(s.rider_min)
        };
        steady.rider_max = steady.rider_max.max(s.rider_max);
    }
    let ripple = seconds[15..25]
        .iter()
        .map(|s| s.rider_max - s.rider_min)
        .fold(0f32, f32::max);
    let back = (25..60)
        .find(|&t| seconds[t].rider_max < 0.5)
        .map_or(-1, |t| t as i64 - 25);
    println!(
        "rider {rider}: settle {settle} s | steady limiter {:4.2}/{:4.2} rider {:4.2} ({:4.2}-{:4.2}, worst 1 s ripple {ripple:4.2}) | back within 0.5 dB {back} s | rms 9-10 s {:6.2}, 29-30 s {:6.2}, 34-35 s {:6.2}",
        steady.limit_mean(),
        steady.limit_max,
        steady.rider / steady.blocks as f64,
        steady.rider_min,
        steady.rider_max,
        seconds[9].rms(),
        seconds[29].rms(),
        seconds[34].rms()
    );
    for t in [24, 26, 28, 30, 35, 40, 50] {
        print!("{t}s {:4.2} ", seconds[t].rider / seconds[t].blocks as f64);
    }
    println!();
}

#[test]
#[ignore = "needs real tracks in SELECTA_STACK"]
fn rider_through_a_stack() {
    let Some(tracks) = load() else { return };
    one_four_one(&tracks, false, Some("1-4-1 rider off.wav"));
    one_four_one(&tracks, true, Some("1-4-1 rider on.wav"));
}
