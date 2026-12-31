//! Simulated input reports for the Traktor Kontrol profiles.
use super::*;
use crate::midi::{
    Key, Mapping, Model, Preferences,
    feedback::Panel,
    kontrol::Kind::{S2Mk3, S4Mk3},
    learn, ports,
};
use std::collections::{BTreeSet, HashSet};

struct Rig {
    parser: Parser,
    mapping: Mapping,
    reports: [Vec<u8>; 3],
}
type Action = (String, f64, bool);
impl Rig {
    /// Every report the controller sends is as long as its longest.
    fn new(kind: Kind) -> Self {
        let mut mapping = Mapping::default();
        let decoder = Model::Kontrol(kind).decoder();
        mapping.flx.insert("in".into(), decoder);
        let long = layout(kind).sizes[1];
        let reports = [1, 2, 3].map(|id| {
            let mut report = vec![0; long];
            report[0] = id;
            report
        });
        Self {
            parser: Parser::new(kind),
            mapping,
            reports,
        }
    }
    fn send(&mut self, id: usize) -> Vec<Action> {
        let mut messages = vec![];
        let report = &self.reports[id - 1];
        self.parser.read(report, &mut |m| messages.push(m));
        let act = |m: [u8; 3]| self.mapping.parse("in", &m);
        messages
            .into_iter()
            .filter_map(act)
            .map(|g| (g.target, g.value, g.down))
            .collect()
    }
    fn bit(&mut self, byte: usize, bit: u8, on: bool) -> Vec<Action> {
        let b = &mut self.reports[0][byte];
        *b = *b & !(1 << bit) | u8::from(on) << bit;
        self.send(1)
    }
    fn tap(&mut self, byte: usize, bit: u8) -> [Vec<String>; 2] {
        [true, false].map(|on| {
            let actions = self.bit(byte, bit, on);
            assert!(actions.iter().all(|a| a.2 == on));
            actions.into_iter().map(|a| a.0).collect()
        })
    }
    fn knob(&mut self, byte: usize, raw: u16) -> Vec<Action> {
        self.reports[1][byte..byte + 2].copy_from_slice(&raw.to_le_bytes());
        self.send(2)
    }
    fn wheel(&mut self, id: usize, byte: usize, word: u32) -> Vec<Action> {
        self.reports[id - 1][byte..byte + 4].copy_from_slice(&word.to_le_bytes());
        self.send(id)
    }
}

#[test]
fn only_the_hid_interface_of_a_known_model_is_a_controller() {
    let path = |device: &str| {
        format!(r"\\?\HID#{device}#9&1234&0&0000#{{4d1e55b2-f16f-11cf-88cb-001111000030}}")
    };
    for (device, kind) in [
        ("VID_17CC&PID_1710&MI_03", Some(S2Mk3)),
        ("VID_17CC&PID_1720&MI_03", Some(S4Mk3)),
        ("VID_17CC&PID_1720&MI_04", None),
        ("VID_17CC&PID_1900&MI_03", None),
        ("VID_2B73&PID_0041&MI_05", None),
    ] {
        assert_eq!(recognize(&path(device)), kind, "{device}");
    }
    assert_eq!(recognize(""), None);
    let auto = ports::Patch::default();
    for kind in [S2Mk3, S4Mk3] {
        let model = Model::Kontrol(kind);
        assert_eq!(Model::detect(kind.label()), Some(model));
        assert_eq!(auto.input_model("in", kind.label()), Some(model));
        assert!(auto.accepts_lights("in", kind.label(), model));
        let saved = serde_json::to_value(model).unwrap();
        assert_eq!(saved, model.name());
        assert_eq!(serde_json::from_value::<Model>(saved).unwrap(), model);
        assert!(model.state_request().is_empty());
    }
    // In MIDI mode the same controller sends other messages.
    for label in ["Traktor Kontrol S2 MK3 MIDI", "Traktor Kontrol S3 MIDI"] {
        assert_eq!(Model::detect(label), None);
    }
}

