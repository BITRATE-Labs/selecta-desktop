use super::*;
mod assignments;
mod library_saves;
mod list_imports;
mod live_mapping;
mod marker_storage;
mod midi_latency;
mod originals;
mod small_answers;
mod track_edits;
mod unlock_tracks;

pub(super) fn original(path: &Path) {
    fixtures::wav(path, 200);
}

// The session clock stops an empty deck on its next frame. Give the playing
// deck real length so the clock can keep running during a folder check.
pub(super) fn folder_check_playback(desk: &Desk, playing: bool) -> Result<()> {
    let mode = desk.mode.lock();
    let mut live = mode.session()?.live.lock();
    if playing {
        let length = 480_000;
        let id = Id([42; 32]);
        live.mix.clips[1] = Some(Arc::new(Clip::new(id, vec![[0.; 2]; length])));
        let deck = &mut live.mix.board.decks[1];
        deck.id = id;
        deck.rev = 1;
        deck.length = length;
        deck.playing = true;
    } else {
        live.mix.board.decks[1] = Default::default();
        live.mix.clips[1] = None;
    }
    Ok(())
}

// Exercise the E1 decoder, catalogue settings, session queue and render clock
// as a single path. The four paused decks share one in-memory test edit.
// No WebView, controller, audio device or user's collection is opened.
fn flx_decks(length: usize) -> Result<Arc<Desk>> {
    let base = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work")
        .join(format!("pad-{:016x}", rand::random::<u64>()));
    let desk = Desk::new(base.join("Data"), base, "flx10".to_owned())?;
    Midi::start(&desk);
    let live = desk.mode.lock().session()?.live.clone();
    wait_for_midi(&desk, 0);
    let start = (length / 2) as f64;
    let id = Id([42; 32]);
    let clip = Arc::new(Clip::new(id, vec![[0.; 2]; length]));
    {
        let mut l = live.lock();
        for side in 0..4 {
            l.mix.clips[side] = Some(clip.clone());
            let d = &mut l.mix.board.decks[side];
            d.id = id;
            d.rev = 1;
            d.length = length;
            d.pos = start;
            d.marks.bpm = 174.;
        }
    }
    Ok(desk)
}

#[test]
fn pickup_tracks_the_physical_fader_without_moving_the_mix_until_crossing() -> Result<()> {
    let desk = flx_decks(480_000)?;
    let send = |n: u8| {
        desk.midi
            .test_message(&desk, "lab-flx", vec![[0xb0, 19, n], [0xb0, 51, 0]])
    };
    desk.dispatch(json!({"cmd":"midi_pickup","mode":"catch","overrides":{"mix.cross":"instant"}}))?;
    assert_eq!(
        desk.dispatch(json!({"cmd":"midi"}))?["pickup"]["mode"],
        "catch"
    );
    let initial = desk.snapshot(false);
    assert!(
        initial["midi_targets"]
            .as_array()
            .unwrap()
            .contains(&json!("a.fader"))
    );
    assert!(
        initial["midi_targets"]
            .as_array()
            .unwrap()
            .contains(&json!("mix.master"))
    );
    let live = desk.mode.lock().session()?.live.clone();
    live.lock().mix.board.decks[0].fader = 0.5;
    send(10)?;
    send(11)?;
    let first = desk.snapshot(false);
    assert_eq!(first["midi_positions"]["a.fader"]["waiting"], true);
    assert_eq!(live.lock().mix.board.decks[0].fader, 0.5);
    send(73)?;
    assert!(wait_for_midi(&desk, 1).decks[0].fader > 0.55);
    assert_eq!(
        desk.snapshot(false)["midi_positions"]["a.fader"]["waiting"],
        false
    );
    live.lock().mix.board.decks[0].fader = 0.3;
    assert_eq!(
        desk.snapshot(false)["midi_positions"]["a.fader"]["waiting"],
        true
    );
    send(80)?;
    assert_eq!(live.lock().mix.board.decks[0].fader, 0.3);
    desk.release_hardware();
    send(1)?;
    assert_eq!(
        desk.snapshot(false)["midi_positions"]["a.fader"]["waiting"],
        true
    );
    Ok(())
}

