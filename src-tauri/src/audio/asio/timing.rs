//! Paced release-build probe for the callback adapter. No real devices
//! are opened. The synthetic driver is clocked using a Windows thread timer,
//! so wake delay and the cost inside the callback are reported separately.
use super::*;
use serde_json::{Value, json};
use std::{fs, path::PathBuf};

fn stats(mut values: Vec<u64>, budget: u64) -> Value {
    let first = values[0];
    values.sort_unstable();
    let at = |p: usize| values[(values.len() - 1) * p / 100] as f64 / 1e6;
    json!({"firstMs":first as f64/1e6,"medianMs":at(50),"p95Ms":at(95),"p99Ms":at(99),"maxMs":at(100),
        "overBudget":values.iter().filter(|&&n|n>budget).count()})
}

fn paced(
    sources: &[(Entry, Arc<Clip>)],
    frames: usize,
    num: usize,
    parts: bool,
    rate: u32,
) -> Value {
    let mut live = Live::default();
    for (i, (entry, clip)) in sources.iter().enumerate().take(num) {
        live.mix.clips[i] = Some(clip.clone());
        live.mix.board.decks[i] = Deck {
            id: entry.id,
            rev: 1,
            length: clip.data.len(),
            marks: entry.marks,
            pos: entry.marks.drop,
            playing: true,
            starts: 1,
            lock: true,
            pitch: [-3.4, 1.5, -1.9, 2.9][i],
            key_shift: [1, -3, 2, -2][i],
            color: [-0.47, 0.39, 0.21, -0.37][i],
            fader: 0.44,
            parts: if parts { [5, 6, 3, 7][i] } else { 7 },
            part_eq: parts,
            low: if parts { 0.8 } else { 1.0 },
            ..Default::default()
        };
    }
    live.mix.phones.cue[1] = true;
    live.mix.board.fx = ColorFx::Filter;
    live.mix.board.beat_fx.on = true;
    if parts {
        live.mix.board.beat_fx.parts = 2;
    }
    let live = Arc::new(LiveMutex::new(live));
    let route = Arc::new(Mutex::new(Source::Live(live.clone())));
    let p = Patch {
        device: Inventory {
            rate,
            ..simulated()
        },
        frames,
        master: 1,
        phones: Some(3),
        booth: Some(0),
        channels: [None; DECKS],
        mic: None,
    };
    let mut buffers = duplex::Simulation::new(&p);
    let mut pump = duplex::Pump::new(route, p, Arc::new(Mutex::new(LocalControls::default())));
    let num_blocks = 12 * rate as usize / frames;
    let mut inside = Vec::with_capacity(num_blocks);
    let mut delay = Vec::with_capacity(num_blocks);
    let mut total = Vec::with_capacity(num_blocks);
    let mut max = 0f32;
    let period = Duration::from_secs_f64(frames as f64 / rate as f64);
    let registered = join_audio_task();
    let start = Instant::now();
    for index in 0..num_blocks {
        let due = start + period * index as u32;
        let wait = due.saturating_duration_since(Instant::now());
        if !wait.is_zero() {
            thread::sleep(wait);
        }
        let called = Instant::now();
        pump.run(&mut buffers);
        let done = Instant::now();
        delay.push(called.saturating_duration_since(due).as_nanos() as u64);
        inside.push((done - called).as_nanos() as u64);
        total.push(done.saturating_duration_since(due).as_nanos() as u64);
        for v in &buffers.output[2] {
            assert!(v.is_finite());
            max = max.max(v.abs());
        }
    }
    let budget = period.as_nanos() as u64;
    let n = live.lock().mix.frame;
    assert_eq!(
        n as usize,
        frames * num_blocks * RATE as usize / rate as usize
    );
    assert!(max > 0.);
    json!({"mmcss":registered,"decks":num,"parts":parts,"rate":rate,"frames":n,"blockFrames":frames,"buffers":num_blocks,
        "budgetMs":period.as_secs_f64()*1000.,"peak":max,"render":stats(inside,budget),"wakeDelay":stats(delay,budget),"wall":stats(total,budget)})
}

#[test]
#[ignore = "Paced 96 second simulated ASIO timing probe, run separately in release"]
fn paced_four_channel_callback() {
    let root = PathBuf::from(
        std::env::var_os("SELECTA_DESKTOP_TIMING_CRATE").expect("Supply the generated crate"),
    );
    let out = PathBuf::from(
        std::env::var_os("SELECTA_DESKTOP_TIMING_REPORT").expect("Supply the JSON result path"),
    );
    let items: Vec<Entry> =
        serde_json::from_slice(&fs::read(root.join("crate.json")).unwrap()).unwrap();
    let mut sources = vec![];
    for title in demo::TITLES {
        let mut e = items.iter().find(|e| e.title == title).unwrap().clone();
        e.path = root.join(e.path);
        let clip = decode(&e).unwrap();
        sources.push((e, clip));
    }
    let mut rows = vec![];
    for (frames, num, parts) in [
        (240, 4, false),
        (240, 2, true),
        (240, 4, true),
        (480, 4, true),
    ] {
        let row = paced(&sources, frames, num, parts, RATE);
        println!("{row}");
        rows.push(row);
    }
    let mut extra = vec![];
    for (rate, frames) in [(44100, 128), (44100, 256), (48000, 128), (96000, 512)] {
        let row = paced(&sources, frames, 4, true, rate);
        println!("{row}");
        extra.push(row);
    }
    fs::write(
        out,
        serde_json::to_vec_pretty(
            &json!({"simulated":true,"deviceLatency":null,"rows":rows,"extra":extra}),
        )
        .unwrap(),
    )
    .unwrap();
}
