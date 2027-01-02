//! Map physical gestures to the exact same checked session requests as the UI.
//! No paths, headphone controls or controller preferences travel over a room.
use super::*;
use crate::midi;
mod holds;
mod local;
mod pads;
mod panel;
#[cfg(test)]
mod start_tests;
use std::time::{Duration, Instant};
const PREVIEW: u8 = 1;
const TOUCH: u8 = 2;
const REVERSE: u8 = 16;
const MOTION: u8 = TOUCH | REVERSE;
const PAD_FX: u8 = 4;
const PIANO: u8 = 8;

/// The controller's Beat FX channel selector: decks, master, mic, sampler.
fn beat_target(x: f64) -> f64 {
    if x == 4. {
        DECKS as f64
    } else if x == 5. {
        MIC as f64
    } else if x == 6. {
        SAMPLER as f64
    } else {
        x
    }
}

// The FLX4 has one Smart CFX button. Shift steps through real effects,
// while a normal press always allows an immediate return to dry sound.
fn smart_cfx(current: ColorFx, last: ColorFx, cycle: bool) -> ColorFx {
    if cycle {
        let effects = &ColorFx::ALL[1..];
        return effects[usize::from(current.index()) % effects.len()];
    }
    match (current, last) {
        (ColorFx::Off, ColorFx::Off) => ColorFx::Filter,
        (ColorFx::Off, last) => last,
        _ => ColorFx::Off,
    }
}

#[test]
fn flx4_smart_cfx_can_bypass_and_restore_every_effect() {
    use ColorFx::{Filter, Noise, Off};
    assert_eq!(smart_cfx(Off, Off, false), Filter);
    assert_eq!(smart_cfx(Off, Off, true), Filter);
    for &fx in &ColorFx::ALL[1..] {
        assert_eq!(smart_cfx(fx, Filter, false), Off);
        assert_eq!(smart_cfx(Off, fx, false), fx);
        let next = smart_cfx(fx, Off, true);
        assert_ne!(next, Off);
        assert_eq!(next.index(), if fx == Noise { 1 } else { fx.index() + 1 });
    }
}

fn next_tempo_range(current: f64) -> f64 {
    [6., 10., 16., 100.]
        .into_iter()
        .find(|r| *r > current)
        .unwrap_or(6.)
}
#[test]
fn hardware_range_cycle_includes_wide_and_skips_the_onscreen_extra() {
    assert_eq!(
        [6., 10., 16., 100.].map(next_tempo_range),
        [10., 16., 100., 6.]
    );
    assert_eq!(next_tempo_range(12.), 16.);
}

#[test]
fn talk_is_let_go_while_the_desk_is_busy() {
    let (_root, desk) = super::agent::tests::desk("talk");
    let talk = |desk: &Desk, down| {
        let g = Gesture {
            other: None,
            target: "mix.talk".into(),
            value: 0.,
            down,
            bank: None,
            fine: false,
        };
        desk.midi_gesture("lab-flx", g).unwrap();
    };
    talk(&desk, true);
    // As while a recording starts on a sleeping drive.
    let busy = desk.mode.lock();
    let (tx, rx) = crossbeam_channel::bounded(1);
    let other = desk.clone();
    std::thread::spawn(move || {
        let held = other.dispatch(json!({"cmd": "voice_key"})).unwrap();
        talk(&other, false);
        let _ = tx.send((held, other.dispatch(json!({"cmd": "voice_key"})).unwrap()));
    });
    let (held, after) = rx
        .recv_timeout(Duration::from_secs(10))
        .expect("Talk waited for the desk");
    drop(busy);
    assert_eq!(held["pad"], json!([true, 1]));
    assert_eq!(after["pad"], json!([false, 1]));
}

#[test]
fn the_controller_button_turns_quantize_off_and_on_with_its_light() {
    let (_root, desk) = super::agent::tests::desk("quantize");
    for on in [false, true] {
        let g = Gesture {
            other: None,
            target: "b.quantize".into(),
            value: 1.,
            down: true,
            bank: None,
            fine: false,
        };
        desk.midi_gesture("lab-flx", g).unwrap();
        let mut want = [true; DECKS];
        want[1] = on;
        let shown = desk.feedback_panel().unwrap().quant;
        assert_eq!((shown, desk.preferences.get().quantize()), (want, want));
    }
}