#[test]
fn another_dj_in_the_room_makes_the_crossfader_catch_and_shows_it_waiting() -> Result<()> {
    use selecta_room::stage::{Access, Person, View};
    let desk = flx_decks(480_000)?;
    let cross = |value: f64| {
        let g = crate::midi::Gesture {
            other: None,
            target: "mix.cross".into(),
            value,
            down: true,
            bank: None,
            fine: true,
        };
        desk.midi_gesture("lab-flx", g)
    };
    let shown = || desk.snapshot(false)["midi_positions"]["mix.cross"].clone();
    let (live, status) = {
        let mode = desk.mode.lock();
        let s = mode.session()?;
        (s.live.clone(), s.status.clone())
    };
    cross(0.5)?;
    wait_for_midi(&desk, 1);
    // The room moved it away from this controller.
    live.lock().mix.board.cross = 0.66;
    let person = |role, access| Person {
        role,
        access,
        ..Default::default()
    };
    let people = |access| {
        status.lock().group = Some(View {
            people: vec![
                person(Actor::Solo, Access::Owner),
                person(Actor::Dj(2), access),
            ],
            ..Default::default()
        });
    };
    people(Access::Member);
    let waiting = shown();
    assert_eq!(waiting["waiting"], true, "{waiting}");
    assert_eq!(waiting["moving"], false, "{waiting}");
    cross(0.4)?;
    thread::sleep(std::time::Duration::from_millis(100));
    assert_eq!(live.lock().mix.board.cross, 0.66);
    assert_eq!(shown()["value"], 0.4, "the mark follows the controller");
    // A listener is not a DJ, so the DJ's own Instant applies again.
    people(Access::Listener);
    assert_eq!(shown()["waiting"], false);
    cross(0.3)?;
    assert!(wait_for_midi(&desk, 2).cross < 0.);
    Ok(())
}

/// Fast 14-bit crossfader sweeps, a move about every millisecond. The red
/// mark is drawn by the rule in `src/pickup-rules.ts`, from one snapshot. A
/// loaded computer can hold the board back for longer than pickup allows (600
/// ms). Marks count until that happens; `pickup.rs` has the strict clock.
fn fast_sweep(desk: &Arc<Desk>, mode: &str) -> Result<()> {
    use std::time::{Duration, Instant};
    desk.dispatch(json!({"cmd":"midi_pickup","mode":mode,"overrides":{}}))?;
    let live = |shot: &Value| (shot["view"]["board"]["cross"].as_f64().unwrap() + 1.) / 2.;
    let red = |shot: &Value| {
        let p = &shot["midi_positions"]["mix.cross"];
        p["moving"] != true && (p["value"].as_f64().unwrap() - live(shot)).abs() >= 1. / 127.
    };
    let path = (0..150)
        .map(|i| 0.5 + f64::from(i) / 300.)
        .chain((0..=300).map(|i| 1. - f64::from(i) / 300.))
        .chain((0..=240).map(|i| f64::from(i) / 300.));
    let mut sent: Vec<(Instant, f64)> = vec![];
    // The newest move the board has reached, and whether it fell too far back.
    let (mut reached, mut late, mut marks) = (0, false, vec![]);
    let mut look = |sent: &[(Instant, f64)]| {
        let shot = desk.snapshot(false);
        let x = live(&shot);
        let next = sent[reached..].iter().position(|s| (s.1 - x).abs() < 0.001);
        reached += next.unwrap_or(0);
        let lag = sent.get(reached + 1).map(|s| s.0.elapsed());
        late |= lag.is_some_and(|t| t >= Duration::from_millis(600));
        if !late && red(&shot) {
            marks.push((x, lag, shot["midi_positions"]["mix.cross"].clone()));
        }
    };
    for (n, value) in path.enumerate() {
        sent.push((Instant::now(), value));
        let g = crate::midi::Gesture {
            other: None,
            target: "mix.cross".into(),
            value,
            down: true,
            bank: None,
            fine: true,
        };
        desk.midi_gesture("lab-flx", g)?;
        if n % 8 == 0 {
            look(&sent);
        }
        thread::sleep(Duration::from_millis(1));
    }
    let last = sent.last().unwrap().1;
    let until = Instant::now() + Duration::from_secs(10);
    let cross = || {
        (desk
            .mode
            .lock()
            .session()
            .unwrap()
            .live
            .lock()
            .mix
            .board
            .cross
            + 1.)
            / 2.
    };
    while (f64::from(cross()) - last).abs() > 0.001 && Instant::now() < until {
        look(&sent);
        thread::sleep(Duration::from_millis(5));
    }
    assert!(marks.is_empty(), "{mode}: red marks in a sweep {marks:?}");
    assert!((f64::from(cross()) - last).abs() < 0.001, "{mode}: lost");
    assert!(!red(&desk.snapshot(false)), "{mode}: red at rest");
    // Moved on screen, back onto the path the controller just took.
    desk.dispatch(
        json!({"cmd":"control","via":"mouse","change":{"op":"cross","side":0,
        "value":-0.5,"id":Id::default(),"rev":0}}),
    )?;
    let until = Instant::now() + Duration::from_secs(10);
    let mut shot = desk.snapshot(false);
    while live(&shot) != 0.25 {
        assert!(Instant::now() < until, "{mode}: the screen move was lost");
        thread::sleep(Duration::from_millis(5));
        shot = desk.snapshot(false);
    }
    assert!(red(&shot), "{mode}: a screen move stayed hidden");
    // Reach the board again for the next sweep.
    desk.release_hardware();
    desk.dispatch(
        json!({"cmd":"control","via":"mouse","change":{"op":"cross","side":0,
        "value":0.,"id":Id::default(),"rev":0}}),
    )?;
    let until = Instant::now() + Duration::from_secs(10);
    while cross() != 0.5 && Instant::now() < until {
        thread::sleep(Duration::from_millis(5));
    }
    Ok(())
}

