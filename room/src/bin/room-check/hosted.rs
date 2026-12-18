//! Explicit network rehearsal. A fresh directory and two generated signals
//! are mandatory. Never accept an existing library for this command.
use super::*;
use selecta_room::stage::{Access, Manage};
use std::sync::atomic::{AtomicU64, AtomicUsize};

const SKIP: usize = 24;
static REMAINING: AtomicUsize = AtomicUsize::new(0);
static FIRST: AtomicU64 = AtomicU64::new(0);
static LAST: AtomicU64 = AtomicU64::new(0);
fn omit_pulse(at: u64) -> bool {
    let Ok(left) = REMAINING.try_update(Ordering::Relaxed, Ordering::Relaxed, |n| n.checked_sub(1))
    else {
        return false;
    };
    if left == SKIP {
        FIRST.store(at, Ordering::Relaxed);
    }
    LAST.store(at, Ordering::Relaxed);
    true
}

fn make_signal(root: &std::path::Path, index: usize) -> Result<Entry> {
    let path = root.join(format!("pulse-{index}.wav"));
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: RATE,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut w = hound::WavWriter::create(&path, spec)?;
    demo::synth(index, RATE as usize * 22, |s| {
        w.write_sample(s[0])?;
        w.write_sample(s[1])?;
        Ok(())
    })?;
    w.finalize()?;
    let mut e = scan(&path)?;
    e.marks.bpm = 174.;
    e.marks.cue = 0.;
    Ok(e)
}

fn code(d: &Desk) -> String {
    d.room.status.lock().invite.clone()
}

