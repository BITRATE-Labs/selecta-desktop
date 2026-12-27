//! MIDI Learn, control checks, a measured turn and Diagnostics open while music
//! plays. Nothing the controller sends meanwhile reaches the mix, and nothing
//! jumps when it comes back. Simulated FLX10 bytes, no hardware ports.
use super::*;
use std::time::{Duration, Instant};

const LENGTH: usize = 1_440_000;
/// Largest step between two samples of the test tone. A gap, a repeated block
/// or a jump in level is far larger.
const STEP: f32 = 0.01;

fn playing() -> Result<Arc<Desk>> {
    let desk = flx_decks(LENGTH)?;
    let tone = (0..LENGTH)
        .map(|n| [(n as f32 * std::f32::consts::TAU * 200. / 48000.).sin() * 0.2; 2])
        .collect();
    live(&desk).lock().mix.clips[0] = Some(Arc::new(Clip::new(Id([42; 32]), tone)));
    send(&desk, &[[0x90, 11, 127], [0x90, 11, 0]])?;
    assert!(wait_for_midi(&desk, 1).decks[0].playing);
    Ok(desk)
}
fn live(desk: &Desk) -> Arc<LiveMutex> {
    desk.mode.lock().session().unwrap().live.clone()
}
fn send(desk: &Desk, packets: &[[u8; 3]]) -> Result<()> {
    desk.midi.test_message(desk, "lab-flx", packets.to_vec())
}
/// Choose the simulated desk's microphone, muted.
fn choose_mic(desk: &Arc<Desk>) -> Result<()> {
    desk.dispatch(json!({"cmd": "audio", "choice":
        {"main": "", "phones": "", "pair": 0, "microphone": "Test microphone"}}))?;
    Ok(())
}
/// On leaves the controller's thread, because a device may have to open.
fn mic_opens(desk: &Desk) {
    let until = Instant::now() + Duration::from_secs(10);
    while desk.audio.local.lock().mic == 0 {
        assert!(Instant::now() < until, "the mic never opened");
        thread::sleep(Duration::from_millis(5));
    }
}
fn learn(desk: &Desk, action: &str) -> Result<Value> {
    desk.midi.binding(desk, &json!({"action": action}))
}
/// Requests the mix has taken once anything late had time to arrive.
fn settled(desk: &Desk) -> u64 {
    thread::sleep(Duration::from_millis(120));
    live(desk).lock().mix.seq
}
fn axis(status: u8, number: u8, value: u8) -> [[u8; 3]; 2] {
    [[status, number, value], [status, number + 32, 0]]
}
fn fader(desk: &Desk, value: u8) -> Result<()> {
    send(desk, &axis(0xb0, 19, value))
}
fn waiting(desk: &Desk, key: &str) -> bool {
    desk.snapshot(false)["midi_positions"][key]["waiting"] == true
}
/// Every note, control and pitch message, in an order that also changes layers.
fn flood(desk: &Desk) -> Result<()> {
    let mut all = vec![];
    for status in (0x80..=0x9f).chain(0xb0..=0xbf).chain(0xe0..=0xef) {
        for n in 0..128 {
            all.extend([127, 30, 0].map(|v| [status, n, v]));
        }
    }
    all.chunks(1024).try_for_each(|part| send(desk, part))
}
/// What a controller can change, without the moving playheads.
fn state(desk: &Desk) -> Value {
    let live = live(desk);
    let live = live.lock();
    let b = &live.mix.board;
    let decks: Vec<_> = b
        .decks
        .iter()
        .map(|d| {
            json!([
                d.playing, d.starts, d.fader, d.trim, d.high, d.mid, d.low, d.color, d.pitch,
                d.range, d.sync, d.lock, d.assign
            ])
        })
        .collect();
    json!([
        decks,
        b.cross,
        b.master,
        b.beat_fx.effect,
        b.beat_fx.target,
        live.mix.phones,
        *desk.audio.local.lock()
    ])
}

