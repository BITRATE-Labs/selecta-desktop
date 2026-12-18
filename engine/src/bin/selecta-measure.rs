//! Optional offline meter for an independently recorded contact, headphone
//! return and (optionally) silent master. No audio, MIDI or network handles.
use anyhow::{Context, Result, bail, ensure};
use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use std::{
    env,
    f64::consts::TAU,
    fs::File,
    io::{BufWriter, Write},
    path::Path,
    process::ExitCode,
};

const USAGE: &str = "Usage: SelectaMeasure recording.wav fresh-result.csv [contact_min] [sound_min]\n       SelectaMeasure --tone fresh-tone.wav\nUse the supplied Cue test.wav at its original tempo. Record 100 trigger pulses on channel 1 and one isolated headphone return on channel 2. Optional channels 3 and 4 monitor a silent master. See Hardware.md.";
const WINDOW: usize = 250; // milliseconds
const DURATION: f64 = 0.024;

fn burst(t: f64) -> f64 {
    if !(0.0..DURATION).contains(&t) {
        return 0.;
    }
    let tail = ((DURATION - t) / 0.004).min(1.);
    (TAU * (650. * t + 52000. * t * t)).cos() * (0.5 - 0.5 * (tail * TAU / 2.).cos())
}

fn tone(path: &Path) -> Result<()> {
    let spec = WavSpec {
        channels: 2,
        sample_rate: 48000,
        bits_per_sample: 16,
        sample_format: SampleFormat::Int,
    };
    let mut w = WavWriter::new(BufWriter::new(File::create_new(path)?), spec)?;
    for frame in 0..(4 * spec.sample_rate) {
        let n = (2048. * burst(f64::from(frame) / 48000.)).round() as i16;
        w.write_sample(n)?;
        w.write_sample(n)?;
    }
    w.finalize()?;
    Ok(())
}

#[derive(Debug)]
struct Reading {
    contact: u64,
    first: Option<u64>,
    similarity: f64,
    issues: Vec<&'static str>,
}
impl Reading {
    fn fault(&mut self, reason: &'static str) {
        if !self.issues.contains(&reason) {
            self.issues.push(reason)
        }
    }
    fn delta(&self) -> Option<u64> {
        self.first.map(|n| n - self.contact)
    }
    fn matches(&self) -> bool {
        self.first.is_some() && self.similarity >= 0.90
    }
}

// A crossing by itself can be switch crosstalk. Demand the expected frequency
// sweep. Estimate the onset only from the first observed above-threshold frame,
// never move an onset backwards to make its timing look better.
fn inspect(contact: u64, y: &[f64], rate: usize, threshold: f64, model: &[f64]) -> Reading {
    let mut result = Reading {
        contact,
        first: None,
        similarity: 0.,
        issues: vec![],
    };
    let Some(first) = y.iter().position(|v| v.abs() >= threshold) else {
        result.fault("missing");
        return result;
    };
    result.first = Some(contact + first as u64);
    if y.iter().any(|v| v.abs() >= 0.9999) {
        result.fault("clipped cue")
    }
    if first + model.len() > y.len() {
        result.fault("incomplete burst");
        return result;
    }
    let energy = model.iter().map(|v| v * v).sum::<f64>();
    // Allow fractional phase and analog filtering near a threshold crossing.
    // Cross-check against the entire burst including any leading silence.
    let slack = rate / 4000;
    let mut best = first;
    for i in first.saturating_sub(slack)..=(first + slack).min(y.len() - model.len()) {
        let mut dot = 0.;
        let mut power = 0.;
        for (&a, &b) in y[i..].iter().zip(model) {
            dot += a * b;
            power += a * a;
        }
        if power > 0. {
            let score = (dot / (power * energy).sqrt()).abs().min(1.);
            if score > result.similarity {
                result.similarity = score;
                best = i
            }
        }
    }
    if !result.matches() {
        result.fault("wrong or overlapping attack")
    }
    if best.abs_diff(first) > rate / 8000 {
        result.fault("uncertain attack")
    }
    if y.iter()
        .skip(best + model.len() + rate / 500)
        .any(|v| v.abs() >= threshold)
    {
        result.fault("extra sound")
    }
    result
}

struct Trial {
    rate: usize,
    master_peak: Option<f64>,
    readings: Vec<Reading>,
}

