//! Simulated USB MIDI packets for Numark profiles. The bytes come from the
//! sources in docs/ORIGINS.md, not from the tables they check.
use super::{
    Instant, Mapping, Model, Preferences,
    feedback::Panel,
    learn,
    numark::{
        KINDS,
        Kind::{self, *},
    },
};

const PRO: [Kind; 3] = [PlatinumFx, ProFx, Ns4Fx];

fn rig(kind: Kind) -> Mapping {
    let mut m = Mapping::default();
    m.flx.insert("in".into(), Model::Numark(kind).decoder());
    m
}
fn target(m: &mut Mapping, bytes: [u8; 3]) -> Option<String> {
    m.parse("in", &bytes).map(|g| g.target)
}
/// Press and let go. The release must stay silent unless the control is held.
fn tap(m: &mut Mapping, status: u8, note: u8) -> Option<String> {
    let action = target(m, [status, note, 127]);
    assert_eq!(target(m, [status, note, 127]), None, "{status:x} {note}");
    let release = target(m, [status - 0x10, note, 0]);
    let held = action.as_deref().is_some_and(|a| {
        a.contains("pad") || matches!(a.split_once('.').unwrap().1, "hold" | "touch" | "shift")
    });
    assert_eq!(release, action.clone().filter(|_| held));
    action
}

#[test]
fn numark_names_survive_port_preferences() {
    let auto = super::ports::Patch::default();
    for kind in KINDS {
        let model = Model::Numark(kind);
        assert_eq!(Model::detect(model.name()), Some(model));
        assert_eq!(
            model.decks(),
            if matches!(kind, PlatinumFx | Ns4Fx) {
                4
            } else {
                2
            }
        );
        let saved = serde_json::to_value(model).unwrap();
        assert_eq!(saved, model.name());
        assert_eq!(serde_json::from_value::<Model>(saved).unwrap(), model);
        assert_eq!(rig(kind).flx["in"].model(), model);
        assert!(auto.accepts_lights("out", model.name(), model));
        assert!(!auto.accepts_lights("out", "DDJ-FLX4", model));
        for request in model.state_request() {
            assert_eq!((request[0], request[request.len() - 1]), (0xf0, 0xf7));
            assert!(request[1..request.len() - 1].iter().all(|b| *b < 0x80));
        }
        let factory = learn::defaults(model);
        assert_eq!(factory["a.play"], (0x90, 0));
        assert_eq!(factory["b.load"], (0x9f, 3));
        assert_eq!(factory["mix.cross"], (0xbf, 8));
        assert_eq!(factory.contains_key("c.play"), model.decks() == 4);
    }
    for (label, kind) in [
        ("Party Mix MIDI", PartyMix),
        ("2- Party Mix MIDI", PartyMix),
        ("Party Mix MKII", PartyMix2),
        ("Numark Party Mix II", PartyMix2),
        ("Party Mix III", PartyMix3),
        ("DJ2GO2 Touch", Dj2Go2Touch),
        ("MixTrack Pro FX", ProFx),
        ("Numark Mixtrack Platinum FX MIDI IN", PlatinumFx),
        ("NS4FX", Ns4Fx),
        ("Mixtrack Go", Go),
    ] {
        assert_eq!(Model::detect(label), Some(Model::Numark(kind)), "{label}");
    }
    for label in [
        "Numark",
        "Party Mix Live",
        "Party Mix Pro",
        "DJ2GO2",
        "Mixtrack Platinum",
        "Mixtrack Pro",
        "Mixtrack Pro 3",
        "NS6II",
        "Virtual NS4FX",
    ] {
        assert_eq!(Model::detect(label), None, "{label}");
    }
}