#[test]
fn a_silent_start_waits_until_the_controller_fader_reaches_zero() {
    let (_root, desk) = super::agent::tests::desk("catch");
    desk.dispatch(json!({"cmd":"deck_setting","setting":"smart_load","on":true}))
        .unwrap();
    desk.midi.test_ports();
    let ids: Vec<Id> = desk.lib.entries.read().keys().copied().collect();
    let deck = || desk.mode.lock().session().unwrap().planned().decks[0];
    let select = |id: Id, smart: bool, mute: bool| {
        // The deck can already hold this track: wait for the new load, on
        // the deck itself, not only in the plan.
        let before = deck().rev;
        desk.dispatch(json!({"cmd": "control", "via": "mouse", "catch": mute,
            "change": {"op": "select", "side": 0, "id": id, "mute_on_load": mute,
                "smart_before": smart.then(|| deck().rev)}}))?;
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            let d = desk.mode.lock().session()?.live.lock().mix.board.decks[0];
            if d.id == id && d.rev != before && d.ready() {
                break;
            }
            assert!(Instant::now() < until, "deck A never loaded");
            std::thread::sleep(Duration::from_millis(5));
        }
        anyhow::Ok(())
    };
    let load = |id, mute| select(id, mute, mute);
    let ui = |op: &str, value: f64| {
        let d = deck();
        desk.dispatch(json!({"cmd": "control", "via": "keyboard",
            "change": {"op": op, "side": 0, "value": value, "id": d.id, "rev": d.rev}}))
            .unwrap();
    };
    let midi = |value: f64| {
        let target = "a.fader".into();
        let g = Gesture {
            other: None,
            target,
            value,
            down: true,
            bank: None,
            fine: false,
        };
        desk.midi_gesture("lab-flx", g).unwrap();
    };
    let waiting = || {
        let mut r = json!({});
        let board = desk.mode.lock().session().unwrap().planned();
        desk.midi
            .telemetry(&mut r, &board, &LocalControls::default());
        r["midi_positions"]["a.fader"]["waiting"] == true
    };
    let mode = |m: &str| {
        let choice = json!({"mode": m, "overrides": {}});
        desk.midi.configure_pickup(&choice).unwrap();
    };
    // Requests reach the planned board in order. Once a trim sent after them
    // is there, every fader move before it has landed or was held back.
    let trims = std::cell::Cell::new(1.);
    let fader = |want: f32| {
        trims.set(if trims.get() == 1. { 0.5 } else { 1. });
        ui("trim", trims.get());
        let until = Instant::now() + Duration::from_secs(10);
        while f64::from(deck().trim) != trims.get() {
            assert!(Instant::now() < until, "the trim did not land");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(deck().fader, want);
    };
    load(ids[0], false).unwrap();
    ui("fader", 0.8);
    fader(0.8);
    midi(0.8);
    for m in ["instant", "catch"] {
        mode(m);
        // (1) Explicit requests to load muted can still close the fader.
        load(ids[usize::from(m == "instant")], true).unwrap();
        fader(0.);
        // (2) In either pickup mode the controller waits for zero.
        midi(0.7);
        midi(0.3);
        fader(0.);
        assert!(waiting(), "{m}");
        midi(0.);
        assert!(!waiting(), "{m}");
        midi(0.25);
        fader(0.25);
    }
    // (3) Keyboard or mouse applies at once and ends the catch.
    mode("instant");
    load(ids[0], true).unwrap();
    midi(0.6);
    ui("fader", 0.4);
    fader(0.4);
    assert!(!waiting());
    midi(0.9);
    fader(0.9);
    // (4) An audible deck is never zeroed and arms nothing.
    let transport = |op: &str, on: bool| {
        ui(op, 0.);
        let until = Instant::now() + Duration::from_secs(2);
        while deck().playing != on {
            assert!(Instant::now() < until, "{op} did not land");
            std::thread::sleep(Duration::from_millis(5));
        }
    };
    // Loop a beat: these short tracks could otherwise end and stop first.
    ui("loop", 0.25);
    transport("play", true);
    assert!(load(ids[1], true).is_err());
    fader(0.9);
    midi(0.5);
    fader(0.5);
    transport("pause", false);
    // (5) Another load, an eject or a disconnect ends the catch.
    load(ids[1], true).unwrap();
    load(ids[0], false).unwrap();
    midi(0.7);
    fader(0.7);
    load(ids[1], true).unwrap();
    desk.release_hardware();
    midi(0.6);
    fader(0.6);
    load(ids[0], true).unwrap();
    assert!(waiting());
    ui("unload", 1.);
    assert!(!waiting());
    // (6) A controller fader already resting at zero is caught at once.
    load(ids[1], false).unwrap();
    midi(0.);
    load(ids[0], true).unwrap();
    assert!(!waiting());
    midi(0.3);
    fader(0.3);
    // (7) An ordinary Smart Load starts paused and does not arm pickup.
    select(ids[1], true, false).unwrap();
    fader(0.3);
    assert!(!waiting());
    // After an automatic start the engine has closed the fader in the
    // same AlignPoint command. Exercise the successful command callback.
    let d = deck();
    ui("fader", 0.);
    fader(0.);
    let mut start = Change::new(0, Op::AlignPoint, 0.).on(&d);
    start.mute_on_load = true;
    desk.smart_load(&json!({"catch":true}), || desk.pickup_noted(&start));
    midi(0.5);
    fader(0.);
    assert!(waiting());
}

