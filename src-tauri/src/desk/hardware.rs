//! Map physical gestures to the exact same checked session requests as the UI.
//! No paths, headphone controls or controller preferences travel over a room.
use super::*;
use crate::midi::{
    self,
    feedback::{self, Panel},
};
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
fn a_smart_double_click_load_starts_silent_until_the_controller_fader_reaches_zero() {
    let (_root, desk) = super::agent::tests::desk("catch");
    desk.midi.test_ports();
    let ids: Vec<Id> = desk.lib.entries.read().keys().copied().collect();
    let deck = || desk.mode.lock().session().unwrap().planned().decks[0];
    let load = |id: Id, smart: bool| {
        // The deck can already hold this track: wait for the new load, on
        // the deck itself, not only in the plan.
        let before = deck().rev;
        desk.dispatch(json!({"cmd": "control", "via": "mouse", "catch": smart,
            "change": {"op": "select", "side": 0, "id": id, "mute_on_load": smart,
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
    let ui = |op: &str, value: f64| {
        let d = deck();
        desk.dispatch(json!({"cmd": "control", "via": "keyboard",
            "change": {"op": op, "side": 0, "value": value, "id": d.id, "rev": d.rev}}))
            .unwrap();
    };
    let midi = |value: f64| {
        let target = "a.fader".into();
        let g = Gesture {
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
        // (1) The load itself closes the fader.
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
    // (7) A shared-library smart load arms the catch with its own fader commit.
    let d = deck();
    desk.dispatch(json!({"cmd": "control", "via": "mouse", "catch": true,
        "change": {"op": "fader", "side": 0, "value": 0., "id": d.id, "rev": d.rev}}))
        .unwrap();
    fader(0.);
    midi(0.5);
    fader(0.);
    assert!(waiting());
}

thread_local! {
    // Set only while this thread submits a smart double-click load.
    static SMART: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn silent(live: &Live) -> bool {
    let idle =
        |b: &Board| b.decks.iter().all(|d| !d.playing && !d.jog.moving()) && b.sampler.mask == 0;
    idle(&live.mix.board) && idle(&live.mix.forecast().2)
}

#[test]
fn an_unconfirmed_audio_switch_waits_for_decks_rooms_and_inputs() -> Result<()> {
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
    // Settings asks about sound only. A popup or Always also protects a room.
    s.status.lock().role = Actor::Host;
    assert!(!check(true) && check(false));
    s.status.lock().role = Actor::Solo;
    desk.audio.status.lock().choice.microphone = "Mic".into();
    assert!(check(true));
    desk.audio.local.lock().mic = 1;
    assert!(!check(true) && !check(false));
    Ok(())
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
            // A shared-library smart load closes the fader with its own commit.
            Op::Fader if m.value == 0. && SMART.replace(false) => {
                self.midi.catch_at_zero(m.side, true)
            }
            Op::Unload => self.midi.catch_at_zero(m.side, false),
            Op::Fader if m.input != InputSource::Midi => self.midi.catch_at_zero(m.side, false),
            _ => {}
        }
    }
    pub(super) fn dual(&self, i: usize) -> Result<()> {
        ensure!(i < 4, "Dual control requires a hardware deck");
        let l = i & 1;
        let owners = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let board = s.planned();
            let (me, shared) = {
                let status = s.status.lock();
                (status.role, status.shared_control())
            };
            let mut p = self.pads.lock();
            if !p.dual[l] {
                for n in [l, l + 2] {
                    let d = board.decks[n];
                    ensure!(
                        !self.audio.input_enabled(n) || self.audio.local.lock().input[n] != 1,
                        "Switch deck {} to a computer input first",
                        n + 1
                    );
                    ensure!(
                        d.ready(),
                        "Load decks {} and {} for dual control",
                        l + 1,
                        l + 3
                    );
                    ensure!(
                        shared || d.owner.is_none() || d.owner == Some(me),
                        "Your friend owns deck {}",
                        n + 1
                    );
                    p.links[n] = (d.id, d.rev);
                }
            }
            let mut owners = [0; DECKS];
            for n in [l, l + 2] {
                p.repeats[n] = None;
                owners[n] = std::mem::take(&mut p.owners[n]);
            }
            p.dual[l] = !p.dual[l];
            owners
        };
        self.release_holds(owners);
        Ok(())
    }

    /// Repeat only the held four-beat command, never a pending play/load.
    /// Late timer ticks are discarded instead of catching up in a burst.
    pub fn repeat_jumps(&self, now: Instant) {
        let due = {
            let mut p = self.pads.lock();
            if p.repeats.iter().all(Option::is_none) {
                return;
            }
            let mut due = [None; DECKS];
            for (i, slot) in p.repeats.iter_mut().enumerate() {
                let Some(repeat) = slot else { continue };
                if now >= repeat.until
                    || now.saturating_duration_since(repeat.next) > Duration::from_millis(300)
                {
                    *slot = None;
                } else if now >= repeat.next {
                    due[i] = Some(repeat.change);
                    repeat.next = now + Duration::from_millis(168);
                }
            }
            due
        };
        for m in due.into_iter().flatten() {
            let valid = {
                let mode = self.mode.lock();
                mode.session().is_ok_and(|s| {
                    let board = s.planned();
                    let d = board.decks[m.side];
                    let limit = d.pos + m.value * beat(d.marks.bpm);
                    d.ready()
                        && (d.id, d.rev) == (m.id, m.rev)
                        && (0.0..d.length as f64).contains(&limit)
                        && s.status.lock().online
                })
            };
            if !valid || self.control(m).is_err() {
                self.pads.lock().repeats[m.side] = None;
            }
        }
    }
    pub fn jump_pages(&self) -> [[i16; 8]; 2] {
        self.data.lock().catalog.jumps()
    }
    /// Whether a jump from the controller would be heard now.
    pub(crate) fn on_air(&self) -> bool {
        let mode = self.mode.lock();
        mode.session().is_ok_and(|s| {
            self.audio.input_live() || s.status.lock().with_djs() || !silent(&s.live.lock())
        })
    }
    /// An audio switch nobody confirmed must not cut sound. `strict` also
    /// protects a room or a recording the DJ started. An automatic one carries
    /// on through a switch. An output that already stopped loses nothing.
    pub(super) fn interruptible(&self, s: &Session, strict: bool) -> Result<()> {
        if !self.audio.status.lock().running {
            return Ok(());
        }
        let solo = s.status.lock().role == Actor::Solo;
        let input = self.audio.input_live();
        let live = s.live.lock();
        // The interface looks for this sentence to ask the DJ.
        ensure!(
            !input
                && silent(&live)
                && (!strict || (solo && live.recorder.as_ref().is_none_or(|r| r.automatic))),
            "Something started playing or recording. Audio unchanged."
        );
        Ok(())
    }
    pub(crate) fn external_channels(&self) -> [bool; DECKS] {
        let local = self.audio.local.lock();
        std::array::from_fn(|i| i < 4 && local.input[i] == 1)
    }
    pub fn feedback_panel(&self) -> Option<Panel> {
        let mut external = self.external_channels();
        if let Some(panel) = self.midi.test_lights(&mut external) {
            return Some(panel);
        }
        let (b, h, level) = {
            let mode = self.mode.lock();
            let session = mode.session().ok()?;
            let mut live = session.live.lock();
            (
                live.mix.board,
                live.mix.phones,
                std::mem::take(&mut live.mix.pre_fader),
            )
        };
        let key = {
            let entries = self.lib.entries.read();
            b.decks.map(|d| {
                entries
                    .get(&d.id)
                    .map(|e| feedback::key(&e.key))
                    .unwrap_or(0)
            })
        };
        let (cue_bits, linked, jumps) = {
            let data = self.data.lock();
            let linked = std::array::from_fn(|i| {
                data.links.iter().any(|pair| {
                    (0..2).any(|k| {
                        b.decks[i].ready()
                            && b.decks[i].id == pair.ids[k]
                            && b.decks[i].marks == pair.marks[k]
                            && b.decks.iter().enumerate().any(|(j, d)| {
                                i != j
                                    && d.ready()
                                    && d.id == pair.ids[k ^ 1]
                                    && d.marks == pair.marks[k ^ 1]
                            })
                    })
                })
            });
            let bits = b.decks.map(|d| {
                if !d.ready() {
                    0
                } else {
                    (0..16).fold(0u16, |bits, n| {
                        bits | (u16::from(data.catalog.point(d.id, n).is_some()) << n)
                    })
                }
            });
            (bits, linked, data.catalog.jumps())
        };
        let p = self.pads.lock();
        Some(Panel {
            board: b,
            phones: h,
            level,
            external,
            key,
            cue_bits,
            modes: p.banks.map(Bank::code),
            pages: p.pages,
            flash: p.flash,
            jumps,
            shift: p.shift,
            quant: p.quant,
            lead: b.tempo_master,
            camelot: !p.classic,
            key_step: 0,
            linked,
            bend_only: p.bend_only,
            time: p.time,
        })
    }
    fn owned_hold(&self, i: usize, mask: u8, down: bool) {
        let mut p = self.pads.lock();
        let paired = i < 4 && p.dual[i & 1] && mask & (PREVIEW | MOTION) != 0;
        for j in [i, i ^ 2] {
            if j == i || paired {
                if down {
                    p.owners[j] |= mask
                } else {
                    p.owners[j] &= !mask
                }
            }
        }
    }
    /// The controller is gone.
    pub fn release_hardware(&self) {
        self.midi.clear_positions();
        // A missing controller cannot send the OFF edge of the mic switch.
        self.audio.mic_off();
        self.let_go();
        let mut p = self.pads.lock();
        p.layer = [false; DECKS];
        p.dual = [false; 2];
    }
    /// End everything the controller holds down.
    pub(crate) fn let_go(&self) {
        self.voice_keys.talk(false);
        let owners = {
            let mut p = self.pads.lock();
            p.repeats = [None; DECKS];
            p.layer_key = [false; 2];
            p.shift = [false; DECKS];
            std::mem::take(&mut p.owners)
        };
        self.release_holds(owners)
    }
    fn release_holds(&self, owners: [u8; DECKS]) {
        let mode = self.mode.lock();
        let Ok(s) = mode.session() else { return };
        let board = s.planned();
        for (i, bits) in owners.into_iter().enumerate() {
            let d = &board.decks[i];
            if !d.ready() {
                continue;
            }
            for (flag, op) in [
                (PREVIEW, Op::CueOff),
                (MOTION, Op::LetGo),
                (PAD_FX, Op::PadFx),
                (PIANO, Op::Keyboard),
            ] {
                if bits & flag != 0 {
                    let _ = s.request(Change::new(i, op, 0.).on(d));
                }
            }
        }
    }
    fn match_key(&self, board: &Board, i: usize, other: usize) -> Result<f64> {
        ensure!(
            i != other && board.decks[other].ready(),
            "Choose a loaded tempo source first"
        );
        let entries = self.lib.entries.read();
        let code = |side: usize| {
            entries
                .get(&board.decks[side].id)
                .map(|e| feedback::key(&e.key))
                .unwrap_or(0)
        };
        let (from, to) = (code(i), code(other));
        ensure!(from > 0 && to > 0, "Enter keys for both edits first");
        // Major and relative minor share a circle position. Move by the
        // shortest signed interval to the other deck's current position.
        let delta = ((to - 1) / 2) as i8 + board.decks[other].semitones() - ((from - 1) / 2) as i8;
        Ok(((delta + 6).rem_euclid(12) - 6) as f64)
    }
    /// Where the desk has a switch or selector that stays where it is put, in
    /// the controller's own numbers. None if moving it to `x` does nothing.
    pub(crate) fn switch(&self, target: &str, x: f64) -> Option<f64> {
        let (side, name) = target.split_once('.')?;
        let i = midi::deck_side(side).unwrap_or(0);
        let board = self.mode.lock().session().ok()?.planned();
        let local = *self.audio.local.lock();
        Some(match name {
            "mic" if x == 0. || self.audio.mic_enabled() => f64::from(local.mic),
            "input" => f64::from(local.input[i]),
            "line" => f64::from(u8::from(local.line[i])),
            "assign" => f64::from(board.decks[i].assign),
            "beatselect" => f64::from(board.beat_fx.effect),
            // The same place on the selector, whatever the desk calls it.
            "beattarget" if beat_target(x) == board.beat_fx.target as f64 => x,
            "beattarget" => f64::NAN,
            _ => return None,
        })
    }
    pub fn midi_gesture(&self, port: &str, g: Gesture) -> Result<()> {
        let hit = self.activity.enabled().then(|| (g.target.clone(), g.down));
        let result = input::from(InputSource::Midi, || self.perform_midi(port, g));
        if result.is_ok()
            && let Some((target, down)) = hit
        {
            self.activity.note(&target, InputSource::Midi, down);
        }
        result
    }
    fn perform_midi(&self, port: &str, g: Gesture) -> Result<()> {
        let (side, name) = g.target.split_once('.').context("Unknown control")?;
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
            let local = match name {
                "cue" => Some(Monitor::Cue { side: i }),
                "mastercue" => Some(Monitor::Master),
                "samplecue" => Some(Monitor::Sample),
                "blend" => Some(Monitor::Blend { value: x as f32 }),
                "phones" => Some(Monitor::Level { value: x as f32 }),
                _ => None,
            };
            if let Some(action) = local {
                let mut live = s.live.lock();
                let phones = &mut live.mix.phones;
                let level = match name {
                    "phones" => Some(phones.level),
                    "blend" => Some(phones.blend),
                    _ => None,
                };
                if let Some(target) = level
                    && !self.midi.take_axis(port, &g, f64::from(target), false)
                {
                    return Ok(());
                }
                return action.apply(phones);
            }
            s.planned()
        };
        let d = board.decks[i];
        let target = match name {
            "booth" | "miclow" | "michigh" | "miclevel" => {
                midi::local_axis(name, &self.audio.local.lock())
            }
            _ => midi::board_axis(name, i, &board),
        };
        if let Some(target) = target
            && !self
                .midi
                .take_axis(port, &g, target, name == "pitch" && d.held_bpm.is_some())
        {
            return Ok(());
        }
        if let Some(which) = name.strip_prefix("fx") {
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
            let selected = if fx == board.fx { ColorFx::Off } else { fx };
            return self.control(Change::new(0, Op::SelectFx, f64::from(selected.index())));
        }
        if let Some(kind) = name.strip_prefix("bank") {
            let bank = match kind {
                "jump" => Bank::Jump,
                "loop" => Bank::Loop,
                "hot" => Bank::Hot,
                "fx" => Bank::Fx,
                "fx2" => Bank::Fx2,
                "keyboard" => Bank::Keyboard,
                "key" => Bank::Key,
                "sampler" => Bank::Sampler,
                _ => bail!("Unknown pad bank"),
            };
            return self.bank(i, bank, 0);
        }
        if let Some(num) = name
            .strip_prefix("padhold")
            .or_else(|| name.strip_prefix("pad"))
            .or_else(|| name.strip_prefix("shiftpad"))
        {
            let slot = num.parse::<usize>()?;
            ensure!((1..=8).contains(&slot), "Unknown pad");
            let (bank, page) = if let Some((mode, page)) = g.bank {
                let bank = Bank::from_mode(mode)?;
                if g.down {
                    self.bank(i, bank, page)?
                }
                (bank, page)
            } else {
                let p = self.pads.lock();
                (p.banks[i], p.pages[i])
            };
            if !g.down && !matches!(bank, Bank::Fx | Bank::Fx2 | Bank::Keyboard) {
                return Ok(());
            }
            if g.bank.is_none()
                && matches!(bank, Bank::Fx | Bank::Fx2 | Bank::Keyboard)
                && !name.starts_with("padhold")
            {
                bail!("Learn a held pad for this mode")
            }
            if bank == Bank::Sampler && g.down {
                let code = f64::from(page) * 8. + slot as f64;
                return self.control(
                    Change::new(
                        i,
                        Op::Sample,
                        if name.starts_with("shift") {
                            -code
                        } else {
                            code
                        },
                    )
                    .on(&d),
                );
            }
            self.pad(
                i,
                slot - 1,
                Some((d.id, d.rev, bank, page)),
                g.down,
                name.starts_with("shift"),
            )?;
            if g.down {
                if bank == Bank::Keyboard {
                    self.owned_hold(i, PIANO, true)
                }
                if matches!(bank, Bank::Fx | Bank::Fx2) {
                    self.owned_hold(i, PAD_FX, true)
                }
            }
            return Ok(());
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
            "link" if side == "mix" => {
                self.midi.navigate("linkmarks", i, 0);
                return Ok(());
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
            "dual" => return self.dual(i),
            "copydeck" => {
                let other = i ^ 1;
                ensure!(board.decks[other].ready(), "Load the opposite deck first");
                return self.control(
                    Change::new(other, Op::CopyDeck, 0.)
                        .on(&board.decks[other])
                        .paired(&d),
                );
            }
            "layerkey" => {
                let mut p = self.pads.lock();
                p.layer_key[i & 1] = g.down;
                if g.down {
                    p.repeats[i] = None;
                    p.repeats[i ^ 2] = None;
                }
                return Ok(());
            }
            "layer" | "leave" => {
                let mut releases = [0; DECKS];
                {
                    let mut p = self.pads.lock();
                    let old = if name == "leave" { i } else { i ^ 2 };
                    p.layer[old] = false;
                    p.repeats[old] = None;
                    if i < 4 && p.dual[i & 1] {
                        p.repeats[old ^ 2] = None;
                        releases[old ^ 2] = std::mem::take(&mut p.owners[old ^ 2]);
                    }
                    p.shift[old] = false;
                    releases[old] = std::mem::take(&mut p.owners[old]);
                    if name == "layer" {
                        p.layer[i] = true
                    }
                }
                self.release_holds(releases);
                return Ok(());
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
            // Same as the footer's button, on air the way it last was.
            "micbutton" => {
                if !self.audio.mic_enabled() {
                    self.warn("Choose a microphone in Audio first.".into());
                    return Ok(());
                }
                let on = self.audio.local.lock().mic > 0;
                let mode = f64::from(self.audio.saved_mic().mode);
                return self.mic_switch(if on { 0. } else { mode });
            }
            "browse" | "zoom" | "view" | "backview" | "fullview" | "load" | "link" | "prevpane"
            | "nextpane" | "guidance" => {
                self.midi.navigate(name, i, x as i32);
                return Ok(());
            }
            "quantize" => {
                let mut p = self.pads.lock();
                p.quant[i] = !p.quant[i];
                return Ok(());
            }
            "input" | "line" | "michigh" | "miclow" | "mic" | "booth" => {
                if name == "input" && x == 1. && !self.audio.input_enabled(i) {
                    self.warn(format!(
                        "No ASIO input assigned to deck {}. It keeps playing from the app.",
                        i + 1
                    ));
                }
                if name == "mic" && x != 0. && !self.audio.mic_enabled() {
                    self.warn(
                        "Mic switch moved. Choose a microphone in Audio to use it here.".into(),
                    );
                    return Ok(());
                }
                if name == "mic" {
                    return self.mic_switch(x);
                }
                return self.audio.local_control(
                    name,
                    i,
                    if matches!(name, "miclow" | "michigh") {
                        1. + center
                    } else {
                        x
                    },
                );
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
                if !g.down {
                    let mut p = self.pads.lock();
                    if p.repeats[i].is_some_and(|r| r.change.value == by) {
                        p.repeats[i] = None
                    }
                    return Ok(());
                }
                let change = input::tag(Change::new(i, Op::BeatJump, by).on(&d));
                self.control(change)?;
                let now = Instant::now();
                self.pads.lock().repeats[i] = Some(selecta_desk::Repeat {
                    change,
                    next: now + Duration::from_millis(215),
                    until: now + Duration::from_secs(10),
                });
                return Ok(());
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
                let pos = shown.pos.min(shown.length.saturating_sub(1) as f64).max(0.);
                if name == "markcue" {
                    marks.cue = pos
                } else {
                    marks.drop = pos
                }
                return self
                    .mark_soon(&serde_json::json!({"side":i,"id":d.id,"rev":d.rev,"marks":marks}));
            }
            "play" => (
                if d.playing && !d.holding {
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
            "return" => (Op::Seek, d.marks.cue),
            "drop" => (Op::Seek, d.marks.drop),
            "reset" => (Op::TempoLock, u8::from(!d.tempo_lock) as f64),
            "range" => (Op::Range, next_tempo_range(d.range)),
            // The same selection as clicking Master on the desk. A second
            // press must not promote a different (possibly silent) deck.
            "syncmaster" => (Op::TempoMaster, 1.),
            "realign" => (
                Op::Sync,
                if d.follows(i) {
                    (d.leader + 2) as f64
                } else {
                    1.
                },
            ),
            "sync" => (Op::Sync, if d.sync { 0. } else { 1. }),
            "lock" => (Op::Lock, if d.lock { 0. } else { 1. }),
            "keysync" => (
                Op::Transpose,
                self.match_key(&board, i, if d.follows(i) { d.leader } else { lead })?,
            ),
            "keyreset" => (Op::Transpose, 0.),
            "loop" => (Op::ToggleLoop, 4.),
            "four" => (Op::ToggleLoop, 1.),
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
            "touch" => (Op::Touch, if g.down { 1. } else { 0. }),
            "wheel" | "bend" => {
                if name == "bend" && d.jog.touch {
                    self.control(Change::new(i, Op::LetGo, 0.).on(&d))?;
                }
                (
                    Op::Wheel,
                    x * HZ * 1.8 / self.midi.prefs().ticks.clamp(120, 24000) as f64,
                )
            }
            "scan" => (
                Op::Seek,
                (d.pos + x * beat(d.marks.bpm) * 0.125).clamp(0., (d.length as f64 - 1.).max(0.)),
            ),
            "beatwheel" => (Op::BeatJump, x),
            "slip" => (Op::Slip, if d.jog.slip { 0. } else { 1. }),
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
                    bail!(
                        "Assign a mic in Audio before sending it to Beat FX. The previous effect is off."
                    )
                }
                (Op::BeatTarget, beat_target(x))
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
            m = m.paired(&board.decks[i ^ 2]);
        }
        m.next_beat = name == "play" && !d.holding && self.pads.lock().quant[i];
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