#[test]
fn every_control_has_a_place_of_its_own_and_an_action() {
    for kind in [S2Mk3, S4Mk3] {
        let l = layout(kind);
        let factory = learn::defaults(Model::Kontrol(kind));
        let known: HashSet<_> = factory.values().copied().collect();
        let mut bits = BTreeSet::new();
        for &(byte, bit, status, note) in l.buttons {
            assert!(usize::from(byte) < l.sizes[0]);
            assert!(bits.insert((byte, bit)), "{kind:?} {byte}.{bit}");
            assert!(known.contains(&(status, note)), "{kind:?} {status} {note}");
        }
        for &(byte, bit) in l.pads.iter().flatten() {
            assert!(bits.insert((byte, bit)), "{kind:?} {byte}.{bit}");
        }
        let mut bytes = BTreeSet::new();
        for &(byte, status, control) in l.positions {
            assert!(byte % 2 == 1 && usize::from(byte) + 1 < l.sizes[1]);
            assert!(bytes.insert(byte));
            assert!(known.contains(&(status, control)));
        }
        for (id, byte) in l.wheels {
            assert!(usize::from(byte) + 4 <= l.sizes[usize::from(id) - 1]);
        }
        assert!(factory.contains_key("left.play") && factory.contains_key("mix.browse"));
        assert_eq!(factory.contains_key("d.fader"), kind == S4Mk3);
        assert_eq!(factory.contains_key("mix.blend"), kind == S2Mk3);
    }
}

#[test]
fn buttons_press_once_and_only_held_controls_let_go() {
    let s2: &[(usize, u8, &str)] = &[
        (2, 3, "a.play"),
        (5, 5, "b.play"),
        (2, 2, "a.hold"),
        (5, 4, "b.hold"),
        (2, 0, "a.sync"),
        (5, 3, "b.lock"),
        (4, 0, "a.cue"),
        (4, 1, "b.cue"),
        (1, 0, "a.reverse"),
        (4, 3, "b.slip"),
        (7, 0, "a.load"),
        (7, 3, "b.load"),
        (7, 2, "a.loop"),
        (5, 0, "b.bankhot"),
        (1, 7, "a.banksampler"),
        (8, 6, "a.touch"),
        (8, 7, "b.touch"),
        (3, 4, "mix.fxfilter"),
        (1, 3, "mix.backview"),
    ];
    let s4: &[(usize, u8, &str)] = &[
        (5, 0, "a.play"),
        (13, 0, "b.play"),
        (5, 1, "a.hold"),
        (15, 5, "b.hold"),
        (6, 7, "a.sync"),
        (11, 0, "b.syncmaster"),
        (8, 3, "a.cue"),
        (8, 6, "b.cue"),
        (8, 2, "c.cue"),
        (8, 7, "d.cue"),
        (11, 1, "b.load"),
        (7, 5, "a.loop"),
        (16, 2, "b.loop"),
        (17, 4, "a.touch"),
        (17, 5, "b.touch"),
        (6, 4, "a.vinyl"),
        (9, 7, "mix.fxfilter"),
        (9, 0, "mix.fxnoise"),
        (6, 3, "c.layer"),
        (15, 2, "b.layer"),
    ];
    for (kind, controls) in [(S2Mk3, s2), (S4Mk3, s4)] {
        let mut rig = Rig::new(kind);
        for &(byte, bit, target) in controls {
            let [down, up] = rig.tap(byte, bit);
            assert_eq!(down, [target], "{kind:?} {byte}.{bit}");
            let held = [".hold", ".touch", ".reverse"]
                .iter()
                .any(|name| target.ends_with(name));
            assert_eq!(up, if held { vec![target] } else { vec![] });
        }
        assert!(rig.send(1).is_empty(), "A repeated report is no press");
        // A control nobody has confirmed does nothing.
        let quiet = if kind == S2Mk3 { (6, 7) } else { (6, 5) };
        assert!(rig.tap(quiet.0, quiet.1).iter().all(Vec::is_empty));
        // The loop dial's press is on the bit beside Move.
        assert!(rig.tap(if kind == S2Mk3 { 7 } else { 16 }, 1)[0].is_empty());
    }
}

#[test]
fn pads_follow_shift_and_release_what_was_pressed() {
    for (kind, shift, pads) in [
        (S2Mk3, (4, 7), [(5, 6), (5, 7), (6, 0), (6, 5)]),
        (S4Mk3, (15, 1), [(14, 5), (14, 4), (14, 7), (14, 0)]),
    ] {
        let mut rig = Rig::new(kind);
        for ((byte, bit), slot) in pads.into_iter().zip([1, 2, 3, 8]) {
            let pad = format!("b.pad{slot}");
            assert_eq!(rig.tap(byte, bit), [[pad.clone()], [pad]]);
        }
        assert_eq!(rig.bit(shift.0, shift.1, true)[0].0, "b.shift");
        let (byte, bit) = pads[0];
        assert_eq!(rig.bit(byte, bit, true)[0].0, "b.shiftpad1");
        assert!(!rig.bit(shift.0, shift.1, false)[0].2);
        let up = rig.bit(byte, bit, false);
        assert_eq!(up.len(), 1);
        assert_eq!((up[0].0.as_str(), up[0].2), ("b.shiftpad1", false));
    }
}