#[test]
fn transport_cue_can_request_one_snap_for_its_track_and_leave_monitor_cue_alone() {
    let (_root, desk) = super::agent::tests::desk("snap");
    desk.midi.test_ports();
    let id = *desk.lib.entries.read().keys().next().unwrap();
    desk.dispatch(json!({"cmd":"control","change":{"op":"select","side":0,"id":id}}))
        .unwrap();
    let deck = || desk.mode.lock().session().unwrap().planned().decks[0];
    let wait = |want: &dyn Fn() -> bool| {
        let end = Instant::now() + Duration::from_secs(10);
        while !want() {
            assert!(Instant::now() < end);
            std::thread::sleep(Duration::from_millis(5));
        }
    };
    wait(&|| deck().id == id && desk.prepared(0).is_ok());
    let gesture = |name: &str, down: bool| {
        desk.midi_gesture(
            "lab",
            Gesture {
                other: None,
                target: format!("a.{name}"),
                down,
                value: u8::from(down) as f64,
                bank: None,
                fine: false,
            },
        )
        .unwrap();
    };
    let choose = |on: bool| {
        desk.dispatch(json!({"cmd":"deck_setting","setting":"snap_cue","on":on}))
            .unwrap();
    };
    assert!(!desk.preferences.get().snap_cue);
    gesture("hold", true);
    wait(&|| deck().holding);
    choose(true);
    gesture("hold", false);
    wait(&|| !deck().holding);
    assert!(desk.midi.drain(true).is_empty());
    gesture("hold", true);
    choose(false);
    gesture("hold", false);
    let nav = desk.midi.drain(true);
    assert_eq!(nav.len(), 1);
    assert_eq!(nav[0].op, "smart_snap");
    assert_eq!(nav[0].track, Some((id, deck().rev)));
    assert!(!deck().holding && !deck().playing);
    choose(true);
    gesture("cue", true);
    assert!(desk.midi.drain(true).is_empty());
    wait(&|| {
        desk.mode
            .lock()
            .session()
            .unwrap()
            .live
            .lock()
            .mix
            .phones
            .cue[0]
    });
}

