//! Measure the network and virtual callback separately from desktop gestures.
//! A 5 ms callback on the supplying desk and a 4 ms callback on its peer.
use super::*;
use serde_json::Value;

const WARM_UP: usize = 5;
const TRIALS: usize = 100;

fn wait_at_cue(desk: &Desk, count: u32, song: &Entry) -> Result<()> {
    desk.wait("deck 2 ready at the same cue", |s| {
        let d = s.board().decks[1];
        d.id == song.id && d.ready() && !d.playing && d.pos == d.marks.cue && d.starts == count
    })
}

fn exercise(song: &Entry, delay_ms: u64) -> Result<Value> {
    let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?.with_playout(playout());
    let code = relay.invite();
    thread::spawn(move || {
        if let Err(e) = relay.run(Duration::from_secs(1)) {
            eprintln!("relay: {e:#}");
        }
    });
    let epoch = Instant::now();
    let other = Desk::with_network(&code, 0, None, epoch, Faults::default())?;
    let owner = Desk::with_network(
        &code,
        1,
        Some(song),
        epoch,
        Faults {
            delay: Duration::from_millis(delay_ms),
            ..Default::default()
        },
    )?;
    owner.load(1, song)?;
    owner.ready(1)?;
    other.ready(1)?;
    owner.room.live.lock().mix.phones.cue[1] = true;
    let mut hits = Vec::with_capacity(TRIALS);
    let mut cue = Vec::with_capacity(TRIALS);
    let mut listener = Vec::with_capacity(TRIALS);
    let mut skew = Vec::with_capacity(TRIALS);
    for count in 0..TRIALS + WARM_UP {
        if count == 0 || count == WARM_UP {
            let x = if count == 0 { 0. } else { 1. };
            owner.act(1, Op::Fader, x)?;
            for desk in [&owner, &other] {
                desk.wait("channel gain", |s| s.board().decks[1].fader as f64 == x)?;
            }
        }
        for desk in [&owner, &other] {
            wait_at_cue(desk, count as u32, song)?;
            let mut audio = desk.audio.lock();
            audio.first = None;
            audio.first_cue = None;
        }
        // Vary the phase relative to the two output buffers. All presses
        // are independent, direct room commands without beat scheduling.
        pause(8 + (count * 7 % 13) as u64);
        let pressed = epoch.elapsed().as_micros();
        owner.act(1, Op::Play, 0.)?;
        owner.wait("first headphone sample", |s| {
            s.audio.lock().first_cue.is_some()
        })?;
        other.wait("peer playing", |s| s.board().decks[1].playing)?;
        if count >= WARM_UP {
            other.wait("peer master", |s| s.audio.lock().first.is_some())?;
        }
        pause(12);
        let local = owner.audio.lock().clone();
        let remote = other.audio.lock().clone();
        ensure!(
            remote.first_cue.is_none(),
            "Leaked headphones at press {count}"
        );
        let (frame, local_at) = local.first_cue.context("No cue attack")?;
        ensure!(local_at >= pressed, "Attack before Play");
        for desk in [&owner, &other] {
            let live = desk.room.live.lock();
            let d = live.mix.board.decks[1];
            ensure!(
                d.id == song.id && d.playing && d.starts as usize == count + 1,
                "Wrong edit or start count"
            );
            let actual = live.mix.frame - (d.pos - d.marks.cue).round() as u64;
            ensure!(
                frame == actual,
                "Missed first frame at press {count}: {frame}, expected {actual}"
            );
        }
        if count < WARM_UP {
            ensure!(
                local.first.is_none() && remote.first.is_none(),
                "Cue on master"
            );
        } else {
            let (heard, remote_at) = remote.first.context("No peer attack")?;
            ensure!(
                local.first == local.first_cue && heard == frame,
                "Inconsistent mix onset"
            );
            let t = local_at - pressed;
            let u = remote_at - pressed;
            cue.push(t);
            listener.push(u);
            skew.push(local_at.abs_diff(remote_at));
            hits.push(
                json!({"number":count+1-WARM_UP,"cue_frame":frame,"peer_frame":heard,
                "press_us":pressed,"cue_us":t,"peer_us":u}),
            );
        }
        owner.act(1, Op::ReturnCue, 0.)?;
    }
    for desk in [&owner, &other] {
        wait_at_cue(desk, (TRIALS + WARM_UP) as u32, song)?;
        let status = desk.metrics();
        ensure!(
            status.gaps == 0 && status.misses == 0 && desk.audio.lock().late == 0,
            "Lost output at {delay_ms} ms"
        );
    }
    let checked = compare(&owner, &[&other])?;
    let summarize = |mut x: Vec<u128>| {
        x.sort_unstable();
        json!({"min_us":x[0], "median_us":x[49], "p95_us":x[94],"worst_us":x[99],
            "within_20ms":x.iter().filter(|v| **v <= 20000).count()})
    };
    Ok(
        json!({"injected_outbound_ms":delay_ms, "private_warmups":WARM_UP, "presses":hits, "cue":summarize(cue),
        "peer":summarize(listener), "callback_spread":summarize(skew), "comparison":checked[0]}),
    )
}

pub(super) fn run(song: &Entry) -> Result<()> {
    let rows = [0, 13, 47]
        .into_iter()
        .map(|ms| exercise(song, ms))
        .collect::<Result<Vec<_>>>()?;
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "method":"Real private loopback, two sessions, distinct libraries, deck 2 supplied by the second DJ. Direct Rust Play request through the first nonzero virtual output callback. Same sample required on cue and both masters, no cue to peer. Five private starts before each open-fader run. No UI, physical controller, driver or speakers.",
            "buffer_frames":playout().frames(),"rate":48000, "cue_block":240, "peer_block":192, "cases":rows
        }))?
    );
    Ok(())
}
