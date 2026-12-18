//! Software-side timing only. The handoff below is synthetic. It omits the
//! controller, USB transport, WinMM, driver and DAC. No hardware ports open.
use super::*;
use std::time::{Duration, Instant};

fn wait_for<T>(label: &str, mut probe: impl FnMut() -> Option<T>) -> Result<T> {
    let start = Instant::now();
    loop {
        if let Some(result) = probe() {
            return Ok(result);
        }
        ensure!(
            start.elapsed() < Duration::from_secs(2),
            "Timeout waiting for {label}"
        );
        thread::sleep(Duration::from_millis(1));
    }
}

#[test]
#[ignore = "Release timing of generated FLX10 packets into the first virtual cue block"]
fn press_to_virtual_headphones() -> Result<()> {
    let out = PathBuf::from(
        std::env::var_os("SELECTA_DESKTOP_MIDI_TIMING_REPORT")
            .context("Set SELECTA_DESKTOP_MIDI_TIMING_REPORT")?,
    );
    let base = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work")
        .join(format!("midi-clock-{:016x}", rand::random::<u64>()));
    let desk = Desk::new(base.join("Data"), base, "response".to_owned())?;
    desk.midi.test_ports();
    let live = desk.mode.lock().session()?.live.clone();
    let meter = desk
        .audio
        .probe
        .as_ref()
        .context("Missing virtual cue observer")?;
    let detail = wait_for("isolated audio", || {
        let status = desk.audio.status.lock();
        (status.running && status.separate).then(|| status.detail.clone())
    })?;
    let attack = |i: usize| [((i + 1) as f32) / 8., -1. / 16.];
    {
        let mut l = live.lock();
        for i in 0..4 {
            let id = Id([i as u8 + 31; 32]);
            let mut data = vec![[0.02, -0.012]; 96000];
            data[0] = attack(i);
            l.mix.clips[i] = Some(Arc::new(Clip::new(id, data)));
            let d = &mut l.mix.board.decks[i];
            d.id = id;
            d.rev = 1;
            d.fader = 0.;
            d.length = 96000;
            d.pos = 0.;
            d.marks.cue = 0.;
            d.marks.bpm = 174.;
        }
    }
    let (tx, rx) = crossbeam_channel::bounded::<Vec<[u8; 3]>>(1024);
    let worker = desk.clone();
    let input = thread::spawn(move || -> Result<()> {
        while let Ok(bytes) = rx.recv() {
            worker.midi.test_message(&worker, "lab-flx", bytes)?;
        }
        Ok(())
    });
    let mut decks = Vec::new();
    for i in 0..4 {
        let key = 0x90 + i as u8;
        let cue = || vec![[key, 84, 127], [key, 84, 0]];
        tx.send(cue())?;
        wait_for("private channel", || {
            let l = live.lock();
            (l.mix.phones.cue == std::array::from_fn(|n| n == i)).then_some(())
        })?;
        let mut hits = Vec::new();
        let mut elapsed = Vec::new();
        let expected = attack(i).map(|v| v * 0.7);
        for n in 0..105 {
            // Vary the injection phase across the virtual 5 ms block. Include
            // a repeat Note On and a real Note Off with a release velocity.
            thread::sleep(Duration::from_micros(800 + ((n * 1867) % 6400)));
            let msg = vec![[key, 11, 127], [key, 11, 107], [key - 16, 11, 63]];
            meter.lock().arm();
            tx.send(msg)?;
            let (time, sample, received) = wait_for("first cue sample", || meter.lock().result)?;
            ensure!(
                time >= received && received > 0.,
                "No Play at the cue observation"
            );
            ensure!(
                sample
                    .iter()
                    .zip(expected)
                    .all(|(a, b)| (a - b).abs() < 0.000001),
                "Deck {} press {}: first sample {sample:?} expected {expected:?}",
                i + 1,
                n + 1
            );
            ensure!(
                meter.lock().peak == 0.,
                "Headphone-only sample reached the master"
            );
            tx.send(vec![[key, 12, 127], [key, 12, 0]])?;
            let state = wait_for("return to cue", || {
                let d = live.lock().mix.board.decks[i];
                (!d.playing && d.pos == 0. && !d.holding).then_some(d)
            })?;
            ensure!(
                u64::from(state.starts) == n + 1,
                "Deck {} started twice on press {}",
                i + 1,
                n + 1
            );
            if n >= 5 {
                elapsed.push(time);
                hits.push(
                    json!({"press":n-4,"controlMs":received,"renderMs":time,"attack":sample}),
                );
            }
        }
        tx.send(cue())?;
        wait_for("clear private cue", || {
            (!live.lock().mix.phones.cue[i]).then_some(())
        })?;
        elapsed.sort_by(f64::total_cmp);
        let count = elapsed.iter().filter(|t| **t <= 20.).count();
        println!(
            "Deck {}: {count}/100 within 20ms, worst {:.4}ms. All attacks matched.",
            i + 1,
            elapsed[99]
        );
        decks.push(json!({"deck":i+1,"warmups":5,"within20":count,"p95Ms":elapsed[94],"worstMs":elapsed[99],"expected":expected,"hits":hits}));
    }
    drop(tx);
    input.join().unwrap()?;
    let peak = meter.lock().peak;
    ensure!(peak == 0., "Final cue leak detected");
    fs::write(
        out,
        serde_json::to_vec_pretty(&json!({
            "description":"Before a synthetic software handoff to the FLX10 decoder through the first rendered private headphone block. Excludes hardware switch, USB, WinMM, physical driver, converters and headphones.",
            "simulated":true,"hardware":false,"contactToHeadphonesMs":null,"output":detail,
            "rate":48000,"framesPerBlock":240,"masterPeak":peak,"decks":decks
        }))?,
    )?;
    Ok(())
}