#[test]
fn a_listeners_press_waits_for_the_window_and_a_knob_does_not() {
    use selecta_room::stage::{Access, Person, View};
    let (_root, desk) = super::agent::tests::desk("listener");
    desk.midi.test_ports();
    let id = *desk.lib.entries.read().keys().next().unwrap();
    let deck = || desk.mode.lock().session().unwrap().planned().decks[0];
    let until = |what: &str, ok: &dyn Fn() -> bool| {
        let end = Instant::now() + Duration::from_secs(10);
        while !ok() {
            assert!(Instant::now() < end, "{what}");
            std::thread::sleep(Duration::from_millis(5));
        }
    };
    desk.dispatch(json!({"cmd":"control","change":{"op":"select","side":0,"id":id}}))
        .unwrap();
    until("never loaded", &|| {
        deck().id == id && desk.prepared(0).is_ok()
    });
    let (live, status) = {
        let mode = desk.mode.lock();
        let s = mode.session().unwrap();
        (s.live.clone(), s.status.clone())
    };
    let room = |access, open| {
        let mut view = View {
            people: vec![Person {
                role: Actor::Solo,
                access,
                ..Default::default()
            }],
            ..Default::default()
        };
        view.settings.open_control = open;
        status.lock().group = Some(view);
    };
    let midi_on = |target: &str, value: f64, down: bool| {
        let g = Gesture {
            other: None,
            target: target.into(),
            value,
            down,
            bank: None,
            fine: false,
        };
        desk.midi_gesture("lab-flx", g).unwrap();
        desk.snapshot(true)["press"].clone()
    };
    let midi = |name: &str, value, down| midi_on(&format!("a.{name}"), value, down);
    // A move still on its way to the mixer brings the old owner back.
    let owner = |who| {
        until("the owner stayed", &|| {
            live.lock().mix.board.decks[0].owner = who;
            deck().owner == who
        });
    };
    owner(None);
    room(Access::Listener, false);
    let press = midi("play", 1., true);
    assert_eq!((&press["op"], &press["id"]), (&json!("play"), &json!(id)));
    assert_eq!(desk.snapshot(true)["press"], Value::Null, "It comes once");
    assert_eq!(midi("hold", 1., true)["op"], "cue_on");
    assert_eq!(midi("hold", 0., false), Value::Null);
    assert_eq!(midi("pad3", 1., true)["side"], 0);
    // Knobs, faders and wheels, also those that move the track.
    for (name, value) in [
        ("high", 0.2),
        ("fader", 0.4),
        ("scan", 3.),
        ("beatwheel", 1.),
    ] {
        assert_eq!(midi(name, value, true), Value::Null, "{name}");
    }
    assert!(!deck().playing && !deck().holding);
    // Slip reverse on a stopped deck: nothing to do, and no complaint.
    room(Access::Owner, true);
    midi("reverse", 1., true);
    midi("reverse", 0., false);
    let trim = json!({"op":"trim","side":0,"id":id,"rev":deck().rev,"value":0.5});
    desk.dispatch(json!({"cmd":"control","change":trim}))
        .unwrap();
    until("the trim did not land", &|| deck().trim == 0.5);
    assert_eq!(status.lock().notice, 0);
    room(Access::Listener, false);
    // Asking to join gives no right to a deck that another DJ holds.
    owner(Some(Actor::Dj(2)));
    assert_eq!(midi("play", 1., true), Value::Null);
    // A copy only reads that deck. The free deck beside it takes the copy.
    assert_eq!(midi_on("b.copydeck", 1., true)["op"], "copy_deck");
    // A sampler pad without a sample plays nothing.
    desk.dispatch(json!({"cmd":"bank","side":0,"bank":"sampler","page":0}))
        .unwrap();
    assert_eq!(midi("pad3", 1., true), Value::Null);
    room(Access::Listener, true);
    assert_eq!(midi("play", 1., true)["op"], "play");
    owner(None);
    // The window sends the same press once the room has made them a DJ.
    room(Access::Member, false);
    let press = json!({"op":"play","side":0,"id":id,"rev":deck().rev});
    desk.dispatch(json!({"cmd":"control","change":press}))
        .unwrap();
    assert_eq!(desk.snapshot(true)["press"], Value::Null);
    until("never played", &|| deck().playing);
}

thread_local! {
    // Set only while this thread submits a smart double-click load.
    static SMART: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[test]
fn an_unconfirmed_audio_switch_waits_for_decks_and_inputs() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let desk = Desk::new(
        dir.path().join("Data"),
        dir.path().into(),
        "audio-switch".into(),
    )?;
    let mode = desk.mode.lock();
    let s = mode.session()?;
    let check = |strict| desk.interruptible(s, strict).is_ok();
    assert!(check(true) && check(false));
    s.live.lock().mix.board.decks[1].playing = true;
    assert!(!check(true) && !check(false));
    // Nothing is cut when the output has already stopped.
    desk.audio.status.lock().running = false;
    assert!(check(true) && check(false));
    desk.audio.status.lock().running = true;
    s.live.lock().mix.board.decks[1].playing = false;
    // An automatic recording carries on. One the DJ started is asked about.
    for automatic in [true, false] {
        s.live.lock().recorder = Some(Recorder::prepare_session(
            desk.take_dir(if automatic {
                "take-1000-aaaa"
            } else {
                "take-1001-aaaa"
            })?,
            true,
            false,
            Actor::Solo,
            automatic,
        )?);
        assert_eq!((check(true), check(false)), (automatic, true));
    }
    s.live.lock().recorder = None;
    // A switch is only heard here. Another DJ's playing deck still counts.
    s.status.lock().role = Actor::Host;
    assert!(check(true) && check(false));
    s.status.lock().role = Actor::Solo;
    desk.audio.status.lock().choice.microphone = "Mic".into();
    assert!(check(true));
    desk.audio.local.lock().mic = 1;
    assert!(!check(true) && !check(false));
    Ok(())
}

