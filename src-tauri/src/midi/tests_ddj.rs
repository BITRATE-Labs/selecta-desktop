//! Authoritative wire addresses are independent of Selecta's dispatch tables.
use super::{Instant, Preferences, feedback::Panel, learn, packet, profile::Model};
use Model::{Ddj400, Ddj1000, Flx2, Grv6};
use std::{collections::HashSet, time::Duration};

const MODELS: [Model; 4] = [Flx2, Ddj400, Ddj1000, Grv6];

#[test]
fn exact_ddj_ports_round_trip_without_sending_other_models_startup_messages() {
    for (model, label, decks) in [
        (Flx2, "DDJ-FLX2", 2),
        (Ddj400, "DDJ-400", 2),
        (Grv6, "DDJ-GRV6", 4),
        (Ddj1000, "DDJ-1000", 4),
    ] {
        for port in [
            label.to_owned(),
            format!("2- {label} MIDI IN"),
            format!("Pioneer DJ {label} OUT"),
            format!("AlphaTheta {label}"),
        ] {
            assert_eq!(Model::detect(&port), Some(model), "{port}");
        }
        assert_eq!(model.decks(), decks);
        let saved = serde_json::to_string(&model).unwrap();
        assert_eq!(saved, format!("\"{}\"", model.name()));
        assert_eq!(serde_json::from_str::<Model>(&saved).unwrap(), model);
        assert!(model.state_request().is_empty());
        assert_eq!(learn::defaults(model).get("a.play"), Some(&(0x90, 11)));
        assert_eq!(learn::defaults(model).contains_key("c.fader"), decks == 4);
    }
    for port in [
        "DDJ-1000SRT",
        "DDJ-4000",
        "Virtual DDJ-FLX2",
        "DDJ GRV6 copy",
        "DDJ-FLX20",
        "DDJ-1000 display",
    ] {
        assert_eq!(Model::detect(port), None, "{port}");
    }
    assert_eq!(Model::detect("DDJ-FLX6-GT"), Some(Model::Flx6));
}

#[test]
fn shared_transport_is_edge_triggered_and_channel_specific() {
    for model in MODELS {
        let mut decoder = model.decoder();
        let mut held = HashSet::new();
        let now = Instant::now();
        let mut input = |msg: [u8; 3], ms| {
            let e = packet::decode(
                Some(&mut decoder),
                &mut held,
                "ctrl",
                &msg,
                now + Duration::from_millis(ms),
            )?;
            packet::native(&decoder, &e.k, &e.wire, e.old, e.down)
        };
        assert_eq!(input([0x90, 11, 127], 1).unwrap().target, "a.play");
        assert!(input([0x90, 11, 127], 2).is_none());
        assert!(input([0x80, 11, 127], 3).is_none());
        assert!(input([0x90, 11, 127], 4).is_some());
        for (i, side) in ["a", "b", "c", "d"].iter().enumerate() {
            let status = 0x90 + i as u8;
            if i >= model.decks() {
                assert!(input([status, 12, 127], 5).is_none());
                assert!(input([0x97 + 2 * i as u8, 0, 127], 5).is_none());
                continue;
            }
            for (n, action) in [
                (12, "hold"),
                (54, "touch"),
                (63, "shift"),
                (84, "cue"),
                (88, "sync"),
            ] {
                let g = input([status, n, 127], 6).unwrap();
                assert_eq!(g.target, format!("{side}.{action}"));
                let up = input([status - 16, n, 42], 7);
                assert_eq!(up.is_some(), matches!(n, 12 | 54 | 63));
                assert!(up.is_none_or(|g| !g.down));
            }
            for (n, action, value) in [(33, "bend", -2.), (34, "wheel", 2.), (35, "bend", 2.)] {
                let g = input([status + 32, n, if value > 0. { 66 } else { 62 }], 8).unwrap();
                assert_eq!(g.target, format!("{side}.{action}"));
                assert_eq!(g.value, value);
                assert!(input([status + 32, n, 64], 8).is_none());
            }
            let pad = 0x97 + 2 * i as u8;
            for (id, action) in [(pad, "pad8"), (pad + 1, "shiftpad8")] {
                let g = input([id, 7, 127], 9).unwrap();
                assert_eq!(
                    (g.target, g.bank),
                    (format!("{side}.{action}"), Some((0, 0)))
                );
                assert!(!input([id - 16, 7, 64], 10).unwrap().down);
            }
        }
        assert!(input([0xb0, 19, 127], 20).is_none());
        assert!(input([0xb1, 19, 0], 25).is_none());
        assert!(
            input([0xb0, 51, 127], 27)
                .is_some_and(|g| g.fine && g.value == 1. && g.target == "a.fader")
        );
        assert!(
            input([0xb1, 51, 1], 30)
                .is_some_and(|g| g.fine && g.value == 1. / 16383. && g.target == "b.fader")
        );
        assert!(input([0xb1, 51, 64], 31).is_none());
        assert!(input([0xb6, 31, 63], 32).is_none());
        assert!(input([0xb6, 63, 127], 99).is_none());
        assert!(input([0xb6, 31, 64], 100).is_none());
        assert!(input([0xb6, 63, 0], 101).is_some_and(|g| g.target == "mix.cross"));
    }
}

