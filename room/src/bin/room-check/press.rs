//! Measure the network and virtual callback separately from desktop gestures.
//! A 5 ms callback on the supplying desk and a 4 ms callback on its peer.
use super::*;
use serde_json::Value;

const WARM_UP: usize = 5;
const TRIALS: usize = 100;

// A deck can be back at its cue while the master's crossover still rings
// from the previous press. Its bands can cancel for a whole callback and
// then leave a tiny residual. At 48 kHz the 180 Hz split's slowest pole
// decays below its 1e-20 cutoff in under 50 ms. Require that much digital
// silence before arming, then count even a tiny first sample.
const QUIET_FRAMES: usize = RATE as usize / 20;
fn arm(capture: &mut Capture) -> bool {
    let quiet = capture
        .portions
        .last()
        .and_then(|(_, samples)| samples.last_chunk::<QUIET_FRAMES>())
        .is_some_and(|tail| tail.iter().all(|&sample| sample == [0.; 2]));
    if quiet {
        capture.first = None;
        capture.first_cue = None;
    }
    quiet
}

fn wait_at_cue(desk: &Desk, count: u32, song: &Entry) -> Result<()> {
    desk.wait("deck 2 ready at the same cue", |s| {
        let d = s.board().decks[1];
        d.id == song.id && d.ready() && !d.playing && d.pos == d.marks.cue && d.starts == count
    })
}

fn prepare_press(owner: &Desk, other: &Desk, song: &Entry, count: usize) -> Result<()> {
    if count == 0 || count == WARM_UP {
        let x = if count == 0 { 0. } else { 1. };
        owner.act(1, Op::Fader, x)?;
        for desk in [owner, other] {
            desk.wait("channel gain", |s| s.board().decks[1].fader as f64 == x)?;
        }
    }
    for desk in [owner, other] {
        wait_at_cue(desk, count as u32, song)?;
        desk.wait("master silent before Play", |s| arm(&mut s.audio.lock()))?;
    }
    Ok(())
}

fn check_start(desk: &Desk, song: &Entry, count: usize, frame: u64) -> Result<()> {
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
    Ok(())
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
        prepare_press(&owner, &other, song, count)?;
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
            check_start(desk, song, count, frame)?;
        }
        if count < WARM_UP {
            ensure!(
                local.first.is_none() && remote.first.is_none(),
                "Cue on master"
            );
        } else {
            let (heard, remote_at) = remote.first.context("No peer attack")?;
            ensure!(remote_at >= pressed, "Peer attack before Play");
            ensure!(
                local.first == local.first_cue && heard == frame,
                "Inconsistent mix onset at press {count}, {delay_ms} ms outbound: cue {frame}, local {:?}, peer {heard}",
                local.first.map(|x| x.0)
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

#[test]
fn an_old_master_tail_cannot_start_the_next_press_timer() {
    let mut audio = Capture::default();
    assert!(!arm(&mut audio));
    let mut block = vec![Output::default(); QUIET_FRAMES];
    block[0].master = [0., 2.4e-23];
    block[0].phones = [0.1; 2];
    audio.samples(0, 1, &block);
    assert!(!arm(&mut audio));
    assert_eq!(audio.first, Some((0, 1)));
    let next = QUIET_FRAMES as u64;
    audio.samples(next, 2, &[Output::default()]);
    assert!(arm(&mut audio));
    assert_eq!((audio.first, audio.first_cue), (None, None));
    audio.samples(next + 1, 3, &block[..1]);
    assert_eq!(audio.first, Some((next + 1, 3)));
    assert_eq!(audio.first_cue, audio.first);
}