/// Knobs and faders of one deck: controller number and what it moves.
fn strip(kind: Kind) -> &'static [(u8, &'static str)] {
    match kind {
        PlatinumFx | ProFx | Ns4Fx => &[
            (22, "trim"),
            (23, "high"),
            (24, "mid"),
            (25, "low"),
            (26, "color"),
            (28, "fader"),
        ],
        PartyMix3 => &[
            (23, "high"),
            (24, "mid"),
            (25, "low"),
            (26, "color"),
            (28, "fader"),
        ],
        PartyMix2 => &[
            (23, "trim"),
            (24, "high"),
            (25, "low"),
            (26, "color"),
            (28, "fader"),
        ],
        PartyMix => &[(23, "trim"), (24, "high"), (25, "low"), (28, "fader")],
        Go => &[(22, "fader"), (26, "color")],
        Dj2Go2Touch => &[(22, "fader")],
    }
}

fn check_deck(kind: Kind, i: u8, side: &str) {
    let mut m = rig(kind);
    for (note, action) in [(0, "play"), (1, "hold"), (2, "sync"), (27, "cue")] {
        let hit = tap(&mut m, 0x90 + i, note);
        assert_eq!(hit, Some(format!("{side}.{action}")), "{kind:?}");
    }
    let load = tap(&mut m, 0x9f, 2 + i);
    assert_eq!(load, Some(format!("{side}.load")));
    for &(cc, action) in strip(kind) {
        for v in [0, 64, 127] {
            let g = m.parse("in", &[0xb0 + i, cc, v]).unwrap();
            assert_eq!(g.target, format!("{side}.{action}"), "{kind:?}");
            assert_eq!(g.value, f64::from(v) / 127.);
        }
    }
}

#[test]
fn transport_and_mixer_strips_follow_each_models_chart() {
    for kind in KINDS {
        let decks = Model::Numark(kind).decks();
        for (i, side) in ["a", "b", "c", "d"].iter().enumerate().take(decks) {
            check_deck(kind, i as u8, side);
        }
        let mut m = rig(kind);
        for i in decks as u8..4 {
            for bytes in [
                [0x90 + i, 0, 127],
                [0xb0 + i, 28, 127],
                [0x94 + i, 20, 127],
                [0x9f, 2 + i, 127],
            ] {
                assert_eq!(target(&mut m, bytes), None);
            }
        }
    }
}

#[test]
fn the_center_section_follows_each_models_chart() {
    // Browse press, headphone level, main level.
    for (kind, press, phones, master) in [
        (PlatinumFx, 6, [0xbf, 12], Some([0xbe, 35])),
        (ProFx, 6, [0xbe, 47], Some([0xbe, 35])),
        (Ns4Fx, 6, [0xbf, 12], Some([0xbf, 10])),
        (Dj2Go2Touch, 6, [0xbf, 12], Some([0xbf, 10])),
        (PartyMix, 0, [0xbf, 12], Some([0xbf, 10])),
        (PartyMix2, 7, [0xbf, 12], Some([0xbf, 10])),
        (PartyMix3, 7, [0xbf, 12], None),
        (Go, 7, [0xbf, 12], None),
    ] {
        let mut m = rig(kind);
        assert_eq!(tap(&mut m, 0x9f, press).unwrap(), "mix.browsepress");
        for (raw, value) in [(1, 1.), (127, -1.), (3, 3.)] {
            let g = m.parse("in", &[0xbf, 0, raw]).unwrap();
            assert_eq!((g.target.as_str(), g.value), ("mix.browse", value));
        }
        let cross = m.parse("in", &[0xbf, 8, 127]).unwrap();
        assert_eq!((cross.target.as_str(), cross.value), ("mix.cross", 1.));
        let level = target(&mut m, [phones[0], phones[1], 9]);
        assert_eq!(level.unwrap(), "mix.phones");
        let [status, cc] = master.unwrap_or([0xbf, 10]);
        let level = target(&mut m, [status, cc, 9]);
        assert_eq!(level.as_deref(), master.map(|_| "mix.master"));
    }
}