#[test]
fn a_fast_sweep_alone_never_shows_the_controller_mark() -> Result<()> {
    let desk = flx_decks(480_000)?;
    fast_sweep(&desk, "instant")?;
    fast_sweep(&desk, "catch")
}

#[test]
#[ignore = "bench check: a loaded computer makes the room resync mid-sweep"]
fn a_fast_sweep_in_a_room_never_shows_the_controller_mark() -> Result<()> {
    use selecta_room::stage::{Playout, Relay};
    use std::time::{Duration, Instant};
    let desk = flx_decks(480_000)?;
    let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?.with_playout(Playout::Internet);
    let invite = relay.invite();
    thread::spawn(move || relay.run(Duration::from_secs(1)));
    desk.dispatch(json!({"cmd":"join","invite":invite,"name":"Sweep","replaceDecks":null}))?;
    let until = Instant::now() + Duration::from_secs(10);
    while !desk.mode.lock().session()?.status.lock().online {
        assert!(Instant::now() < until, "the room never went live");
        thread::sleep(Duration::from_millis(10));
    }
    fast_sweep(&desk, "instant")?;
    fast_sweep(&desk, "catch")
}

fn wait_for_midi(desk: &Desk, need: u64) -> Board {
    use std::time::{Duration, Instant};
    let live = desk.mode.lock().session().unwrap().live.clone();
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if desk.audio.status.lock().running {
            let l = live.lock();
            if l.mix.seq >= need {
                assert_eq!(l.mix.seq, need, "Unexpected extra controller move");
                return l.mix.board;
            }
        }
        assert!(
            Instant::now() < deadline,
            "Waiting for move {need}: {}",
            desk.mode.lock().session().unwrap().status.lock().message
        );
        thread::sleep(Duration::from_millis(1));
    }
}

#[test]
fn flx10_master_matches_the_deck_button_on_repeated_presses() -> Result<()> {
    let desk = flx_decks(96_000)?;
    let press = |seq: u64, side: u8, note: u8| -> Result<Board> {
        let status = 0x90 + side;
        desk.midi.test_message(
            &desk,
            "lab-flx",
            vec![[status, note, 127], [status, note, 0]],
        )?;
        Ok(wait_for_midi(&desk, seq))
    };
    {
        let mode = desk.mode.lock();
        mode.session()?.live.lock().mix.board.tempo_master = Some(0);
    }
    // The first deck is already master. Selecting it must keep it selected.
    assert_eq!(press(1, 0, 92)?.tempo_master, Some(0));
    let first = press(2, 3, 88)?;
    assert!(first.decks[3].sync && first.decks[3].leader == 0);
    for (seq, side) in [1u8, 1, 2, 3, 3, 0].into_iter().enumerate() {
        let b = press(3 + seq as u64, side, 92)?;
        assert_eq!(b.tempo_master, Some(side as usize));
        assert_eq!(b.decks[3].leader, side as usize);
        assert!(b.decks[3].sync);
        assert!(
            b.decks[..4]
                .iter()
                .all(|d| !d.playing && d.starts == 0 && d.pos == 48_000.)
        );
    }
    Ok(())
}