#[test]
fn pad_modes_browsing_and_loop_keys_obey_each_chart() {
    for model in MODELS {
        let mut d = model.decoder();
        let input = |status, number| {
            let k = super::Key {
                port: String::new(),
                status,
                number,
            };
            model.native(&k, &super::flx10::Wire::plain(number, 127))
        };
        let name = |s, n| input(s, n).map(|g| g.target).unwrap_or_default();
        assert_eq!(
            name(0x90, 26),
            if model.decks() == 4 { "a.lock" } else { "" }
        );
        assert_eq!(
            name(0x90, 77),
            match model {
                Ddj1000 => "a.double",
                Flx2 => "",
                _ => "a.loop",
            }
        );
        assert_eq!(name(0x96, 70), if model == Flx2 { "" } else { "a.load" });
        assert_eq!(
            name(0x96, 73),
            if model.decks() == 4 { "d.load" } else { "" }
        );
        assert_eq!(
            name(0xb6, 64),
            if model == Flx2 { "" } else { "mix.browse" }
        );
        assert_eq!(
            name(0x97, 0x10),
            if model == Grv6 { "a.vocal" } else { "a.pad1" }
        );
        assert_eq!(
            input(0x97, 0x28).map(|g| g.bank),
            (model == Ddj1000).then_some(Some((2, 1)))
        );
        if model == Grv6 {
            for (n, t) in [
                (0x11, "c.inst"),
                (0x12, "c.drums"),
                (0x14, "c.sendvocal"),
                (0x16, "c.senddrums"),
            ] {
                assert_eq!(name(0x9b, n), t);
            }
            assert!(input(0x9b, 0x13).is_none());
            assert!(input(0x9c, 0x10).is_none());
            assert_eq!(name(0x93, 60), "d.layer");
            assert!(input(0x90, 0).is_none());
        }
        if model == Flx2 {
            assert!(input(0x90, 92).is_none());
            assert!(input(0x97, 0x20).is_none());
            assert_eq!(input(0x99, 0x67).unwrap().bank, Some((6, 0)));
            assert!(input(0xb0, 4).is_none());
        }
        d.reset();
        assert_eq!(d.model(), model);
    }
}

#[test]
fn only_mapped_lamps_are_sent_and_repeated_frames_are_quiet() {
    for model in MODELS {
        let mut lights = model.lights();
        let mut p = Panel::default();
        p.board.decks[0].playing = true;
        p.phones.cue[1] = true;
        lights.draw(p, Preferences::default(), false);
        let initial = lights.packets().to_vec();
        assert!(initial.contains(&[0x90, 11, 127]));
        assert!(initial.contains(&[0x91, 84, 127]));
        assert!(
            initial
                .iter()
                .all(|m| m[0] <= 0x9e && m[1] < 128 && m[2] < 128)
        );
        if model.decks() == 2 {
            assert!(
                !initial
                    .iter()
                    .any(|m| matches!(m[0], 0x92 | 0x93 | 0x9b..=0x9e))
            );
        }
        lights.draw(p, Preferences::default(), false);
        assert!(lights.packets().is_empty());
        lights.invalidate();
        lights.draw(p, Preferences::default(), false);
        assert_eq!(initial, lights.packets());
        lights.dark();
        assert_eq!(lights.packets().len(), initial.len());
        assert!(lights.packets().iter().all(|m| m[2] == 0));
    }
}