#[test]
fn shifted_buttons_and_loops_have_their_own_notes() {
    for kind in PRO {
        let mut m = rig(kind);
        for (status, note, action) in [
            (0x91, 4, "return"),
            (0x91, 5, "start"),
            (0x91, 7, "vinyl"),
            (0x91, 11, "nudgeahead"),
            (0x91, 12, "nudgeback"),
            (0x91, 32, "shift"),
            (0x91, 43, "lock"),
            (0x91, 44, "range"),
            (0x95, 52, "half"),
            (0x95, 53, "double"),
            (0x95, 54, "loopin"),
            (0x95, 55, "loopout"),
            (0x95, 64, "loop"),
        ] {
            let hit = tap(&mut m, status, note);
            assert_eq!(hit, Some(format!("b.{action}")), "{kind:?}");
        }
    }
}

#[test]
fn tempo_is_faster_towards_the_plus_sign() {
    for kind in [PlatinumFx, ProFx, Ns4Fx, Go, PartyMix3] {
        let mut m = rig(kind);
        // Two halves. Minus is at the top, where the fader sends zero.
        for (high, low, value) in [(0, 0, 0.), (64, 0, 8192. / 16383.), (127, 127, 1.)] {
            assert!(m.parse("in", &[0xb1, 9, high]).is_none());
            let g = m.parse("in", &[0xb1, 41, low]).unwrap();
            assert_eq!((g.target.as_str(), g.value), ("b.pitch", value));
            assert!(g.fine);
        }
        // Half a move from one deck never completes one on the other.
        assert!(m.parse("in", &[0xb0, 9, 64]).is_none());
        assert!(m.parse("in", &[0xb1, 41, 1]).is_none());
    }
    for (kind, top) in [(Dj2Go2Touch, 0), (PartyMix, 127), (PartyMix2, 127)] {
        let mut m = rig(kind);
        assert_eq!(m.parse("in", &[0xb0, 9, top]).unwrap().value, 0.);
        assert_eq!(m.parse("in", &[0xb0, 9, 127 - top]).unwrap().value, 1.);
        assert!(m.parse("in", &[0xb0, 41, 1]).is_none());
    }
}

fn steps_in_a_turn(kind: Kind) -> f64 {
    match kind {
        PlatinumFx | ProFx => 1024.,
        Ns4Fx => 1240.,
        Go => 242.,
        Dj2Go2Touch => 236.,
        PartyMix => 340.,
        PartyMix2 => 300.,
        PartyMix3 => 170.,
    }
}

#[test]
fn jogs_turn_both_ways_and_measure_a_turn() {
    for kind in KINDS {
        let mut m = rig(kind);
        let touch = match kind {
            PartyMix => None,
            Go | PartyMix3 => Some(80),
            _ => Some(6),
        };
        if let Some(note) = touch {
            let down = m.parse("in", &[0x90, note, 127]).unwrap();
            assert_eq!((down.target.as_str(), down.down), ("a.touch", true));
        } else {
            assert!(m.parse("in", &[0x90, 6, 127]).is_none());
        }
        for (raw, steps) in [(1, 1.), (5, 5.), (127, -1.), (120, -8.)] {
            let g = m.parse("in", &[0xb0, 6, raw]).unwrap();
            let value = steps * 3600. / steps_in_a_turn(kind);
            assert_eq!((g.target.as_str(), g.value), ("a.wheel", value));
        }
        if let Some(note) = touch {
            assert!(!m.parse("in", &[0x80, note, 0]).unwrap().down);
        }
        let search = target(&mut m, [0xb0, 43, 127]);
        let has_search = matches!(kind, Go | PartyMix3);
        assert_eq!(search.as_deref(), has_search.then_some("a.scan"));

        let mut turn = selecta_desk::jog::Turn::default();
        let decoder = m.flx.get_mut("in").unwrap();
        // Two single steps back and a full turn on. The other wheel and a
        // fader don't count.
        let back = [[0xb0, 6, 127], [0xb1, 6, 9], [0xb0, 28, 9], [0xb0, 6, 127]];
        let on = std::iter::repeat_n([0xb0, 6, 1], steps_in_a_turn(kind) as usize + 2);
        for bytes in back.into_iter().chain(on) {
            decoder.measure(&mut turn, &bytes, Instant::now());
        }
        assert_eq!(turn.ticks, 3600, "{kind:?}");
    }
}