// The window goes back from its list of memory cues on this count.
#[test]
fn a_pad_mode_button_counts_also_in_its_own_mode_but_a_pad_does_not() -> Result<()> {
    let desk = flx_decks(4_800_000)?;
    let chosen = || desk.pads.lock().chosen[0];
    let press = |channel: u8, note: u8| {
        desk.midi.test_message(
            &desk,
            "lab-flx",
            vec![[channel, note, 127], [channel, note, 0]],
        )
    };
    for n in 1..3 {
        press(0x90, 27)?;
        assert_eq!(chosen(), n);
    }
    press(0x97, 2)?;
    assert_eq!((chosen(), desk.pads.lock().flash[0]), (2, 19));
    Ok(())
}

#[test]
fn flx10_jumps_reach_the_right_playhead_once_per_hit() -> Result<()> {
    let length = 4_800_000;
    let desk = flx_decks(length)?;
    let until = |need| wait_for_midi(&desk, need);
    let start = (length / 2) as f64;
    let step = 48000. * 60. / 174.;
    let mut seq = 0;
    let mut intended = [0i32; 4];
    let verify = |b: Board, offsets: [i32; 4]| {
        for (deck, offset) in b.decks.into_iter().zip(offsets) {
            assert!(
                (deck.pos - start - step * f64::from(offset)).abs() < 0.001,
                "Wanted {offset} beats, got {} frames",
                deck.pos - start
            );
            assert!(!deck.playing && deck.starts == 0);
        }
    };
    let defaults = [
        [-1, 1, -4, 4, -16, 16, -64, 64],
        [-2, 2, -8, 8, -32, 32, -128, 128],
    ];
    for i in 0..4 {
        let channel = 0x90 + i as u8;
        for (note, beats) in [(0x5e, -4), (0x5f, 4), (0x61, -16), (0x62, 16)] {
            desk.midi.test_message(
                &desk,
                "lab-flx",
                vec![[channel, note, 127], [channel, note, 0]],
            )?;
            seq += 1;
            intended[i] += beats;
            verify(until(seq), intended);
        }
        for (page, assignments) in defaults.into_iter().enumerate() {
            for shifted in [false, true] {
                let channel = 0x97 + 2 * i as u8 + u8::from(shifted);
                for (slot, jump) in assignments.into_iter().enumerate() {
                    // Begin on an unrelated bank to catch use of a stale window state.
                    desk.bank(i, Bank::Hot, 1 - page as u8)?;
                    let note = 0x20 + (page * 8 + slot) as u8;
                    desk.midi.test_message(
                        &desk,
                        "lab-flx",
                        vec![
                            [channel, note, 127],
                            [channel, note, 127],
                            [channel, note, 27],
                            [channel - 16, note, 99],
                        ],
                    )?;
                    seq += 1;
                    intended[i] += if shifted { -jump } else { jump };
                    verify(until(seq), intended);
                    let panel = desk.feedback_panel().unwrap();
                    assert_eq!((panel.modes[i], panel.pages[i]), (2, page as u8));
                }
            }
        }
    }
    assert_eq!(intended, [0; 4]);
    // 32 presses interleaved across layers, no polling between presses.
    let mut burst = vec![];
    for slot in [1, 3, 5, 0, 2, 7, 4, 1] {
        for i in 0..4 {
            let channel = 0x97 + 2 * i + (i % 2);
            burst.extend([[channel, 0x20 + slot, 127], [channel, 0x20 + slot, 0]]);
            seq += 1;
        }
    }
    desk.midi.test_message(&desk, "lab-flx", burst)?;
    verify(until(seq), [65, -65, 65, -65]);
    println!(
        "FLX10 Beat Jump: 16 arrows, 128 individual pads and 32 interleaved hits on four decks, {seq} changes and no starts"
    );
    Ok(())
}