#[test]
fn knobs_wait_for_a_move_then_reach_both_ends_and_the_notch() {
    for (kind, faders, highs, tempo, cross) in [
        (S2Mk3, vec![3, 7], vec![13, 31], [1, 9], 5),
        (S4Mk3, vec![3, 5, 7, 9], vec![45, 51, 39, 57], [13, 11], 1),
    ] {
        let mut rig = Rig::new(kind);
        // The first report only says where things are.
        assert!(rig.knob(faders[0], 1000).is_empty());
        for (i, &byte) in faders.iter().enumerate() {
            let target = format!("{}.fader", char::from(b'a' + i as u8));
            for (raw, value) in [(2000, 2000. / 4095.), (4095, 1.), (0, 0.)] {
                let moved = rig.knob(byte, raw);
                assert_eq!(moved.len(), 1);
                assert_eq!(moved[0].0, target);
                assert!((moved[0].1 - value).abs() < 1e-3);
            }
            // A resting fader wavers, but an end is always reached.
            assert_eq!(rig.knob(byte, 1000).len(), 1);
            assert!(rig.knob(byte, 1002).is_empty());
            assert_eq!(rig.knob(byte, 1003).len(), 1);
            rig.knob(byte, 2);
            assert_eq!(rig.knob(byte, 0)[0].1, 0.);
        }
        let mut centred = |byte: usize, target: &str, low: f64| {
            for (raw, value) in [(4095, -low), (2030, 0.), (0, low), (2070, 0.)] {
                let moved = rig.knob(byte, raw);
                assert_eq!(moved[0].0, target);
                assert_eq!(crate::midi::flx10::bipolar(moved[0].1), value, "{target}");
            }
        };
        for (i, &byte) in highs.iter().enumerate() {
            centred(byte, &format!("{}.high", char::from(b'a' + i as u8)), -1.);
        }
        centred(cross, "mix.cross", -1.);
        // The top of a tempo fader reads highest and plays slowest.
        centred(tempo[0], "a.pitch", 1.);
        centred(tempo[1], "b.pitch", 1.);
    }
}

/// Moves one wheel in equal steps from just before its counter wraps. Returns
/// the counts that reached its own deck.
fn spin(kind: Kind, side: usize, step: i64, count: i64) -> f64 {
    let (id, byte) = layout(kind).wheels[side];
    let span = i64::from(layout(kind).wheel_mask) + 1;
    // Upper bits of the S2 MK3's word are a clock, not the wheel.
    let clock = if kind == S2Mk3 { 0xabc << 10 } else { 0 };
    let mut rig = Rig::new(kind);
    let mut at = |n: i64| {
        let word = (span - 5 + n * step).rem_euclid(span) as u32 | clock;
        rig.wheel(id.into(), byte.into(), word)
    };
    assert!(at(0).is_empty());
    let moves: Vec<_> = (1..=count).flat_map(at).collect();
    let target = ["a.wheel", "b.wheel"][side];
    assert!(moves.iter().all(|m| m.0 == target && m.1.abs() <= 63.));
    moves.iter().map(|m| m.1).sum()
}
#[test]
fn one_turn_of_a_wheel_is_the_desks_default_in_both_directions() {
    for (kind, turn) in [(S2Mk3, 600), (S4Mk3, 2880)] {
        for side in 0..2 {
            for step in [1, 8, -12, turn / 4] {
                let counts = spin(kind, side, step, turn / step.abs());
                assert_eq!(counts, 3600. * step.signum() as f64, "{kind:?} {step}");
            }
            assert_eq!(spin(kind, side, turn / 2 + 1, 1), 0., "No hand does that");
        }
    }
}

