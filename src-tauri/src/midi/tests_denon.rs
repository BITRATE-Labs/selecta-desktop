//! Simulated USB MIDI packets for Denon DJ profiles.
use super::{
    Instant, Mapping, Model, Preferences,
    denon::Kind::{self, *},
    feedback::Panel,
    learn,
};
use std::time::Duration;

const MODELS: [Kind; 7] = [
    Mc7000, Mcx8000, Mc6000, Mc6000Mk2, Prime4, Prime4Plus, ScLive4,
];

fn rig(kind: Kind) -> Mapping {
    let mut m = Mapping::default();
    m.flx.insert("in".into(), Model::Denon(kind).decoder());
    m
}

#[test]
fn denon_names_survive_port_preferences() {
    let auto = super::ports::Patch::default();
    for kind in MODELS {
        let model = Model::Denon(kind);
        assert_eq!(Model::detect(model.name()), Some(model));
        assert_eq!(model.decks(), 4);
        let saved = serde_json::to_value(model).unwrap();
        assert_eq!(saved, model.name());
        assert_eq!(serde_json::from_value::<Model>(saved).unwrap(), model);
        let m = rig(kind);
        assert_eq!(m.flx["in"].model(), model);
        assert!(model.state_request().is_empty());
        assert!(auto.accepts_lights("out", model.name(), model));
        for name in ["PRIME 4 Jog Wheel", "MIDIOUT2", "DDJ-FLX4"] {
            assert!(!auto.accepts_lights("out", name, model));
        }
        let factory = learn::defaults(model);
        assert!(factory.contains_key("a.fader"));
        assert!(factory.contains_key("mix.browse"));
        assert!(factory.contains_key("a.play") || factory.contains_key("left.play"));
    }
    for (label, kind) in [
        ("2 - Denon DJ MC7000 MIDI OUT", Mc7000),
        ("Denon MCX8000", Mcx8000),
        ("DN-MC6000 MIDI IN", Mc6000),
        ("Denon DJ MC6000 Mk2", Mc6000Mk2),
        ("PRIME 4 Control Surface", Prime4),
        ("Denon DJ PRIME 4+ Control Surface", Prime4Plus),
        ("SC LIVE 4 Control Surface", ScLive4),
    ] {
        assert_eq!(Model::detect(label), Some(Model::Denon(kind)));
    }
    for label in [
        "Denon",
        "Denon DJ MC4000",
        "MC6000MK3",
        "PRIME 4 G2",
        "PRIME 4 Jog Wheel",
        "SC LIVE 2",
        "Virtual MC7000",
        "MCX8000 Display",
    ] {
        assert_eq!(Model::detect(label), None);
    }
}

#[test]
fn faders_open_upward_on_their_own_strips_and_preserve_learn() {
    for kind in MODELS {
        let mut m = rig(kind);
        for (i, side) in ["a", "b", "c", "d"].iter().enumerate() {
            let (status, cc, cross) = match kind {
                Mc6000 | Mc6000Mk2 => (0xb0, [5, 11, 16, 21][i], [0xb0, 22]),
                Mc7000 | Mcx8000 => (0xb0 + i as u8, 28, [0xbf, 8]),
                _ => (0xb0 + i as u8, 14, [0xbf, 14]),
            };
            for v in [0, 16, 64, 127, 0] {
                let strip = m.parse("in", &[status, cc, v]).unwrap();
                assert_eq!(strip.target, format!("{side}.fader"));
                assert_eq!(strip.value, f64::from(v) / 127.);
                let x = m.parse("in", &[cross[0], cross[1], v]).unwrap();
                assert_eq!(x.target, "mix.cross");
                assert_eq!(x.value, strip.value);
            }
            m.controls.insert(
                format!("{side}.fader"),
                learn::Binding {
                    key: super::Key {
                        port: "spare".into(),
                        status: 0xb0,
                        number: i as u8,
                    },
                    profile: None,
                    reverse: true,
                },
            );
            assert!(m.parse("in", &[status, cc, 127]).is_none());
            assert_eq!(m.parse("spare", &[0xb0, i as u8, 127]).unwrap().value, 0.);
        }
    }
}