fn synced_platters(release: bool) -> Result<Arc<Desk>> {
    let desk = flx_decks(480_000)?;
    assignments::connect(&desk, "FLX4")?;
    desk.dispatch(json!({"cmd":"deck_setting","setting":"jog_breaks_sync","on":release}))?;
    let send = |msg| desk.midi.test_message(&desk, "lab-alt", vec![msg]);
    send([0x90, 0x5c, 127])?;
    assert_eq!(wait_for_midi(&desk, 1).tempo_master, Some(0));
    send([0x90, 0x58, 127])?;
    assert!(wait_for_midi(&desk, 2).decks[0].sync);
    send([0x91, 0x58, 127])?;
    assert!(wait_for_midi(&desk, 3).decks[1].sync);
    Ok(desk)
}

#[test]
fn flx4_rim_and_platter_follow_the_djs_jog_preference() -> Result<()> {
    use std::time::{Duration, Instant};
    for release in [false, true] {
        let desk = synced_platters(release)?;
        let send = |msg| desk.midi.test_message(&desk, "lab-alt", vec![msg]);
        // Contact alone must leave Sync engaged. A reverse turn should
        // travel exactly as far as reported, including the last packet.
        send([0x91, 0x36, 127])?;
        let profile = desk.dispatch(json!({"cmd":"midi"}))?["profile"].clone();
        assert_eq!(profile["model"], "FLX4");
        assert_eq!(profile["last"], "b.touch");
        let held = wait_for_midi(&desk, 4).decks[1];
        assert!(held.sync && held.jog.touch);
        send([0xb1, 0x22, 58])?;
        send([0xb1, 0x22, 60])?;
        let deadline = Instant::now() + Duration::from_secs(3);
        let turn = loop {
            let deck = wait_for_midi(&desk, 6).decks[1];
            if deck.jog.frames == 0 {
                break deck;
            }
            assert!(Instant::now() < deadline, "Platter did not settle");
            thread::sleep(Duration::from_millis(1));
        };
        let distance = 10. * HZ * 1.8 / desk.midi.prefs().jog.ticks as f64;
        assert!((held.pos - turn.pos - distance).abs() < 0.01);
        assert_eq!(turn.sync, !release);
        send([0x91, 0x36, 0])?;
        assert!(!wait_for_midi(&desk, 7).decks[1].jog.touch);
        send([0xb0, 0x21, 67])?;
        assert_eq!(wait_for_midi(&desk, 8).decks[0].sync, !release);
    }
    Ok(())
}

// A late Reverse release must not cancel our obligation to release the wheel.
#[test]
fn flx10_releases_the_wheel_even_if_reverse_was_released_first() -> Result<()> {
    for layer_change in [false, true] {
        let desk = flx_decks(480_000)?;
        let send = |msg| desk.midi.test_message(&desk, "lab-flx", vec![msg]);
        send([0x90, 0x0b, 127])?;
        send([0x90, 0x0b, 0])?;
        assert!(wait_for_midi(&desk, 1).decks[0].playing);
        send([0x90, 0x15, 127])?;
        assert!(wait_for_midi(&desk, 2).decks[0].jog.reverse);
        send([0x90, 0x36, 127])?;
        assert!(wait_for_midi(&desk, 3).decks[0].jog.touch);
        send([0x90, 0x15, 0])?;
        let held = wait_for_midi(&desk, 4).decks[0];
        assert!(held.jog.touch && !held.jog.reverse && !held.sounding());
        if layer_change {
            send([0x90, 0x3c, 0])?;
            send([0x92, 0x3c, 127])?;
        } else {
            desk.release_hardware();
        }
        let released = wait_for_midi(&desk, 5).decks[0];
        assert!(!released.jog.moving() && released.sounding());
        assert_eq!(released.starts, held.starts);
    }
    Ok(())
}