#[test]
fn pads_follow_the_mode_and_stay_quiet_in_modes_selecta_lacks() {
    // Mode note, bank. None: the pads must do nothing.
    let fx: &[(u8, Option<&str>)] = &[
        (13, Some("bankloop")),
        (7, None),
        (2, Some("bankjump")),
        (15, None),
        (11, Some("banksampler")),
        (0, Some("bankhot")),
    ];
    let ns4: &[(u8, Option<&str>)] = &[
        (13, Some("bankloop")),
        (7, None),
        (6, Some("bankloop")),
        (14, Some("bankjump")),
        (15, None),
        (2, Some("bankkey")),
        (0, Some("bankhot")),
    ];
    let party: &[(u8, Option<&str>)] = &[
        (11, Some("bankloop")),
        (14, Some("banksampler")),
        (24, None),
        (0, Some("bankhot")),
    ];
    let party2: &[(u8, Option<&str>)] = &[
        (14, Some("bankloop")),
        (11, Some("banksampler")),
        (15, None),
        (0, Some("bankhot")),
    ];
    for (kind, modes, last) in [
        (PlatinumFx, fx, 27),
        (ProFx, fx, 27),
        (Ns4Fx, ns4, 27),
        (PartyMix, party, 23),
        (PartyMix2, party2, 23),
        (PartyMix3, &[], 23),
        (Go, &[], 23),
    ] {
        let mut m = rig(kind);
        assert_eq!(tap(&mut m, 0x95, 20).unwrap(), "b.pad1");
        for &(note, bank) in modes {
            let hit = tap(&mut m, 0x95, note);
            assert_eq!(hit, bank.map(|b| format!("b.{b}")), "{kind:?} {note}");
            let pad = tap(&mut m, 0x95, last);
            assert_eq!(pad.is_some(), bank.is_some(), "{kind:?} {note}");
            assert!(pad.is_none_or(|p| p == format!("b.pad{}", last - 19)));
            // The other deck keeps its own mode.
            assert_eq!(tap(&mut m, 0x94, 20).unwrap(), "a.pad1");
        }
        assert_eq!(target(&mut m, [0x95, last + 1, 127]).is_some(), last == 27);
        let shifted = tap(&mut m, 0x94, 29);
        assert_eq!(
            shifted.as_deref(),
            (kind != PartyMix).then_some("a.shiftpad2")
        );
    }
}

#[test]
fn a_pad_let_go_after_a_mode_change_still_lets_go() {
    let mut m = rig(PlatinumFx);
    assert!(m.parse("in", &[0x94, 20, 127]).unwrap().down);
    assert!(m.parse("in", &[0x94, 7, 127]).is_none());
    assert!(!m.parse("in", &[0x84, 20, 0]).unwrap().down);
    assert!(m.parse("in", &[0x94, 20, 127]).is_none());
    assert!(m.parse("in", &[0x84, 20, 0]).is_none());
    // A deck change must not bring the pads back.
    m.flx.get_mut("in").unwrap().reset();
    assert!(m.parse("in", &[0x94, 20, 127]).is_none());
}

#[test]
fn dj2go2_touch_pads_carry_their_mode() {
    let mut m = rig(Dj2Go2Touch);
    for (note, action, bank) in [
        (1, "pad1", 0),
        (4, "pad4", 0),
        (9, "shiftpad1", 0),
        (17, "pad1", 6),
        (20, "pad4", 6),
        (49, "pad1", 3),
        (52, "pad4", 3),
    ] {
        let g = m.parse("in", &[0x95, note, 127]).unwrap();
        assert_eq!(g.target, format!("b.{action}"));
        assert_eq!(g.bank, Some((bank, 0)));
        assert!(!m.parse("in", &[0x85, note, 0]).unwrap().down);
    }
    for (note, action) in [(33, "loopin"), (34, "loopout"), (35, "loop")] {
        assert_eq!(tap(&mut m, 0x95, note), Some(format!("b.{action}")));
    }
    assert_eq!(target(&mut m, [0x95, 5, 127]), None);
}