fn check_mc6000_layer(m: &mut Mapping, kind: Kind, i: usize, side: &str) {
    let s = 0x90 + i as u8;
    let layer = if kind == Mc6000 { 3 } else { [3, 9, 8, 10][i] };
    let load = if i < 2 { 98 } else { 99 };
    for (n, action) in [
        (layer, "layer"),
        (67, "play"),
        (66, "hold"),
        (107, "sync"),
        (load, "load"),
        (81, "touch"),
        (32, "pad4"),
        (36, "pad4"),
    ] {
        let g = m.parse("in", &[s, n, 64]).unwrap();
        assert_eq!(g.target, format!("{side}.{action}"));
        assert_eq!(
            g.bank,
            match n {
                32 => Some((0, 0)),
                36 => Some((3, 0)),
                _ => None,
            }
        );
        let up = m.parse("in", &[s - 16, n, 64]);
        assert_eq!(up.is_some(), matches!(n, 66 | 81 | 32 | 36));
    }
    let pitch = m.parse("in", &[0xe0 + i as u8, 127, 127]).unwrap();
    assert_eq!(pitch.target, format!("{side}.pitch"));
    assert!(pitch.fine);
    let wheel = m.parse("in", &[0xb0 + i as u8, 81, 63]).unwrap();
    assert_eq!(wheel.target, format!("{side}.wheel"));
    assert_eq!(wheel.value, -1.);
}

#[test]
fn mc6000_deck_channels_differ_from_mixer_order() {
    for kind in [Mc6000, Mc6000Mk2] {
        let mut m = rig(kind);
        for (i, side) in ["a", "c", "b", "d"].iter().enumerate() {
            check_mc6000_layer(&mut m, kind, i, side);
        }
        assert_eq!(m.parse("in", &[0x90, 5, 64]).unwrap().target, "c.cue");
        assert_eq!(m.parse("in", &[0xb0, 84, 0]).unwrap().value, 1.);
        assert_eq!(m.parse("in", &[0xb0, 84, 127]).unwrap().value, -1.);
        assert!(m.parse("in", &[0xb0, 84, 64]).is_none());
        assert_eq!(
            m.parse("in", &[0x90, 40, 64]).unwrap().target,
            "mix.browsepress"
        );
        assert_eq!(
            m.parse("in", &[0x90, 48, 64]).unwrap().target,
            "mix.backview"
        );
        assert_eq!(m.parse("in", &[0xb0, 82, 65]).is_some(), kind == Mc6000Mk2);
    }
}

#[test]
fn mc_transports_have_separate_mode_channels_and_shifted_pad_notes() {
    for kind in [Mc7000, Mcx8000] {
        let mut m = rig(kind);
        for (i, side) in ["a", "b", "c", "d"].iter().enumerate() {
            let s = 0x90 + i as u8;
            for (status, note, name) in [
                (s, 0, "play"),
                (s, 1, "hold"),
                (s, 2, "sync"),
                (s, 27, "cue"),
                (s + 4, 0, "bankhot"),
                (s + 4, 7, "bankloop"),
                (s + 4, 9, "bankjump"),
                (s + 4, 11, "banksampler"),
                (s + 4, 20, "pad1"),
                (s + 4, 35, "shiftpad8"),
                (0x9f, 2 + i as u8, "load"),
            ] {
                let g = m.parse("in", &[status, note, 127]).unwrap();
                assert_eq!(g.target, format!("{side}.{name}"));
                assert!(m.parse("in", &[status, note, 127]).is_none());
                let release = m.parse("in", &[status - 16, note, 80]);
                assert_eq!(
                    release.is_some(),
                    matches!(name, "hold" | "pad1" | "shiftpad8")
                );
            }
        }
        assert_eq!(m.parse("in", &[0xbf, 0, 1]).unwrap().value, 1.);
        assert_eq!(m.parse("in", &[0xbf, 0, 127]).unwrap().value, -1.);
        assert_eq!(m.parse("in", &[0xbf, 68, 1]).is_some(), kind == Mcx8000);
        assert_eq!(
            m.parse("in", &[0x9f, 7, 127]).unwrap().target,
            "mix.backview"
        );
        assert!(m.parse("in", &[0x94, 20, 127]).is_some());
        assert_eq!(m.parse("in", &[0x92, 8, 127]).unwrap().target, "c.layer");
        assert_eq!(m.parse("in", &[0x90, 8, 127]).unwrap().target, "a.layer");
        assert!(m.parse("in", &[0x94, 20, 127]).is_some());
    }
}

