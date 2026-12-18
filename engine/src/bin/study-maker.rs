//! Generate original practice music. FFmpeg is a build-only Vorbis encoder.
//! The player reads the Ogg files with its existing Rust decoder.
#[path = "study-maker/voices.rs"]
mod voices;
use anyhow::{Context, Result, ensure};
use selecta_engine::{Entry, HZ, Marks, beat, decode, header, scan};
use std::{
    fs,
    io::{BufWriter, Write},
    path::Path,
    process::{Command, Stdio},
};

struct Study {
    title: &'static str,
    artist: &'static str,
    bpm: u32,
    key: &'static str,
    midi: u32,
    style: usize,
}
const NAMES: [(&str, &str, u32, &str, u32); 20] = [
    ("Canopy Run", "Tessellate FM", 174, "Dm", 26),
    ("Late Platform", "Turn Seven", 174, "Dm", 26),
    ("Low Horizon", "Side Garden", 172, "Am", 33),
    ("Melt Line", "Parallel Steps", 174, "Am", 33),
    ("Night Ferry", "Relay Branch", 176, "Em", 28),
    ("Pocket Air", "Tessellate FM", 174, "Em", 28),
    ("Silver Switch", "Glass Dial", 172, "Gm", 31),
    ("Out on Green", "Side Garden", 174, "Gm", 31),
    ("Amber Signal", "Turn Seven", 174, "Cm", 24),
    ("Lockside", "Parallel Steps", 174, "Cm", 24),
    ("Folded Map", "Relay Branch", 168, "Fm", 29),
    ("Warm Circuit", "Glass Dial", 170, "Fm", 29),
    ("Long Exposure", "Tessellate FM", 140, "Am", 33),
    ("Sunken Room", "Side Garden", 140, "Am", 33),
    ("Soft Landing", "Glass Dial", 132, "Em", 28),
    ("Spiral Stairs", "Relay Branch", 132, "Em", 28),
    ("Window Seat", "Parallel Steps", 128, "Gm", 31),
    ("First Light", "Turn Seven", 128, "Gm", 31),
    ("Moving Shade", "Side Garden", 124, "Cm", 24),
    ("Tidal Pool", "Glass Dial", 124, "Cm", 24),
];
fn study(i: usize) -> Study {
    let (title, artist, bpm, key, midi) = NAMES[i];
    Study {
        title,
        artist,
        bpm,
        key,
        midi,
        style: i,
    }
}
impl Study {
    fn rate(&self) -> u32 {
        if self.style.is_multiple_of(2) {
            44100
        } else {
            48000
        }
    }
    fn duration(&self) -> f64 {
        64. * 240. / f64::from(self.bpm)
    }
    fn genre(&self) -> &'static str {
        match self.style {
            0..=3 => "Liquid",
            4..=7 => "Drum & Bass",
            8..=11 => "Jungle",
            12..=15 => "Breaks",
            _ => "House",
        }
    }
    fn file(&self) -> String {
        format!("Selecta Lab - {}.ogg", self.title)
    }
    fn write(&self, root: &Path) -> Result<Entry> {
        let name = self.file();
        let path = root.join(&name);
        ensure!(!path.exists(), "Use an empty study folder");
        let mut cmd = Command::new("ffmpeg");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-n",
                "-f",
                "s16le",
                "-ar",
                &self.rate().to_string(),
                "-ac",
                "2",
                "-i",
                "pipe:0",
                "-map_metadata",
                "-1",
                "-c:a",
                "libvorbis",
                "-q:a",
                "5",
                "-fflags",
                "+bitexact",
                "-flags:a",
                "+bitexact",
                "-metadata",
                &format!("title={}", self.title),
                "-metadata",
                &format!("artist={}", self.artist),
                "-metadata",
                &format!("genre={}", self.genre()),
                "-metadata",
                &format!("BPM={}", self.bpm),
                "-metadata",
                &format!("initialkey={}", self.key),
            ])
            .arg(&path)
            .stdin(Stdio::piped())
            .spawn()
            .context("Use FFmpeg with the libvorbis encoder to build the practice music")?;
        let mut input = BufWriter::with_capacity(131072, child.stdin.take().unwrap());
        let render = voices::render(self, &mut input).and_then(|_| Ok(input.flush()?));
        drop(input);
        ensure!(child.wait()?.success(), "Could not encode {name}");
        render?;
        let mut e = scan(&path)?;
        e.title = self.title.into();
        e.artist = self.artist.into();
        e.marks = Marks {
            bpm: f64::from(self.bpm),
            cue: 0.,
            grid: 0.,
            drop: (64. * beat(f64::from(self.bpm))).round(),
            ..Default::default()
        };
        e.tagged = true;
        e.has_grid = true;
        e.key = self.key.into();
        for (k, v) in [
            ("Genre", self.genre().to_owned()),
            ("Album", "Small Hours".into()),
            ("TotalTime", self.duration().round().to_string()),
            ("SampleRate", self.rate().to_string()),
            ("Kind", "Ogg Vorbis".to_string()),
        ] {
            e.meta.insert(k.to_owned(), v);
        }
        e.path = name.into();
        Ok(e)
    }
}