fn local_monitor(name: &str, i: usize, x: f64) -> Option<Monitor> {
    match name {
        "cue" => Some(Monitor::Cue { side: i }),
        "mastercue" => Some(Monitor::Master),
        "samplecue" => Some(Monitor::Sample),
        "blend" => Some(Monitor::Blend { value: x as f32 }),
        "phones" => Some(Monitor::Level { value: x as f32 }),
        _ => None,
    }
}

impl Desk {
    pub(super) fn smart_load<T>(&self, v: &Value, f: impl FnOnce() -> T) -> T {
        SMART.set(v["catch"] == true);
        let out = f();
        SMART.set(false);
        out
    }
    /// The load already closed the fader. Keep the controller fader from
    /// reopening it until it is at zero or the deck is moved on screen.
    pub(super) fn pickup_noted(&self, m: &Change) {
        match m.op {
            // Only a free or silent deck passes these checks before queueing.
            Op::Select => {
                let smart = m.empty_only || m.smart_before.is_some();
                self.midi
                    .catch_at_zero(m.side, SMART.replace(false) && smart)
            }
            // The matched start closes the fader, including on shared loads.
            Op::AlignPoint if m.mute_on_load && SMART.replace(false) => {
                self.midi.catch_at_zero(m.side, true)
            }
            Op::Fader if m.value == 0. && SMART.replace(false) => {
                self.midi.catch_at_zero(m.side, true)
            }
            Op::Unload => self.midi.catch_at_zero(m.side, false),
            Op::ResetPitch | Op::TempoLock => self.midi.tempo_returned(m.side),
            Op::Fader if m.input != InputSource::Midi => self.midi.catch_at_zero(m.side, false),
            _ => {}
        }
    }
    pub fn midi_gesture(&self, port: &str, g: Gesture) -> Result<()> {
        changes::asked(|| input::from(InputSource::Midi, || self.perform_midi(port, g)))
    }
    // Never turn a Snap release into Cue-off or strand a Cue that started
    // before the preference changed. Shift and monitor Cue have other routes.
    fn handled_snap_cue(&self, i: usize, d: &Deck, down: bool) -> bool {
        if !down {
            return self.pads.lock().owners[i] & PREVIEW == 0;
        }
        if !self.preferences.get().snap_cue {
            return false;
        }
        if d.ready() {
            self.midi.snap(i, d);
        }
        true
    }
    fn toggle_color_effect(&self, which: &str, current: ColorFx) -> Result<()> {
        let fx = match which {
            "filter" => ColorFx::Filter,
            "space" => ColorFx::Space,
            "dub" => ColorFx::DubEcho,
            "crush" => ColorFx::Crush,
            "pitch" => ColorFx::Pitch,
            "noise" => ColorFx::Noise,
            "off" => ColorFx::Off,
            _ => bail!("Unknown channel effect"),
        };
        let selected = if fx == current { ColorFx::Off } else { fx };
        self.control(Change::new(0, Op::SelectFx, f64::from(selected.index())))
    }

    fn turn_wheel(&self, i: usize, d: &Deck, name: &str, x: f64) -> Result<()> {
        if name == "bend" && d.jog.touch {
            self.control(Change::new(i, Op::LetGo, 0.).on(d))?;
        }
        let platter = !d.playing || (name == "wheel" && d.jog.touch);
        let jog = self.midi.prefs().jog;
        let turn = self.pads.lock().turn_filters[i].motion(Instant::now(), jog, platter, x);
        let Some((distance, glide)) = turn else {
            return Ok(());
        };
        let mut m = Change::new(i, Op::Wheel, distance).on(d);
        m.glide = Some(glide);
        self.control(m)
    }