fn analyze(input: &Path, contact_min: f64, sound_min: f64) -> Result<Trial> {
    let mut reader = WavReader::open(input)?;
    let spec = reader.spec();
    let rate = spec.sample_rate as usize;
    ensure!(
        (2..=4).contains(&spec.channels),
        "Use 2 to 4 interleaved channels"
    );
    ensure!(
        (44100..=192000).contains(&rate),
        "Expected a capture rate between 44100 and 192000 Hz"
    );
    let channels = usize::from(spec.channels);
    let mut get: Box<dyn Iterator<Item = hound::Result<f64>> + '_> =
        match (spec.sample_format, spec.bits_per_sample) {
            (SampleFormat::Float, 32) => {
                Box::new(reader.samples::<f32>().map(|v| v.map(f64::from)))
            }
            (SampleFormat::Int, bits @ (16 | 24 | 32)) => {
                let divisor = (1u64 << (bits - 1)) as f64;
                Box::new(
                    reader
                        .samples::<i32>()
                        .map(move |v| v.map(|n| f64::from(n) / divisor)),
                )
            }
            _ => bail!("Use PCM 16, 24, 32 or 32-bit float WAV"),
        };
    let model = (0..(DURATION * rate as f64).ceil() as usize)
        .map(|i| burst(i as f64 / rate as f64))
        .collect::<Vec<_>>();
    let window = rate * WINDOW / 1000;
    let mut samples = Vec::with_capacity(window);
    let mut trial = Trial {
        rate,
        master_peak: (channels > 2).then_some(0.),
        readings: vec![],
    };
    let mut quiet = 0usize;
    let mut trigger = None::<u64>;
    let mut outside = false;
    let mut peak = 0f64;
    let mut frame = 0u64;
    while let Some(contact) = get.next() {
        let contact = contact?.abs();
        let phone = get.next().context("Partial headphone frame")??;
        ensure!(
            contact.is_finite() && phone.is_finite(),
            "Invalid capture sample at frame {frame}"
        );
        let mut master = 0f64;
        for _ in 2..channels {
            let x = get.next().context("Partial master frame")??;
            ensure!(x.is_finite(), "Invalid master at frame {frame}");
            master = master.max(x.abs());
            trial.master_peak = Some(trial.master_peak.unwrap().max(master));
        }
        if contact >= contact_min {
            if quiet >= rate * 30 / 1000 {
                ensure!(
                    trigger.is_none() && trial.readings.len() < 100,
                    "Unexpected contact at frame {frame}. Keep pulses more than 250 ms apart and record exactly 100."
                );
                trigger = Some(frame);
            } else if frame < (rate * 30 / 1000) as u64 {
                bail!("Start recording at least 30 ms before the first contact")
            }
            quiet = 0;
        } else {
            quiet += 1
        }
        if let Some(start) = trigger {
            peak = peak.max(master);
            samples.push(phone);
            if samples.len() == window {
                let mut r = inspect(start, &samples, rate, sound_min, &model);
                if peak >= sound_min {
                    r.fault("master above threshold")
                }
                trial.readings.push(r);
                trigger = None;
                samples.clear();
                peak = 0.;
            }
        } else if phone.abs() >= sound_min || master >= sound_min {
            if let Some(last) = trial.readings.last_mut() {
                last.fault("sound between contacts");
            } else {
                outside = true;
            }
        }
        frame += 1;
    }
    ensure!(
        trigger.is_none(),
        "Leave at least 250 ms after the last press"
    );
    ensure!(
        trial.readings.len() == 100,
        "Found {} complete contacts. Need exactly 100. Check the contact threshold and spacing.",
        trial.readings.len()
    );
    if outside {
        trial.readings[0].fault("sound before first contact")
    }
    Ok(trial)
}