fn verify(root: &Path, list: &[Entry]) -> Result<()> {
    ensure!(list.len() == NAMES.len(), "Incomplete practice collection");
    let mut ids = std::collections::HashSet::new();
    for (i, track) in list.iter().enumerate() {
        let spec = study(i);
        let mut t = track.clone();
        ensure!(
            t.path == Path::new(&spec.file())
                && t.title == spec.title
                && t.artist == spec.artist
                && ids.insert(t.id)
                && t.marks.bpm == f64::from(spec.bpm)
                && t.key == spec.key,
            "Wrong study at {}",
            i + 1
        );
        t.path = root.join(&t.path);
        let info = header(&t.path)?;
        ensure!(
            info.rate == spec.rate() && info.channels == 2,
            "Unexpected sample format"
        );
        let clip = decode(&t)?;
        let frames = clip.frames();
        ensure!(
            (frames as f64 / HZ - spec.duration()).abs() < 0.04,
            "Wrong duration for {} ({frames} frames)",
            spec.title
        );
        t.marks.validate(frames)?;
        let mut peak = 0f32;
        for chunk in clip.data.chunks(48000).take(frames / 48000) {
            let mut energy = 0.;
            for &v in chunk.iter().flatten() {
                ensure!(v.is_finite(), "Non-finite sound");
                peak = peak.max(v.abs());
                energy += v * v;
            }
            ensure!(energy > 0.05, "Missing music in {}", spec.title)
        }
        ensure!(
            peak > 0.08 && peak < 1.,
            "Unexpected peak for {}",
            spec.title
        );
        println!(
            "{} · {} BPM · {} Hz · {} frames · peak {peak:.3}",
            spec.title, spec.bpm, info.rate, frames
        )
    }
    Ok(())
}
fn main() -> Result<()> {
    let dest = std::env::args_os()
        .nth(1)
        .context("Supply the destination folder")?;
    let dir = Path::new(&dest);
    let index = dir.join("studies.json");
    if std::env::args_os().nth(2).is_some_and(|v| v == "--verify") {
        return verify(
            dir,
            &serde_json::from_slice::<Vec<Entry>>(&fs::read(index)?)?,
        );
    }
    fs::create_dir_all(dir)?;
    ensure!(!index.exists(), "Use a fresh study folder");
    let mut list = vec![];
    for n in 0..NAMES.len() {
        let entry = study(n).write(dir)?;
        println!("Encoded {}", entry.title);
        list.push(entry)
    }
    fs::write(index, serde_json::to_vec_pretty(&list)?)?;
    verify(dir, &list)
}