    fn perform_midi(&self, port: &str, g: Gesture) -> Result<()> {
        let (side, name) = g.target.split_once('.').context("Unknown control")?;
        if side == "visuals" {
            if name == "hit-black" {
                self.visuals.hold_black(g.down);
            } else if g.down {
                self.visual_action(name)?;
            }
            return Ok(());
        }
        let i = if side == "mix" {
            0
        } else {
            midi::deck_side(side).context("Unknown MIDI channel")?
        };
        let x = g.value;
        // Before the desk's lock: letting go of Talk must not wait for it.
        match name {
            "talk" => {
                self.voice_keys.talk(g.down);
                return Ok(());
            }
            "voicemute" => {
                self.voice_keys.mute();
                return Ok(());
            }
            _ => (),
        }
        let board = {
            let mode = self.mode.lock();
            let Ok(s) = mode.session() else { return Ok(()) };
            self.midi.follow_room(&s.status.lock());
            if let Some(action) = local_monitor(name, i, x) {
                return self.midi_monitor(s, port, &g, action);
            }
            s.planned()
        };
        let d = board.decks[i];
        if name == "hold" && self.handled_snap_cue(i, &d, g.down) {
            return Ok(());
        }
        if !self.midi_axis(port, &g, name, i, &board) {
            return Ok(());
        }
        if let Some(which) = name.strip_prefix("fx") {
            return self.toggle_color_effect(which, board.fx);
        }
        if let Some(kind) = name.strip_prefix("bank") {
            return self.midi_bank(i, kind);
        }
        if let Some(num) = name
            .strip_prefix("padhold")
            .or_else(|| name.strip_prefix("pad"))
            .or_else(|| name.strip_prefix("shiftpad"))
        {
            return self.midi_pad(i, &d, &g, name, num);
        }
        let center = if g.fine {
            midi::flx10::bipolar(x)
        } else {
            midi::bipolar(x)
        };
        let lead = board
            .tempo_master
            .filter(|&n| n != i)
            .or_else(|| (0..DECKS).find(|&n| n != i && board.decks[n].ready()))
            .unwrap_or(i ^ 1);
        let (op, v) = match name {
            "pageflip" => {
                let (bank, page) = {
                    let p = self.pads.lock();
                    (p.banks[i], p.pages[i])
                };
                return self.bank(i, bank, page ^ 1);
            }
            "swap" => {
                self.midi.navigate("swap", i, 0);
                return Ok(());
            }
            "nudgeback" => (Op::Nudge, -0.04),
            "nudgeahead" => (Op::Nudge, 0.04),
            "routeleft" => (Op::Assign, -1.),
            "routethru" => (Op::Assign, 0.),
            "routeright" => (Op::Assign, 1.),
            "center" => (Op::Cross, 0.),
            "page" => {
                let (mode, page) = g.bank.context("No page")?;
                return self.bank(i, Bank::from_mode(mode)?, page);
            }
            "shift" => {
                self.pads.lock().shift[i] = g.down;
                return Ok(());
            }
            "dual" => {
                ensure!(
                    g.other.is_none_or(|j| i < 4 && j == i ^ 2),
                    "Dual needs decks 1 and 3 or decks 2 and 4 on this side"
                );
                return self.dual(i);
            }
            "copydeck" => {
                let other = g.other.unwrap_or(i ^ 1);
                ensure!(other != i, "Choose two different decks to copy");
                ensure!(board.decks[other].ready(), "Load the opposite deck first");
                let mut change = Change::new(other, Op::CopyDeck, 0.)
                    .on(&board.decks[other])
                    .paired(&d);
                if i != other ^ 1 {
                    change.destination = Some(i);
                }
                return self.control(change);
            }
            "elapsed" | "remaining" => {
                self.pads.lock().time[i] = Some(name == "remaining");
                return Ok(());
            }
            "vinyl" => {
                {
                    let mut p = self.pads.lock();
                    p.bend_only[i] = !p.bend_only[i]
                }
                if d.jog.touch {
                    return self.control(Change::new(i, Op::LetGo, 0.).on(&d));
                }
                return Ok(());
            }
            "touch" if self.pads.lock().bend_only[i] => return Ok(()),
            "micbutton" => return self.midi_mic_button(),
            "browse" | "browsepress" | "browsepush" | "zoom" | "view" | "backview" | "fullview"
            | "load" | "prevpane" | "nextpane" | "guidance" => {
                self.midi.navigate(name, i, x as i32);
                return Ok(());
            }
            "quantize" => {
                let on = !self.pads.lock().quant[i];
                self.quantize(i, on);
                return Ok(());
            }
            "input" | "line" | "michigh" | "miclow" | "mic" | "booth" => {
                return self.midi_local(name, i, x, center);
            }
            "parteq" => (Op::TogglePartEq, 0.),
            "drums" | "vocal" | "inst" | "splitdrums" | "splitvocal" | "splitinst"
            | "senddrums" | "sendvocal" | "sendinst" | "solodrums" | "solovocal" | "soloinst" => {
                let bit = if name.ends_with("drums") {
                    parts::DRUMS
                } else if name.ends_with("vocal") {
                    parts::VOCAL
                } else {
                    parts::INST
                };
                let op = if name.starts_with("split") {
                    Op::Split
                } else if name.starts_with("send") {
                    Op::ToggleFxPart
                } else if name.starts_with("solo") {
                    Op::SoloFxPart
                } else {
                    Op::TogglePart
                };
                (op, bit as f64)
            }
            "faderplay" | "fadersync" | "fadercue" => {
                if !self.midi.prefs().fader_start || self.midi.fader_waits(i, &board) {
                    return Ok(());
                }
                match name {
                    "faderplay" if d.playing && !d.holding => return Ok(()),
                    "faderplay" => (Op::Play, 0.),
                    "fadersync" => (
                        Op::Sync,
                        if d.follows(i) {
                            (d.leader + 2) as f64
                        } else {
                            1.
                        },
                    ),
                    _ => (Op::ReturnCue, 0.),
                }
            }
            "repeatleft" | "repeatright" => {
                let by = if name == "repeatleft" { -4. } else { 4. };
                return self.handle_repeat(i, &d, by, g.down);
            }
            "memory" => return self.remember_beat(i, d.id, d.rev),
            "prev" | "next" | "prevhot" | "nexthot" => {
                return self.adjacent_cue(i, name.starts_with("next"), name.ends_with("hot"));
            }
            "markcue" | "markdrop" => {
                // Capture the current audio position at the gesture, not on
                // the next WebView refresh. Never write the source audio.
                let shown = self.mode.lock().session()?.live.lock().mix.board.decks[i];
                ensure!(
                    shown.ready() && shown.id == d.id && shown.rev == d.rev,
                    "Check the selected edit before setting a mark"
                );
                let mut marks = d.marks;
                // The deck's Cue can be a called memory cue.
                if let Ok(saved) = self.lib.loadable(d.id) {
                    marks.cue = saved.marks.cue;
                }
                let pos = shown.pos.min(shown.length.saturating_sub(1) as f64).max(0.);
                if name == "markcue" {
                    marks.cue = pos
                } else {
                    marks.drop = pos
                }
                return self
                    .mark_soon(&serde_json::json!({"side":i,"id":d.id,"rev":d.rev,"marks":marks,"cueSet":name == "markcue"}));
            }
            "play" => (
                if d.playing && !d.holding || self.starting(i, &d) {
                    Op::Pause
                } else {
                    Op::Play
                },
                0.,
            ),
            "hold" => (
                if !g.down {
                    Op::CueOff
                } else if d.playing && !d.holding {
                    Op::ReturnCue
                } else {
                    Op::CueOn
                },
                0.,
            ),
            "start" => (Op::Seek, 0.),
            "needle" if !d.ready() => return Ok(()),
            "needle" => (Op::Seek, x * (d.length - 1) as f64),
            "return" => (Op::Seek, d.marks.cue),
            "drop" => (Op::Seek, d.marks.drop),
            "reset" => (Op::TempoLock, u8::from(!d.tempo_locked(i)) as f64),
            "range" => (Op::Range, next_tempo_range(d.range)),
            // The same selection as clicking Master on the desk. A second
            // press must not promote a different (possibly silent) deck.
            "syncmaster" => (Op::TempoMaster, 1.),
            "sync" | "realign" => (
                Op::Sync,
                if name == "sync" && d.sync && !d.loose {
                    0.
                } else if d.follows(i) {
                    (d.leader + 2) as f64
                } else {
                    1.
                },
            ),
            "lock" => (Op::Lock, if d.lock { 0. } else { 1. }),
            "keysync" => (
                Op::Transpose,
                self.match_key(&board, i, if d.follows(i) { d.leader } else { lead })?,
            ),
            "keyreset" => (Op::Transpose, 0.),
            "loop" => (Op::ToggleLoop, 4.),
            "four" => (Op::ToggleLoop, 1.),
            "eight" => (Op::ToggleLoop, 2.),
            "loopin" => (Op::LoopIn, 0.),
            "loopout" => (Op::LoopOut, 0.),
            "half" => (Op::ResizeLoop, 0.5),
            "double" => (Op::ResizeLoop, 2.),
            "back" => (Op::Jump, -8.),
            "ahead" => (Op::Jump, 8.),
            "left4" => (Op::BeatJump, -4.),
            "right4" => (Op::BeatJump, 4.),
            "left16" => (Op::BeatJump, -16.),
            "right16" => (Op::BeatJump, 16.),
            "touch" => {
                self.pads.lock().turn_filters[i] = Default::default();
                (Op::Touch, if g.down { 1. } else { 0. })
            }
            "wheel" | "bend" => return self.turn_wheel(i, &d, name, x),
            "scan" => (
                Op::Seek,
                (d.pos + x * beat(d.marks.bpm) * 0.125).clamp(0., (d.length as f64 - 1.).max(0.)),
            ),
            "beatwheel" => (Op::BeatJump, x),
            "slip" => (Op::Slip, if d.jog.slip { 0. } else { 1. }),
            // Nothing turns around on a stopped or held record.
            "reverse" if g.down && (!d.playing || d.jog.touch) => return Ok(()),
            "reverse" => (Op::Reverse, if g.down { 1. } else { 0. }),
            // An FLX10 position dump includes pitch for all four layers.
            // An empty deck has no transport to change.
            "pitch" if !d.ready() => return Ok(()),
            "pitch" => (Op::Pitch, center * d.range),
            "trim" => (Op::Trim, 1. + center),
            "low" => (Op::Low, 1. + center),
            "mid" => (Op::Mid, 1. + center),
            "high" => (Op::High, 1. + center),
            "color" => (Op::Color, center),
            "fader" => (Op::Fader, x),
            "cross" => (Op::Cross, center),
            "master" => (Op::Master, x * 1.5),
            "samplelevel" => (Op::SampleLevel, x),
            "assign" => (Op::Assign, x),
            "miclevel" => return self.audio.local_control(name, i, x * 1.5),
            // The hardware switch is informational on Windows. The two
            // Smart Fader keys are available for intentional MIDI Learn.
            "mobilemono" | "smartfader" | "shiftsmartfader" => return Ok(()),
            "beatcycle" => {
                let count = selecta_engine::beat_fx::NAMES.len() as f64;
                let next = (f64::from(board.beat_fx.effect) + x).rem_euclid(count);
                (Op::BeatSelect, next)
            }
            "colortoggle" | "colorcycle" => {
                let last = self.pads.lock().last_color_fx;
                let next = smart_cfx(board.fx, last, name == "colorcycle");
                self.control(Change::new(0, Op::SelectFx, f64::from(next.index())))?;
                self.pads.lock().last_color_fx = if next == ColorFx::Off { board.fx } else { next };
                return Ok(());
            }
            "beatselect" => (Op::BeatSelect, x),
            "beattarget" => {
                let blocked = x == 5. && !self.audio.mic_enabled();
                self.pads.lock().beat_blocked = blocked;
                if blocked {
                    if board.beat_fx.on {
                        self.control(Change::new(0, Op::BeatOn, 0.))?;
                    }
                    bail!("Assign a mic in Audio before sending it to Beat FX")
                }
                (
                    Op::BeatTarget,
                    g.other.map_or_else(|| beat_target(x), |deck| deck as f64),
                )
            }
            "beattoggle" => {
                ensure!(
                    !self.pads.lock().beat_blocked,
                    "Select a deck, master or sampler for Beat FX"
                );
                (Op::BeatToggle, 0.)
            }
            "beatdepth" => (Op::BeatDepth, x),
            "beatplus" => (Op::BeatStep, 1.),
            "beatminus" => (Op::BeatStep, -1.),
            _ => bail!("Unrecognized MIDI binding"),
        };
        let mut m = Change::new(i, op, v).on(&d);
        if op == Op::Split {
            let other = g.other.unwrap_or(i ^ 2);
            ensure!(
                other != i,
                "Assign a second deck on this side to split parts"
            );
            m = m.paired(&board.decks[other]);
            if other != i ^ 2 {
                m.destination = Some(other);
            }
        }
        self.control(m)?;
        match name {
            "touch" => self.owned_hold(i, TOUCH, g.down),
            "reverse" => self.owned_hold(i, REVERSE, g.down),
            "hold" => self.owned_hold(i, PREVIEW, g.down),
            _ => (),
        }
        Ok(())
    }
}