fn save(t: Trial, out: &Path, contact_min: f64, sound_min: f64) -> Result<bool> {
    let mut w = BufWriter::new(File::create_new(out).context("Choose a new output CSV")?);
    writeln!(
        w,
        "press,trigger_frame,first_headphone_frame,sample_rate,elapsed_ms,within_20ms,missed_kick,notes,issues,similarity,contact_min,sound_min,master_peak"
    )?;
    let mut times = vec![];
    let mut problems = 0;
    let mut on_time = 0;
    let master = t.master_peak.map(|p| format!("{p:.8}")).unwrap_or_default();
    for (idx, r) in t.readings.iter().enumerate() {
        let num = idx + 1;
        let (first, ms, hit, miss) = if r.matches() {
            let delta = r.delta().unwrap();
            let time = delta as f64 * 1000. / t.rate as f64;
            let ok = delta * 1000 <= 20 * t.rate as u64;
            times.push((delta, num));
            if ok && r.issues.is_empty() {
                on_time += 1;
            }
            (
                r.first.unwrap().to_string(),
                format!("{time:.6}"),
                if ok { "yes" } else { "no" },
                "no",
            )
        } else {
            (String::new(), String::new(), "no", "yes")
        };
        let issue = r.issues.join(" + ");
        if !issue.is_empty() {
            problems += 1;
            println!("Press {num}: {issue}");
        }
        writeln!(
            w,
            "{num},{},{first},{},{ms},{hit},{miss},,{issue},{:.6},{contact_min},{sound_min},{master}",
            r.contact, t.rate, r.similarity
        )?;
    }
    w.flush()?;
    times.sort_unstable();
    println!(
        "{on_time}/100 clean attacks within 20 ms. {} missing or unrecognized. {problems} flagged.",
        100 - times.len()
    );
    if let Some(&(delta, idx)) = times.last() {
        println!(
            "Slowest recognized response: {:.4} ms at press {idx}",
            delta as f64 * 1000. / t.rate as f64
        );
    }
    if let Some(peak) = t.master_peak {
        println!("Master peak {peak:.8} at a threshold of {sound_min}");
    } else {
        println!("Master not recorded. Check cue isolation independently.");
    }
    Ok(on_time >= 95 && problems == 0)
}

fn run() -> Result<bool> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if args.len() == 2 && args[0] == "--tone" {
        tone(Path::new(&args[1]))?;
        return Ok(true);
    }
    ensure!((2..=4).contains(&args.len()), "{USAGE}");
    let level = |i: usize, default: f64| -> Result<f64> {
        let n = match args.get(i) {
            None => default,
            Some(v) => v.to_string_lossy().parse()?,
        };
        ensure!(n > 0. && n < 1., "Use a threshold strictly between 0 and 1");
        Ok(n)
    };
    let (contact, sound) = (level(2, 0.25)?, level(3, 0.002)?);
    let trial = analyze(Path::new(&args[0]), contact, sound)?;
    let clean = save(trial, Path::new(&args[1]), contact, sound)?;
    println!(
        "{}",
        if clean {
            "Recorded burst timing met the target. Verify the physical reference and listening checks."
        } else {
            "Review the flagged rows and repeat the test."
        }
    );
    Ok(clean)
}
fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(2),
        Err(e) => {
            eprintln!("{e:#}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use selecta_engine::{Deck, Mixer, Output, RATE, decode, scan};
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn equipment_probe_survives_import_and_closed_fader_cue_at_the_exact_frame() -> Result<()> {
        // Independent of the Python captures. Use the app's actual WAV loader
        // and private headphone path to produce the test signal.
        let work = Path::new(env!("CARGO_MANIFEST_DIR")).join("../work");
        std::fs::create_dir_all(&work)?;
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        let file = work.join(format!("probe-{}-{stamp}.wav", std::process::id()));
        tone(&file)?;
        let edit = scan(&file)?;
        let clip = decode(&edit)?;
        std::fs::remove_file(file)?;
        assert_eq!(clip.data.len(), 4 * RATE as usize);
        assert_eq!(clip.data[0], [0.0625; 2]);
        let mut mix = Mixer::default();
        mix.board.decks[1] = Deck {
            id: edit.id,
            length: clip.data.len(),
            marks: edit.marks,
            rev: 1,
            starts: 1,
            playing: true,
            fader: 0.,
            ..Deck::default()
        };
        mix.clips[1] = Some(clip);
        mix.phones.cue[1] = true;
        let mut out = vec![Output::default(); 2400];
        for block in out.chunks_mut(240) {
            mix.render(block);
        }
        assert!(
            out.iter()
                .all(|f| f.master == [0.; 2] && f.booth == [0.; 2] && f.b == [0.; 2])
        );
        let rate = RATE as usize;
        let model: Vec<_> = (0..1152).map(|i| burst(i as f64 / rate as f64)).collect();
        for lag in [0, 240, 959, 960, 961] {
            let mut y = vec![0.; rate / 4];
            for (to, f) in y[lag..].iter_mut().zip(&out) {
                *to = f.phones[1] as f64;
            }
            let press = inspect(3200, &y, rate, 0.002, &model);
            assert!(press.issues.is_empty() && press.matches(), "{press:?}");
            assert_eq!(press.delta(), Some(lag as u64));
        }
        Ok(())
    }
}