#[test]
fn dials_step_across_the_end_of_their_counter() {
    // Browse, Move and Loop on the left, then on the right.
    let places = [
        (S2Mk3, [(9, 0), (9, 4), (10, 0), (10, 4), (11, 0), (11, 4)]),
        (
            S4Mk3,
            [(21, 0), (20, 0), (20, 4), (22, 4), (21, 4), (22, 0)],
        ),
    ];
    for (kind, dials) in places {
        for (n, (byte, shift)) in dials.into_iter().enumerate() {
            let mut rig = Rig::new(kind);
            let mut turn = |to: u8| {
                rig.reports[0][byte] = to << shift;
                rig.send(1)
            };
            assert!(turn(15).is_empty());
            let side = ["a", "b"][n / 3];
            let (ahead, back) = match n % 3 {
                0 => {
                    assert_eq!(turn(1), [("mix.browse".into(), 2., true)]);
                    assert_eq!(turn(0), [("mix.browse".into(), -1., true)]);
                    continue;
                }
                1 => ("right4", "left4"),
                _ => ("double", "half"),
            };
            let names = |list: Vec<Action>| list.into_iter().map(|a| a.0).collect::<Vec<_>>();
            assert_eq!(names(turn(1)), vec![format!("{side}.{ahead}"); 2]);
            assert_eq!(names(turn(15)), vec![format!("{side}.{back}"); 2]);
        }
    }
}

#[test]
fn a_deck_button_moves_one_side_and_leaves_the_strips() {
    let mut rig = Rig::new(S4Mk3);
    assert_eq!(rig.tap(6, 3)[0], ["c.layer"]);
    rig.mapping.routing.layer(2);
    assert_eq!(rig.tap(5, 0)[0], ["c.play"]);
    assert_eq!(rig.tap(13, 0)[0], ["b.play"]);
    assert_eq!(rig.tap(8, 3)[0], ["a.cue"]);
}

#[test]
fn a_learned_control_replaces_the_built_in_one() {
    let mut rig = Rig::new(S2Mk3);
    let mut bind = |target: &str, status, number| {
        let key = Key {
            port: "in".into(),
            status,
            number,
        };
        let binding = learn::Binding {
            key,
            reverse: false,
            profile: None,
        };
        rig.mapping.controls.insert(target.into(), binding);
    };
    bind("a.drop", L, map::REVERSE);
    bind("mix.master", map::DESK_AXIS, map::SAMPLER);
    assert_eq!(rig.tap(1, 0), [vec!["a.drop".to_owned()], vec![]]);
    rig.send(2);
    let moved = rig.knob(23, 4095);
    assert_eq!((moved[0].0.as_str(), moved[0].1), ("mix.master", 1.));
    assert_eq!(rig.tap(4, 2)[0], ["b.reverse"]);
}

#[test]
fn short_or_unknown_reports_are_ignored() {
    for kind in [S2Mk3, S4Mk3] {
        let mut parser = Parser::new(kind);
        for id in 0..=255 {
            for len in [0, 1, 8, 19] {
                let mut report = vec![0xff; len];
                if let Some(first) = report.first_mut() {
                    *first = id;
                }
                parser.read(&report, &mut |m| panic!("{m:?}"));
            }
        }
    }
}

#[test]
fn lights_show_the_deck_under_each_hand() {
    for (kind, play, pads, phones, on) in [
        (S2Mk3, [12, 51], [13, 52], [26, 27], 0x7e),
        (S4Mk3, [56, 67], [1, 24], [78, 82], 0x46),
    ] {
        let mut lights = Model::Kontrol(kind).lights();
        let mut p = Panel::default();
        p.board.decks[1].length = 48000;
        p.board.decks[1].playing = true;
        p.cue_bits[1] = 0b101;
        p.phones.cue[1] = true;
        let mut lamps = vec![0u8; layout(kind).lamps];
        let mut show = |lights: &crate::midi::profile::Lights| {
            for &[status, lamp, value] in lights.packets() {
                assert_eq!(status, 0x90);
                assert!(lamp > 0 && value < 128);
                lamps[usize::from(lamp)] = value;
            }
            lamps.clone()
        };
        lights.draw(p, Preferences::default(), false);
        let seen = show(&lights);
        assert_eq!(play.map(|n: usize| seen[n]), [on - 2, on]);
        assert_eq!(phones.map(|n: usize| seen[n]), [on - 2, on]);
        assert_eq!(seen[pads[0]..pads[0] + 8], [0; 8]);
        assert_eq!(seen[pads[1]..pads[1] + 8], [46, 0, 46, 0, 0, 0, 0, 0]);
        lights.draw(p, Preferences::default(), false);
        assert!(lights.packets().is_empty(), "Only changes are sent");
        if kind == S4Mk3 {
            p.board.decks[3].playing = false;
            lights.active([0, 3]);
            lights.draw(p, Preferences::default(), false);
            let seen = show(&lights);
            assert_eq!(seen[play[1]], on - 2);
            assert_eq!([seen[13], seen[14]], [on, on - 2]);
            assert_eq!([seen[36], seen[37]], [on - 2, on]);
        }
        lights.dark();
        assert_eq!(show(&lights), vec![0; layout(kind).lamps]);
    }
}