type Tool = (&'static str, fn(&Arc<Desk>, bool) -> Result<()>);
const TOOLS: [Tool; 4] = [
    ("learn", |d, on| {
        learn(d, if on { "open" } else { "close" }).map(|_| ())
    }),
    ("check", |d, on| {
        d.dispatch(json!({"cmd": "midi_check", "action": if on { "start" } else { "stop" }}))
            .map(|_| ())
    }),
    ("turn", |d, on| {
        d.dispatch(json!({"cmd": "calibrate", "action": if on { "start" } else { "cancel" }}))
            .map(|_| ())
    }),
    ("diagnostics", |d, on| {
        d.diagnostics(&json!({"action": if on { "listen" } else { "stop" }}), None)
            .map(|_| ())
    }),
];

/// Keep at least 100 ms after the last move, even on a slow machine. The
/// time it took to send the MIDI packets need not fill the half-second sample.
fn finish_sample(live: &LiveMutex) {
    let frames = || {
        let live = live.lock();
        let recorder = live.recorder.as_ref().expect("the recording keeps going");
        assert!(!recorder.failed, "the recorder stopped accepting frames");
        recorder.accepted_frames()
    };
    let target = (frames() + 4_800).max(24_001);
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        let recorded = frames();
        if recorded >= target {
            return;
        }
        assert!(
            Instant::now() < until,
            "recorded {recorded} of {target} frames"
        );
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn every_controller_tool_leaves_a_live_mix_and_its_recording_alone() -> Result<()> {
    let desk = playing()?;
    let name = desk.dispatch(json!({"cmd": "start", "wav": true, "replay": true}))?;
    desk.audio.status.lock().choice.microphone = "Mic".into();
    desk.audio.local.lock().mic = 1;
    let before = state(&desk);
    let seq = settled(&desk);
    for (tool, set) in TOOLS {
        set(&desk, true).with_context(|| format!("{tool} while playing"))?;
        flood(&desk)?;
        // The flood ends on the switch's other places. Only off gets through.
        assert_eq!(desk.audio.local.lock().mic, 0, "{tool}");
        desk.audio.local.lock().mic = 1;
        assert_eq!(state(&desk), before, "{tool}");
        // The DJ still has the mix, by mouse, keyboard or agent.
        let refused =
            desk.dispatch(json!({"cmd": "midi_options", "settings": {"remaining": true}}));
        assert_eq!(refused.is_err(), matches!(tool, "check" | "diagnostics"));
        let d = live(&desk).lock().mix.board.decks[1];
        desk.dispatch(json!({"cmd": "control", "change":
            {"op": "seek", "side": 1, "value": 4800., "id": d.id, "rev": d.rev}}))
            .with_context(|| format!("{tool}: a screen move"))?;
        set(&desk, false)?;
    }
    assert_eq!(
        settled(&desk),
        seq + 4,
        "only the four screen moves arrived"
    );
    assert_eq!(state(&desk), before);
    let live = live(&desk);
    assert!(live.lock().recorder.is_some(), "the recording keeps going");
    let from = live.lock().mix.board.decks[0].pos;
    finish_sample(&live);
    assert!(live.lock().mix.board.decks[0].pos > from, "still playing");

    // The recorded master is one unbroken tone.
    let folder = desk.take_dir(name.as_str().unwrap())?;
    desk.finish()?;
    let bytes = fs::read(folder.join("master.wav"))?;
    let data = bytes.windows(4).position(|w| w == b"data").unwrap() + 8;
    let left: Vec<f32> = bytes[data..]
        .as_chunks::<8>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes(c[..4].try_into().unwrap()))
        .collect();
    assert!(left.len() > 24_000, "{} frames", left.len());
    assert!(left.iter().any(|x| x.abs() > 0.05), "silent recording");
    let step = left
        .windows(2)
        .map(|w| (w[1] - w[0]).abs())
        .fold(0., f32::max);
    assert!(step < STEP, "the sound jumped by {step}");
    println!("{} unbroken frames, largest step {step}", left.len());
    Ok(())
}

#[test]
fn the_mic_switch_turns_the_mic_off_while_mapping_and_never_on() -> Result<()> {
    let desk = playing()?;
    choose_mic(&desk)?;
    for (tool, set) in TOOLS {
        send(&desk, &[[0x96, 107, 127]])?;
        mic_opens(&desk);
        set(&desk, true)?;
        send(&desk, &[[0x96, 107, 0], [0x96, 106, 127]])?;
        assert_eq!(desk.audio.local.lock().mic, 0, "{tool}: off");
        send(&desk, &[[0x96, 106, 0], [0x96, 107, 127]])?;
        thread::sleep(Duration::from_millis(100));
        assert_eq!(desk.audio.local.lock().mic, 0, "{tool}: on");
        send(&desk, &[[0x96, 107, 0], [0x96, 106, 127]])?;
        set(&desk, false)?;
        assert_eq!(desk.audio.local.lock().mic, 0, "{tool}: after");
        send(&desk, &[[0x96, 106, 0]])?;
    }
    Ok(())
}

#[test]
fn a_mic_button_and_a_held_talk_let_go_when_mapping_opens() -> Result<()> {
    let desk = playing()?;
    choose_mic(&desk)?;
    // A spare controller's buttons, learned as Audience mic and Talk.
    for (target, number) in [("mix.micbutton", 60), ("mix.talk", 61)] {
        learn(&desk, "open")?;
        let ticket = learn(&desk, "status")?["session"]["ticket"].clone();
        desk.midi.binding(
            &desk,
            &json!({"action": "select", "target": target, "ticket": ticket}),
        )?;
        let press = |v: u8| {
            desk.midi
                .test_message(&desk, "lab-spare", vec![[0x9f, number, v]])
        };
        press(127)?;
        press(0)?;
        let ticket = learn(&desk, "status")?["session"]["ticket"].clone();
        desk.midi
            .binding(&desk, &json!({"action": "assign", "ticket": ticket}))?;
        learn(&desk, "close")?;
    }
    let press = |n: u8, v: u8| {
        desk.midi
            .test_message(&desk, "lab-spare", vec![[0x9f, n, v]])
    };
    let talking = || desk.dispatch(json!({"cmd": "voice_key"})).unwrap()["pad"][0] == true;
    press(60, 127)?;
    press(60, 0)?;
    mic_opens(&desk);
    press(61, 127)?;
    assert!(talking());
    learn(&desk, "open")?;
    assert!(!talking(), "Talk stayed held");
    press(60, 127)?;
    press(60, 0)?;
    assert_eq!(desk.audio.local.lock().mic, 0, "off");
    press(60, 127)?;
    press(60, 0)?;
    thread::sleep(Duration::from_millis(100));
    assert_eq!(desk.audio.local.lock().mic, 0, "never on");
    learn(&desk, "close")?;
    Ok(())
}

#[test]
fn a_switch_moved_while_mapping_is_named_and_not_applied() -> Result<()> {
    let desk = playing()?;
    let told = || std::mem::take(&mut *desk.error.lock()).contains("changed switches");
    // Channel 2 to A, line on channel 1, mic on, and both Beat FX selectors.
    let assign = |n| [0x91, n, 127];
    desk.audio.status.lock().choice.microphone = "Mic".into();
    for packet in [
        assign(22),
        [0x90, 86, 127],
        [0x96, 107, 127],
        [0x94, 35, 127],
        [0x94, 17, 127],
    ] {
        let before = state(&desk);
        learn(&desk, "open")?;
        send(&desk, &[packet])?;
        learn(&desk, "close")?;
        assert!(told(), "{packet:?}");
        assert_eq!(state(&desk), before);
    }
    assert_eq!(settled(&desk), 1);
    // Moved there and back, the desk and the controller agree.
    send(&desk, &[assign(22)])?;
    assert_eq!(wait_for_midi(&desk, 2).decks[1].assign, -1);
    learn(&desk, "open")?;
    send(&desk, &[assign(29), assign(22)])?;
    learn(&desk, "close")?;
    assert!(!told());
    Ok(())
}

#[test]
fn moved_faders_catch_once_after_mapping_and_untouched_ones_carry_on() -> Result<()> {
    let desk = playing()?;
    fader(&desk, 100)?;
    send(&desk, &axis(0xb0, 15, 80))?;
    let b = wait_for_midi(&desk, 3);
    let (level, low) = (b.decks[0].fader, b.decks[0].low);
    learn(&desk, "open")?;
    fader(&desk, 60)?;
    fader(&desk, 20)?;
    learn(&desk, "close")?;
    fader(&desk, 21)?;
    assert!(waiting(&desk, "a.fader"));
    assert_eq!(settled(&desk), 3);
    // The equalizer nobody touched answers its first small move.
    send(&desk, &axis(0xb0, 15, 82))?;
    let now = wait_for_midi(&desk, 4).decks[0];
    assert!(now.low > low && now.fader == level);
    // Up to the place on screen, then it has the fader again, both ways.
    for n in [40, 80, 97] {
        fader(&desk, n)?;
    }
    assert_eq!(settled(&desk), 4);
    fader(&desk, 101)?;
    assert!((wait_for_midi(&desk, 5).decks[0].fader - level).abs() < 0.02);
    assert!(!waiting(&desk, "a.fader"));
    fader(&desk, 70)?;
    assert!(wait_for_midi(&desk, 6).decks[0].fader < 0.6);

    // With nothing playing a moved fader works at once, as set up.
    send(&desk, &[[0x90, 11, 127], [0x90, 11, 0]])?;
    assert!(!wait_for_midi(&desk, 7).decks[0].playing);
    learn(&desk, "open")?;
    fader(&desk, 10)?;
    learn(&desk, "close")?;
    fader(&desk, 11)?;
    assert!(wait_for_midi(&desk, 8).decks[0].fader < 0.1);
    Ok(())
}

#[test]
fn buttons_and_a_wheel_held_across_mapping_do_nothing_until_let_go() -> Result<()> {
    let desk = playing()?;
    let touch = |on: u8| send(&desk, &[[0x90, 54, on]]);
    let wheel = || send(&desk, &[[0xb0, 34, 70], [0xb0, 34, 75]]);
    touch(127)?;
    assert!(wait_for_midi(&desk, 2).decks[0].jog.touch);
    // Opening lets go of the record, so the music plays on.
    learn(&desk, "open")?;
    let d = wait_for_midi(&desk, 3).decks[0];
    assert!(!d.jog.touch && d.playing);
    wheel()?;
    send(&desk, &[[0x90, 11, 127]])?;
    learn(&desk, "close")?;
    wheel()?;
    send(&desk, &[[0x90, 11, 127], [0x90, 11, 0]])?;
    touch(0)?;
    assert_eq!(settled(&desk), 3, "a held control reached the mix");
    assert!(live(&desk).lock().mix.board.decks[0].playing);
    // Both work again from the next press.
    touch(127)?;
    assert!(wait_for_midi(&desk, 4).decks[0].jog.touch);
    wheel()?;
    wait_for_midi(&desk, 6);
    touch(0)?;
    wait_for_midi(&desk, 7);
    send(&desk, &[[0x90, 11, 127], [0x90, 11, 0]])?;
    assert!(!wait_for_midi(&desk, 8).decks[0].playing);
    Ok(())
}

#[test]
fn a_waiting_fader_pulled_to_zero_does_not_cue_a_playing_deck() -> Result<()> {
    let desk = playing()?;
    desk.dispatch(json!({"cmd": "midi_options", "settings": {"fader_start": true}}))?;
    fader(&desk, 100)?;
    wait_for_midi(&desk, 2);
    learn(&desk, "open")?;
    fader(&desk, 30)?;
    learn(&desk, "close")?;
    // The start and cue notes may come before or after the fader's position.
    send(&desk, &[[0x90, 82, 127], [0x90, 82, 0]])?;
    fader(&desk, 0)?;
    send(&desk, &[[0x90, 82, 127], [0x90, 82, 0]])?;
    send(&desk, &[[0x90, 93, 127], [0x90, 93, 0]])?;
    assert_eq!(settled(&desk), 2);
    assert!(live(&desk).lock().mix.board.decks[0].playing);
    // Caught again, Fader Start works as before.
    for n in [50, 90, 101, 40, 0] {
        fader(&desk, n)?;
    }
    settled(&desk);
    send(&desk, &[[0x90, 82, 127], [0x90, 82, 0]])?;
    let until = Instant::now() + Duration::from_secs(3);
    while live(&desk).lock().mix.board.decks[0].playing {
        assert!(Instant::now() < until, "Fader Start stayed off");
        thread::sleep(Duration::from_millis(5));
    }
    Ok(())
}

#[test]
fn unplugging_while_mapping_teaches_nothing_and_moves_nothing() -> Result<()> {
    let desk = playing()?;
    fader(&desk, 100)?;
    let level = wait_for_midi(&desk, 2).decks[0].fader;
    let ticket = |v: &Value| v["session"]["ticket"].clone();
    let select = |from: Value| {
        desk.midi.binding(
            &desk,
            &json!({"action": "select", "target": "b.fader", "ticket": from}),
        )
    };
    select(ticket(&learn(&desk, "open")?))?;
    desk.midi.reset_input(&desk);
    let lost = learn(&desk, "status")?;
    assert_eq!(lost["session"]["listening"], false, "mapping stays open");
    // Listening again before it is back. Its position report is not a choice.
    select(ticket(&lost))?;
    desk.midi.test_replug();
    fader(&desk, 20)?;
    send(&desk, &axis(0xb0, 15, 9))?;
    let session = || Ok::<_, anyhow::Error>(learn(&desk, "status")?["session"].clone());
    assert!(session()?["candidate"].is_null());
    thread::sleep(Duration::from_millis(120));
    fader(&desk, 22)?;
    assert_eq!(session()?["candidate"]["conflict"], "a.fader");
    learn(&desk, "close")?;
    fader(&desk, 23)?;
    assert_eq!(settled(&desk), 2);
    let d = live(&desk).lock().mix.board.decks[0];
    assert!(d.playing && d.fader == level && waiting(&desk, "a.fader"));
    Ok(())
}

#[test]
fn losing_a_spare_leaves_the_microphone_and_layers_alone() -> Result<()> {
    let desk = playing()?;
    desk.audio.status.lock().choice.microphone = "Mic".into();
    desk.audio.local.lock().mic = 1;
    send(&desk, &[[0x92, 60, 127]])?;
    let layers = desk.pads.lock().layer;
    assert!(layers[2]);
    learn(&desk, "open")?;
    desk.midi.lost_spares(&desk, &["lab-spare".into()]);
    assert_eq!(learn(&desk, "status")?["session"]["listening"], false);
    learn(&desk, "close")?;
    assert_eq!(desk.audio.local.lock().mic, 1);
    assert_eq!(desk.pads.lock().layer, layers);
    // The controller itself takes its mic switch with it, as before.
    desk.midi.reset_input(&desk);
    assert_eq!(desk.audio.local.lock().mic, 0);
    Ok(())
}

#[test]
fn a_controller_screen_that_stops_gives_the_controller_back() -> Result<()> {
    let desk = playing()?;
    fader(&desk, 100)?;
    wait_for_midi(&desk, 2);
    for (tool, set) in TOOLS {
        set(&desk, true)?;
        fader(&desk, 20)?;
        thread::sleep(Duration::from_millis(80));
        assert!(desk.midi.aside(), "{tool} ended early");
        desk.midi.test_quiet();
        let until = Instant::now() + Duration::from_secs(3);
        while desk.midi.aside() {
            assert!(Instant::now() < until, "{tool} kept the controller");
            thread::sleep(Duration::from_millis(5));
        }
        fader(&desk, 21)?;
        assert!(waiting(&desk, "a.fader"), "{tool}");
    }
    assert!(learn(&desk, "status")?["session"].is_null());
    assert_eq!(settled(&desk), 2);
    Ok(())
}

#[test]
fn mapping_in_a_room_leaves_every_deck_playing() -> Result<()> {
    use selecta_room::stage::{Access, Person, View};
    let desk = playing()?;
    let live = live(&desk);
    let person = |role| Person {
        role,
        access: Access::Member,
        ..Default::default()
    };
    desk.mode.lock().session()?.status.lock().group = Some(View {
        people: vec![person(Actor::Solo), person(Actor::Dj(2))],
        ..Default::default()
    });
    {
        let decks = &mut live.lock().mix.board.decks;
        decks[1].playing = true;
        decks[1].owner = Some(Actor::Dj(2));
    }
    let booth = desk.audio.local.lock().booth;
    let before = state(&desk);
    learn(&desk, "open")?;
    flood(&desk)?;
    learn(&desk, "close")?;
    // Headphones and booth wait too, though only this DJ hears them.
    send(&desk, &axis(0xb6, 9, 1))?;
    assert_eq!(desk.audio.local.lock().booth, booth);
    assert_eq!(settled(&desk), 1);
    assert_eq!(state(&desk), before);
    Ok(())
}

#[test]
fn mapping_works_in_a_review_and_a_review_silences_the_microphone() -> Result<()> {
    let desk = playing()?;
    let name = desk.dispatch(json!({"cmd": "start", "wav": true, "replay": true}))?;
    thread::sleep(Duration::from_millis(200));
    send(&desk, &[[0x90, 11, 127], [0x90, 11, 0]])?;
    wait_for_midi(&desk, 2);
    desk.finish()?;
    desk.audio.status.lock().choice.microphone = "Mic".into();
    desk.audio.local.lock().mic = 1;
    desk.dispatch(json!({"cmd": "review", "key": name}))?;
    assert_eq!(desk.audio.local.lock().mic, 0);
    for (tool, set) in TOOLS {
        set(&desk, true).with_context(|| format!("{tool} in a review"))?;
        flood(&desk)?;
        set(&desk, false)?;
    }
    assert!(desk.mode.lock().review().is_ok(), "the review stays open");
    Ok(())
}