#[test]
fn denon_source_switches_do_not_turn_note_offs_into_input_changes() {
    let mut x = rig(Mcx8000);
    let mut mk = rig(Mc6000Mk2);
    for (i, side) in ["a", "b", "c", "d"].iter().enumerate() {
        let note = [88, 89, 87, 96][i];
        let line = [46, 78, 108, 110][i];
        for (raw, expected) in [(2, 1.), (0, 0.)] {
            let input = x.parse("in", &[0x9f, note, raw]).unwrap();
            assert_eq!(input.target, format!("{side}.input"));
            assert_eq!(input.value, expected);
            assert!(x.parse("in", &[0x8f, note, 0]).is_none());
            let input = mk
                .parse("in", &[0x90, line + u8::from(raw == 0), 64])
                .unwrap();
            assert_eq!(input.target, format!("{side}.input"));
            assert_eq!(input.value, expected);
            assert!(mk.parse("in", &[0x80, line, 0]).is_none());
        }
        let standalone = x.parse("in", &[0x9f, note, 1]);
        assert_eq!(
            standalone.map(|g| g.target),
            (i < 2).then(|| format!("{side}.leave"))
        );
    }
    assert!(rig(Mc7000).parse("in", &[0x9f, 88, 2]).is_none());
    assert!(rig(Mc6000).parse("in", &[0x90, 46, 64]).is_none());
}

fn check_engine_layer(m: &mut Mapping, kind: Kind, i: usize) {
    let hand = i & 1;
    let side = ["a", "b", "c", "d"][i];
    let s = 0x94 + hand as u8;
    let (status, note) = if kind == ScLive4 {
        (s, 31)
    } else {
        (0x9f, 28 + i as u8)
    };
    let g = m.parse("in", &[status, note, 127]).unwrap();
    assert_eq!(g.target, format!("{side}.layer"));
    m.routing.layer(i);
    assert!(m.parse("in", &[status - 16, note, 64]).is_none());
    for (status, note, action) in [
        (s, 10, "play"),
        (s, 9, "hold"),
        (s, 8, "sync"),
        (s, 11, "bankhot"),
        (s, 12, "bankloop"),
        (s, 14, "bankjump"),
        (s, 22, "pad8"),
        (0x9f, 1 + hand as u8, "load"),
    ] {
        assert_eq!(
            m.parse("in", &[status, note, 127]).unwrap().target,
            format!("{side}.{action}")
        );
        assert!(m.parse("in", &[status, note, 127]).is_none());
        m.parse("in", &[status - 16, note, 64]);
    }
    assert_eq!(m.parse("in", &[0xb0, 14, 0]).unwrap().target, "a.fader");
    assert_eq!(m.parse("in", &[0xb2, 14, 0]).unwrap().target, "c.fader");
}

#[test]
fn shared_transport_follows_both_layers_and_lights_keep_the_mixer_fixed() {
    for kind in [Prime4, Prime4Plus, ScLive4] {
        let mut m = rig(kind);
        let mut lights = Model::Denon(kind).lights();
        let mut panel = Panel::default();
        panel.board.decks[2].playing = true;
        panel.phones.cue[0] = true;
        for (i, left_play) in [(2, Some(127)), (3, None), (0, Some(1)), (1, None)] {
            check_engine_layer(&mut m, kind, i);
            lights.active(m.routing.active);
            lights.draw(panel, Preferences::default(), false);
            if let Some(value) = left_play {
                assert!(lights.packets().contains(&[0x94, 10, value]));
            }
        }
        assert_eq!(m.parse("in", &[0xbf, 5, 127]).unwrap().value, -1.);
        assert_eq!(
            m.parse("in", &[0x9f, 6, 127]).unwrap().target,
            "mix.browsepress"
        );
        assert_eq!(
            m.parse("in", &[0x9f, 3, 127]).unwrap().target,
            "mix.backview"
        );
    }
}