#[test]
fn deck_buttons_switch_layers_and_forget_what_was_held_there() {
    for kind in [PlatinumFx, Ns4Fx] {
        let mut m = rig(kind);
        assert!(m.parse("in", &[0x90, 1, 127]).is_some());
        assert!(m.parse("in", &[0x94, 20, 127]).is_some());
        assert_eq!(target(&mut m, [0x92, 8, 127]).unwrap(), "c.layer");
        m.routing.layer(2);
        // The deck it left and the button's release.
        for other in [[0x90, 8, 0], [0x80, 8, 0], [0x90, 8, 1], [0x82, 8, 0]] {
            assert_eq!(target(&mut m, other), None);
        }
        assert_eq!(tap(&mut m, 0x92, 0).unwrap(), "c.play");
        assert_eq!(target(&mut m, [0x90, 8, 127]).unwrap(), "a.layer");
        m.routing.layer(0);
        assert!(m.parse("in", &[0x90, 1, 127]).is_some());
        assert!(m.parse("in", &[0x94, 20, 127]).is_some());
    }
    assert_eq!(target(&mut rig(ProFx), [0x90, 8, 127]), None);
}

#[test]
fn midi_learn_replaces_a_numark_control() {
    for kind in KINDS {
        let mut m = rig(kind);
        let key = |status, number| learn::Binding {
            key: super::Key {
                port: "in".into(),
                status,
                number,
            },
            profile: None,
            reverse: false,
        };
        // Sync now plays deck A. Its own Play button gives the action up.
        m.controls.insert("a.play".into(), key(0x90, 2));
        assert_eq!(target(&mut m, [0x90, 2, 127]).unwrap(), "a.play");
        assert_eq!(target(&mut m, [0x90, 0, 127]), None);
        assert_eq!(target(&mut m, [0x91, 0, 127]).unwrap(), "b.play");
    }
}

#[test]
fn numark_lights_send_changes_and_go_dark() {
    for kind in KINDS {
        let pro = PRO.contains(&kind);
        let mut lights = Model::Numark(kind).lights();
        let mut p = Panel::default();
        let d = &mut p.board.decks[1];
        d.playing = true;
        d.length = 48_000;
        p.phones.cue[1] = true;
        p.cue_bits[1] = 0b10;
        lights.draw(p, Preferences::default(), false);
        // A lit button sends 127. 1 is dim, except on the DJ2GO2 Touch.
        let dim = u8::from(kind != Dj2Go2Touch);
        let pad = if kind == Dj2Go2Touch { 1 } else { 20 };
        for packet in [
            [0x91, 0, 127],
            [0x90, 0, dim],
            [0x91, 1, dim],
            [0x91, 27, 127],
            [0x90, 27, u8::from(pro)],
            [0x95, pad, dim],
            [0x95, pad + 1, 127],
            [0x94, pad + 1, dim],
        ] {
            assert!(lights.packets().contains(&packet), "{kind:?} {packet:?}");
        }
        let decks = Model::Numark(kind).decks() as u8;
        let on_a_deck = |p: &[u8; 3]| p[0] & 3 < decks && p[0] >= 0x90 && p[0] < 0x98;
        assert!(lights.packets().iter().all(on_a_deck));
        let modes = lights.packets().contains(&[0x95, 0, 127]);
        assert_eq!(modes, pro, "{kind:?}");
        lights.draw(p, Preferences::default(), false);
        assert!(lights.packets().is_empty());

        // Hot cues leave the pads in another mode.
        p.modes[1] = 6;
        lights.draw(p, Preferences::default(), false);
        let cleared = lights.packets().contains(&[0x95, pad + 1, dim]);
        assert_eq!(cleared, kind != Dj2Go2Touch);
        // Everything once more after the light show.
        let sent = (0..70)
            .filter(|_| {
                lights.draw(p, Preferences::default(), false);
                lights.packets().contains(&[0x91, 0, 127])
            })
            .count();
        assert_eq!(sent, 1);
        lights.dark();
        assert!(lights.packets().contains(&[0x91, 0, 0]));
        assert!(lights.packets().iter().all(|p| p[2] == 0));
        lights.dark();
        assert!(lights.packets().is_empty());
    }
}