pub(super) fn run(root: PathBuf) -> Result<()> {
    std::fs::create_dir(&root).context("Use a fresh directory for the hosted test")?;
    let a = make_signal(&root, 0)?;
    let b = make_signal(&root, 1)?;
    ensure!(a.id != b.id, "Test fixture is duplicated");
    let started = Instant::now();
    let relay = Relay::coded()?.with_playout(playout());
    let first = relay.invite();
    ensure!(!first.contains('/'), "Unexpected address in room code");
    let home = relay.bootstrap();
    let clock = thread::spawn(move || relay.run(Duration::from_secs(2)));
    let open =
        |route: &str, i, e| Desk::with_network(route, i, Some(e), started, Faults::default());
    let one = open(&home, 0, &a)?;
    eprintln!("Leader online");
    let gap = std::env::args().any(|s| s == "--timing-gap");
    let two = Desk::with_network(
        &first,
        1,
        Some(&b),
        started,
        Faults {
            omit_pulse: gap.then_some(omit_pulse),
            ..Default::default()
        },
    )?;
    eprintln!("Friend joined by code");
    one.wait("both online", |s| {
        s.metrics().people.iter().filter(|p| p.live).count() == 2
    })?;
    ensure!(
        one.who() != two.who() && code(&one) == code(&two),
        "Room mismatch"
    );
    ensure!(
        two.board().decks.iter().all(|d| !d.ready()),
        "Decks must start empty"
    );
    let identity = two.who();
    two.room.interrupt();
    two.wait("reconnect", |x| x.room.status.lock().reconnects == 1)?;
    ensure!(two.who() == identity, "Identity changed");
    eprintln!("Restored seat");
    // Start both transfers together to exercise a busy audio lane.
    one.room.request(Change::select(0, a.id, a.marks, 0))?;
    two.room.request(Change::select(1, b.id, b.marks, 0))?;
    one.ready(0)?;
    two.ready(1)?;
    for d in [&one, &two] {
        d.wait("matching exact edits", |x| {
            let decks = x.board().decks;
            decks[0].id == a.id && decks[1].id == b.id && decks[..2].iter().all(|t| t.ready())
        })?;
    }
    ensure!(
        two.room.status.lock().reconnects == 1,
        "Unexpected reconnect preparing tracks"
    );
    one.act(0, Op::Fader, 0.55)?;
    two.act(1, Op::Fader, 0.)?;
    two.room.live.lock().mix.phones.cue[1] = true;
    one.act(0, Op::Play, 0.)?;
    two.wait("first attack", |d| d.board().decks[0].playing)?;
    two.act(1, Op::Play, 0.)?;
    two.wait("private attack", |d| d.audio.lock().private)?;
    two.act(1, Op::Fader, 0.45)?;
    pause(250);
    if gap {
        REMAINING.store(SKIP, Ordering::Relaxed);
    }
    pause(500);
    eprintln!("Mixed two separate edits");
    let bridged = two.metrics().timing_bridge_frames;
    if gap {
        eprintln!("Confirmed {bridged} extra frames across the gap");
    }
    let before = one
        .metrics()
        .people
        .iter()
        .map(|p| p.rtt_ms)
        .collect::<Vec<_>>();
    let first_devices = [one.audio.lock().first, two.audio.lock().first];
    let at = handoff::transfer(&one, &two, &[&one, &two])?;
    clock.join().unwrap()?;
    ensure!(
        code(&one) != first && code(&one) == code(&two),
        "Code did not rotate"
    );
    eprintln!("Leader changed at frame {at}");
    pause(500);
    for d in [&one, &two] {
        let st = d.metrics();
        ensure!(
            st.received > 0 && st.sent > 0 && st.misses == 0,
            "Audio exchange incomplete"
        );
        ensure!(
            d.board().decks[..2]
                .iter()
                .all(|t| t.playing && t.starts == 1),
            "Wrong play count"
        );
    }
    let comparison = compare(&one, &[&two])?;
    let handoff_holds = [one.metrics().during_play, two.metrics().during_play];
    let rtt_at_cut = one
        .metrics()
        .people
        .iter()
        .map(|p| p.rtt_ms)
        .collect::<Vec<_>>();
    let mut summary = json!({"shared":comparison,"leader_at":at,"host_holds":one.metrics().during_play,"friend_holds":two.metrics().during_play,"host_received":one.metrics().received,"rejoined":two.room.status.lock().reconnects,"first_code_retired":true,"removed_code_retired":true});
    // Keep the room-frame boundaries of each connection attempt, so any
    // output wait can be checked against joins and removals after the set.
    let frame = || one.room.live.lock().mix.frame;
    let old_code = frame();
    handoff::rejected(&first)?;
    let next = code(&one);
    let joining = frame();
    let third = Desk::with_network(&next, 2, None, started, Faults::default())?;
    one.wait("third joined", |d| {
        d.metrics().people.iter().filter(|p| p.live).count() == 3
    })?;
    let removing = frame();
    one.room.manage(Manage::Remove {
        target: third.who(),
        expected: Access::Member,
    })?;
    one.wait("replace code", |d| code(d) != next && code(d) == code(&two))?;
    third.wait("removed", |d| d.metrics().ended.is_some())?;
    pause(600);
    let retired_code = frame();
    handoff::rejected(&next)?;
    let fresh_join = frame();
    let new_dj = Desk::with_network(&code(&one), 3, None, started, Faults::default())?;
    new_dj.wait("new code", |d| d.board().decks[1].id == b.id)?;
    summary["connection_frames"] = json!({
        "old_code":old_code, "join":joining, "remove":removing,
        "removed_code":retired_code, "new_code":fresh_join, "ready":frame()
    });
    pause(550);
    summary["before_rtt_ms"] = json!(before);
    if gap {
        ensure!(
            REMAINING.load(Ordering::Relaxed) == 0,
            "Missing fault injection"
        );
        summary["omitted_control_pulses"] = json!({
            "count":SKIP, "first":FIRST.load(Ordering::Relaxed), "last":LAST.load(Ordering::Relaxed),
            "bridged_frames": bridged
        });
    }
    summary["first_devices"] = json!(first_devices);
    let final_one = one.metrics();
    let final_two = two.metrics();
    summary["at_cut"] = json!({"holds":handoff_holds,"rtt_ms":rtt_at_cut});
    summary["final"] = json!({"holds":[final_one.during_play,final_two.during_play],"host_waits":final_one.waits, "guest_waits":final_two.waits});
    summary["end_comparison"] = compare(&one, &[&two, &new_dj])?;
    println!("{}", serde_json::to_string_pretty(&summary)?);
    std::fs::write(
        root.join("result.json"),
        serde_json::to_vec_pretty(&summary)?,
    )?;
    ensure!(
        !gap || bridged > playout().frames(),
        "Failed to confirm audio across the injected timing gap"
    );
    ensure!(
        [&one, &two, &new_dj]
            .iter()
            .all(|d| d.metrics().during_play == 0),
        "Playback interrupted"
    );
    ensure!(
        one.room.status.lock().reconnects == 0
            && two.room.status.lock().reconnects == 1
            && new_dj.room.status.lock().reconnects == 0,
        "Unexpected reconnect during room rehearsal"
    );
    Ok(())
}