// E1 F13/F14: Beat FX CH SELECT 94 10-16, BEAT FX SELECT 94 20-2D,
// LEVEL/DEPTH B4 02/22 and ON/OFF 94 47 reach the board through the
// FLX10 decoder. No mic is assigned here, so the mic position must refuse.
#[test]
fn flx10_beat_fx_selectors_and_depth_reach_the_board() -> Result<()> {
    use std::time::{Duration, Instant};
    let desk = flx_decks(96_000)?;
    let live = desk.mode.lock().session()?.live.clone();
    let send = |msgs: Vec<[u8; 3]>| desk.midi.test_message(&desk, "lab-flx", msgs);
    let until = |what: &str, ok: &dyn Fn(&selecta_engine::beat_fx::BeatFx) -> bool| {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if ok(&live.lock().mix.board.beat_fx) {
                return;
            }
            assert!(Instant::now() < deadline, "Waiting for {what}");
            thread::sleep(Duration::from_millis(1));
        }
    };
    // Each rotary position is its own note. Leaving one sends 00.
    let mut last = 0x14;
    for (n, target) in [
        (0x16, SAMPLER),
        (0x10, 0),
        (0x11, 1),
        (0x12, 2),
        (0x13, 3),
        (0x14, DECKS),
    ] {
        send(vec![[0x94, last, 0], [0x94, n, 0x7f]])?;
        until(&format!("target {target}"), &|fx| fx.target == target);
        last = n;
    }
    send(vec![[0x94, 0x47, 0x7f], [0x94, 0x47, 0]])?;
    until("on", &|fx| fx.on);
    let err = send(vec![[0x94, last, 0], [0x94, 0x15, 0x7f]]).unwrap_err();
    assert!(err.to_string().contains("Assign a mic"), "{err}");
    until("mic refusal turns the send off", &|fx| {
        !fx.on && fx.target == DECKS
    });
    let mut last = 0x20;
    for n in (0x20..=0x2d).rev() {
        send(vec![[0x94, last, 0], [0x94, n, 0x7f]])?;
        until(&format!("effect {n:x}"), &|fx| fx.effect == n - 0x20);
        last = n;
    }
    for raw in [0u16, 4223, 16383] {
        send(vec![
            [0xb4, 0x02, (raw >> 7) as u8],
            [0xb4, 0x22, (raw & 127) as u8],
        ])?;
        until(&format!("depth {raw}"), &|fx| {
            (fx.depth - raw as f32 / 16383.).abs() < 1e-4
        });
    }
    Ok(())
}

#[test]
fn flx10_each_sound_color_button_toggles_on_then_off() -> Result<()> {
    let desk = flx_decks(96_000)?;
    let mut seq = 0;
    assert_eq!(wait_for_midi(&desk, seq).fx, ColorFx::Off);
    for (note, index) in [2, 3, 4, 5, 6, 1].into_iter().enumerate() {
        for expected in [ColorFx::ALL[index], ColorFx::Off] {
            desk.midi.test_message(
                &desk,
                "lab-flx",
                vec![[0x96, note as u8, 127], [0x96, note as u8, 0]],
            )?;
            seq += 1;
            assert_eq!(wait_for_midi(&desk, seq).fx, expected);
        }
    }
    Ok(())
}

/// Run `work` elsewhere, so a blocked controller fails the test and not the run.
fn promptly(desk: &Arc<Desk>, what: &str, work: impl FnOnce(&Desk) -> Result<()> + Send + 'static) {
    let (tx, rx) = crossbeam_channel::bounded(1);
    let desk = desk.clone();
    thread::spawn(move || tx.send(work(&desk)));
    rx.recv_timeout(std::time::Duration::from_secs(30))
        .unwrap_or_else(|_| panic!("{what} waited for the disk"))
        .unwrap();
}

/// Thirty seconds of generated drums at 174 BPM, without any tags.
pub(in crate::desk) fn drums(path: &Path) -> Entry {
    drums_with_seed(path, 1)
}
fn drums_with_seed(path: &Path, mut seed: u32) -> Entry {
    let frames = 30 * RATE;
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + frames * 4).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x02\0");
    wav.extend(RATE.to_le_bytes());
    wav.extend((RATE * 4).to_le_bytes());
    wav.extend(b"\x04\0\x10\0data");
    wav.extend((frames * 4).to_le_bytes());
    let step = beat(174.);
    for n in 0..frames {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let noise = f64::from(seed >> 16) / 32768. - 1.;
        let at = f64::from(n) - 14_400.;
        let since = |every: f64| (at % every) / HZ;
        let hit = match (at / step).floor() as i64 % 4 {
            _ if at < 0. => 0.,
            0 => (314. * since(step)).sin() * (-14. * since(step)).exp() * 0.8,
            2 => 0.,
            _ => noise * (-22. * since(step)).exp() * 0.5,
        };
        let hat = if at < 0. {
            0.
        } else {
            noise * (-90. * since(step / 2.)).exp() * 0.12
        };
        let sample = ((hit + hat) * 32767.) as i16;
        wav.extend([sample; 2].into_iter().flat_map(i16::to_le_bytes));
    }
    fs::write(path, wav).unwrap();
    scan(path).unwrap()
}