#[test]
fn pitch_halves_stay_on_their_surface_and_expire_before_a_later_move() {
    for (kind, s, high, low, reversed) in [
        (Mc7000, 0xb0, 9, 119, true),
        (Mcx8000, 0xb0, 119, 9, false),
        (Prime4, 0xb4, 31, 75, true),
        (Prime4Plus, 0xb4, 31, 75, true),
        (ScLive4, 0xb4, 31, 75, false),
    ] {
        let mut m = rig(kind);
        assert!(m.parse("in", &[s, high, 64]).is_none());
        assert!(m.parse("in", &[s + 1, high, 127]).is_none());
        for (status, raw, value) in [(s, 1, 8193. / 16383.), (s + 1, 127, 1.)] {
            let g = m.parse("in", &[status, low, raw]).unwrap();
            assert!(g.fine);
            assert_eq!(g.target, if status == s { "a.pitch" } else { "b.pitch" });
            assert_eq!(g.value, if reversed { 1. - value } else { value });
        }
        let decoder = m.flx.get_mut("in").unwrap();
        let now = Instant::now();
        assert!(decoder.decode(s, high, 10, now).is_none());
        assert!(
            decoder
                .decode(s, low, 1, now + Duration::from_millis(100))
                .is_none()
        );
        assert!(decoder.decode(s, high, 64, now).is_none());
        decoder.reset();
        assert!(decoder.decode(s, low, 0, now).is_none());
    }
}

#[test]
fn jog_calibration_uses_each_models_units_and_wraps_absolute_counters() {
    for kind in MODELS {
        let mut decoder = Model::Denon(kind).decoder();
        let mut turn = selecta_desk::jog::Turn::default();
        let mut count = |bytes: [u8; 3]| {
            decoder.measure(&mut turn, &bytes, Instant::now());
            turn.ticks
        };
        assert_eq!(count([0xb0, 34, 73]), 0);
        match kind {
            Mc6000 | Mc6000Mk2 => {
                assert_eq!(count([0xb0, 81, 65]), 1);
                assert_eq!(count([0xb2, 81, 65]), 1);
                assert_eq!(count([0xb0, 81, 62]), -1);
            }
            Mc7000 | Mcx8000 => {
                assert_eq!(count([0xb0, 6, 1]), 1);
                assert_eq!(count([0xb0, 6, 126]), -1);
            }
            _ => {
                let (msb, lsb) = if kind == ScLive4 { (17, 49) } else { (55, 77) };
                for (high, low, total) in [(127, 126, 0), (0, 1, 3), (127, 127, 1)] {
                    count([0xb4, msb, high]);
                    assert_eq!(count([0xb4, lsb, low]), total);
                }
            }
        }
    }
}

#[test]
fn a_light_check_can_preview_the_other_layer_without_switching_decks() {
    for kind in [Prime4, Prime4Plus, ScLive4] {
        let mut lights = Model::Denon(kind).lights();
        let mut p = Panel {
            lead: Some(2),
            ..Default::default()
        };
        p.board.decks[2].playing = true;
        lights.draw(p, Preferences::default(), false);
        assert!(lights.packets().contains(&[0x94, 10, 127]));
        p.project([0, 1, 2, 3]);
        lights.draw(p, Preferences::default(), false);
        assert!(lights.packets().contains(&[0x94, 10, 1]));
    }
}

#[test]
fn denon_lights_send_changes_and_the_correct_off_command() {
    for kind in MODELS {
        let mut lights = Model::Denon(kind).lights();
        let mut p = Panel::default();
        p.board.decks[1].playing = true;
        p.board.decks[1].length = 48000;
        p.cue_bits[1] = 1;
        p.phones.cue[1] = true;
        lights.draw(p, Preferences::default(), false);
        let (play, off) = match kind {
            Mc6000 | Mc6000Mk2 => {
                assert!(lights.packets().contains(&[0xb0, 80, 75]));
                assert!(lights.packets().contains(&[0xb2, 74, 17]));
                ([0xb2, 74, 39], [0xb2, 75, 39])
            }
            Mc7000 | Mcx8000 => {
                assert!(lights.packets().contains(&[0x95, 20, 4]));
                assert!(lights.packets().contains(&[0x95, 28, 4]));
                ([0x91, 0, 127], [0x91, 0, u8::from(kind == Mc7000)])
            }
            _ => ([0x95, 10, 127], [0x95, 10, 1]),
        };
        assert!(lights.packets().contains(&play));
        lights.draw(p, Preferences::default(), false);
        assert!(lights.packets().is_empty());
        lights.dark();
        assert!(lights.packets().contains(&off));
        lights.dark();
        assert!(lights.packets().is_empty());
    }
}
