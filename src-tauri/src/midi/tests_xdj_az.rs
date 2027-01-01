//! Raw XDJ-AZ E1 fixtures. Use the desktop input path, including MIDI Learn,
//! and check the actual packets sent to the controller.
use super::{Instant, Mapping, Model::XdjAz, Preferences, feedback::Panel, learn};
use selecta_engine::HZ;
use std::time::Duration;

fn rig() -> Mapping {
    let mut m = Mapping::default();
    m.flx.insert("controller".into(), XdjAz.decoder());
    m
}

#[test]
fn az_ports_round_trip_and_never_request_ddj_state() {
    for name in [
        "XDJ-AZ",
        "AlphaTheta XDJ-AZ",
        "2 - XDJ-AZ MIDI OUT",
        "xdj_az midi in",
    ] {
        assert_eq!(super::Model::detect(name), Some(XdjAz));
    }
    for name in [
        "XDJ-AZ2",
        "DDJ-AZ",
        "XDJ-XZ",
        "XDJ-AZ display",
        "virtual XDJ-AZ",
    ] {
        assert_eq!(super::Model::detect(name), None);
    }
    assert_eq!(XdjAz.decks(), 4);
    assert!(XdjAz.state_request().is_empty());
    let model = serde_json::to_string(&XdjAz).unwrap();
    assert_eq!(model, "\"XDJ-AZ\"");
    assert_eq!(serde_json::from_str::<super::Model>(&model).unwrap(), XdjAz);
    let map = learn::defaults(XdjAz);
    assert_eq!(map["a.play"], (0x90, 0));
    assert_eq!(map["c.cue"], (0xb4, 72));
    assert_eq!(map["d.pad8"], (0x9c, 57));
    assert_eq!(map["d.fader"], (0xb4, 20));
}

#[test]
fn az_deck_buttons_distinguish_cue_call_jog_and_needle() {
    for (id, name) in ["a", "b", "c", "d"].iter().enumerate() {
        let mut m = rig();
        let mut send = |midi: [u8; 3]| m.parse("controller", &midi);
        let s = 0x90 + id as u8;
        for (note, target) in [
            (0, "play"),
            (1, "hold"),
            (6, "loopin"),
            (7, "loopout"),
            (8, "loop"),
            (10, "memory"),
            (11, "next"),
            (12, "prev"),
            (16, "range"),
            (17, "lock"),
            (18, "vinyl"),
            (19, "reset"),
            (20, "keysync"),
            (21, "layer"),
            (22, "right4"),
            (23, "right16"),
            (24, "left4"),
            (25, "left16"),
            (26, "quantize"),
            (30, "syncmaster"),
            (31, "sync"),
            (32, "touch"),
            (33, "reverse"),
            (44, "slip"),
            (63, "shift"),
            (67, "four"),
            (68, "eight"),
            (71, "realign"),
            (72, "touch"),
            (81, "load"),
            (82, "reverse"),
        ] {
            let press = send([s, note, 127]).unwrap();
            assert_eq!(press.target, format!("{name}.{target}"));
            assert!(press.down);
            assert!(send([s, note, 127]).is_none());
            let release = send([s - 16, note, 80]);
            if matches!(target, "hold" | "touch" | "reverse" | "shift") {
                let end = release.unwrap();
                assert!(!end.down);
                assert_eq!(end.target, press.target);
            } else {
                assert!(release.is_none());
            }
        }
        for n in [13, 38, 54, 60, 84, 88] {
            assert!(send([s, n, 127]).is_none());
        }
        let cc = 0xb0 + id as u8;
        for (n, action) in [(33, "bend"), (34, "wheel"), (38, "scan"), (41, "scan")] {
            for v in [62, 66, 66] {
                let g = send([cc, n, v]).unwrap();
                assert_eq!(g.target, format!("{name}.{action}"));
                assert_eq!(g.value, f64::from(v) - 64.);
            }
            assert!(send([cc, n, 64]).is_none());
        }
        for (n, pos) in [(1, 0.), (64, 0.5), (127, 1.)] {
            let needle = send([cc, 28, n]).unwrap();
            assert_eq!(needle.target, format!("{name}.needle"));
            assert_eq!(needle.value, pos);
        }
        assert!(send([cc, 28, 0]).is_none());
        assert!(send([cc, 100, 127]).is_none());
        assert_eq!(send([cc, 100, 0]).unwrap().target, format!("{name}.leave"));
    }
}

#[test]
fn az_pitch_only_uses_fresh_pairs_and_keeps_the_browser_on_channel_one() {
    let mut decoder = XdjAz.decoder();
    let t = Instant::now();
    assert!(decoder.decode(0xb0, 0, 10, t).is_none());
    assert!(decoder.decode(0xb3, 0, 127, t).is_none());
    assert!(decoder.decode(0xb1, 32, 0, t).is_none());
    let max = decoder.decode(0xb3, 32, 127, t).unwrap();
    assert!(max.fine);
    assert_eq!(max.amount, 1.);
    assert!(
        decoder
            .decode(0xb0, 32, 40, t + Duration::from_millis(61))
            .is_none()
    );
    let mut m = rig();
    let mut send = |midi: [u8; 3]| m.parse("controller", &midi);
    assert!(send([0xb2, 0, 64]).is_none());
    let pitch = send([0xb2, 32, 0]).unwrap();
    assert_eq!(pitch.target, "c.pitch");
    assert!(pitch.fine);
    assert_eq!(pitch.value, 8192. / 16383.);
    for (n, target) in [(79, "mix.browse"), (96, "mix.zoom")] {
        for (raw, delta) in [(1, 1.), (30, 30.), (98, -30.), (127, -1.)] {
            let g = send([0xb0, n, raw]).unwrap();
            assert_eq!(g.target, target);
            assert_eq!(g.value, delta);
        }
        for v in [0, 31, 64, 97] {
            assert!(send([0xb0, n, v]).is_none());
        }
        assert!(send([0xb1, n, 1]).is_none());
    }
    for (n, label) in [
        (50, "mix.backview"),
        (51, "mix.browsepress"),
        (95, "mix.prevpane"),
        (97, "mix.nextpane"),
    ] {
        assert_eq!(send([0x90, n, 127]).unwrap().target, label);
        assert!(send([0x91, n, 127]).is_none());
    }
}

#[test]
fn az_channel_faders_open_upwards_and_cc_buttons_toggle_once() {
    let mut m = rig();
    let mut cc = |n, v| m.parse("controller", &[0xb4, n, v]);
    for (id, targets) in [
        [17, 1, 2, 3, 4, 5, 70, 65],
        [18, 6, 7, 8, 9, 10, 71, 66],
        [19, 12, 14, 15, 21, 22, 72, 67],
        [20, 80, 81, 92, 82, 83, 73, 68],
    ]
    .into_iter()
    .enumerate()
    {
        let side = ['a', 'b', 'c', 'd'][id];
        for (n, target) in targets
            .into_iter()
            .zip(["fader", "trim", "high", "mid", "low", "color"])
        {
            let high = cc(n, 127).unwrap();
            assert_eq!(high.target, format!("{side}.{target}"));
            assert_eq!(high.value, 1.);
            assert!(!high.fine);
            assert_eq!(cc(n, 0).unwrap().value, 1. - high.value);
        }
        let cue = targets[6];
        assert_eq!(cc(cue, 127).unwrap().target, format!("{side}.cue"));
        assert!(cc(cue, 127).is_none());
        assert!(cc(cue, 0).is_none());
        assert!(cc(cue, 127).is_some());
        for (raw, assign) in [(0, -1.), (64, 0.), (127, 1.)] {
            let g = cc(targets[7], raw).unwrap();
            assert_eq!(g.target, format!("{side}.assign"));
            assert_eq!(g.value, assign);
        }
    }
    for (n, target) in [
        (11, "cross"),
        (24, "master"),
        (25, "booth"),
        (26, "phones"),
        (27, "blend"),
        (91, "beatdepth"),
    ] {
        let g = cc(n, 0).unwrap();
        assert_eq!(g.target, format!("mix.{target}"));
        assert_eq!(g.value, 0.);
    }
    for n in [17, 18, 19, 20, 11, 24] {
        for v in [0, 1, 31, 64, 96, 126, 127, 64, 0] {
            assert_eq!(cc(n, v).unwrap().value, f64::from(v) / 127.);
        }
    }
    for (n, target) in [
        (74, "mastercue"),
        (76, "beatminus"),
        (77, "beatplus"),
        (85, "fxnoise"),
        (86, "fxcrush"),
        (87, "fxfilter"),
        (105, "fxspace"),
        (107, "fxdub"),
        (114, "beattoggle"),
    ] {
        assert_eq!(cc(n, 127).unwrap().target, format!("mix.{target}"));
        assert!(cc(n, 127).is_none());
        assert!(cc(n, 0).is_none());
    }
    for (n, dest) in [(34, 2.), (35, 0.), (36, 1.), (37, 3.), (41, 4.), (28, 5.)] {
        let g = cc(n, 127).unwrap();
        assert_eq!(g.target, "mix.beattarget");
        assert_eq!(g.value, dest);
        assert!(cc(n, 0).is_none());
    }
    for (n, effect) in [
        (55, 1.),
        (43, 3.),
        (54, 4.),
        (53, 5.),
        (50, 7.),
        (57, 8.),
        (46, 11.),
    ] {
        let g = cc(n, 127).unwrap();
        assert_eq!(g.target, "mix.beatselect");
        assert_eq!(g.value, effect);
        assert!(cc(n, 0).is_none());
    }
    for n in [30, 31, 39, 40, 75, 79, 106, 116] {
        assert!(cc(n, 127).is_none());
    }
}

#[test]
fn az_pad_rows_decks_shifted_pages_and_releases_use_the_physical_message() {
    let mut m = rig();
    for (id, side) in ["a", "b", "c", "d"].iter().enumerate() {
        for (button, base, shifted, mode, page) in [
            (34, 0, 1, 0, 0),
            (35, 2, 3, 6, 0),
            (36, 4, 8, 1, 0),
            (37, 9, 10, 2, 0),
            (39, 13, 14, 6, 1),
            (40, 15, 16, 7, 0),
            (41, 17, 18, 2, 1),
        ] {
            let select = m
                .parse("controller", &[0x90 + id as u8, button, 127])
                .unwrap();
            let action = match button {
                34 => "bankhot",
                35 => "bankloop",
                36 => "bankfx",
                37 => "bankjump",
                40 => "bankkey",
                _ => "page",
            };
            assert_eq!(select.target, format!("{side}.{action}"));
            assert_eq!(select.bank, Some((mode, page)));
            for (slot, start) in [0, 19, 38, 57, 0, 19, 38, 57].into_iter().enumerate() {
                let status = (if slot < 4 { 0x95 } else { 0x99 }) + id as u8;
                for (n, prefix) in [(start + base, "pad"), (start + shifted, "shiftpad")] {
                    let wire = [status, n, 127];
                    let g = m.parse("controller", &wire).unwrap();
                    assert_eq!(g.target, format!("{side}.{prefix}{}", slot + 1));
                    assert_eq!(g.bank, Some((mode, page)));
                    assert!(g.down);
                    assert!(m.parse("controller", &wire).is_none());
                    let end = m.parse("controller", &[status - 16, n, 0]).unwrap();
                    assert!(!end.down);
                    assert_eq!(end.target, g.target);
                    assert_eq!(end.bank, g.bank);
                }
            }
        }
    }
    for note in [5, 6, 7, 11, 12, 76, 127] {
        assert!(m.parse("controller", &[0x95, note, 127]).is_none());
    }
}

#[test]
fn az_lamps_and_jog_position_follow_routed_decks_then_clear() {
    let mut lights = XdjAz.lights();
    let mut panel = Panel::default();
    let d = &mut panel.board.decks[7];
    d.length = 480000;
    d.playing = true;
    d.pos = HZ * 1.5;
    d.marks.cue = HZ * 0.75;
    d.lock = true;
    d.sync = true;
    panel.cue_bits[7] = 1 << 7;
    panel.quant[7] = true;
    panel.lead = Some(7);
    panel.project([0, 1, 2, 7]);
    lights.draw(panel, Preferences::default(), false);
    let first = lights.packets().to_vec();
    for n in [0, 17, 26, 30, 31, 34, 81] {
        assert!(first.contains(&[0x93, n, 127]), "note {n}");
    }
    assert!(first.contains(&[0x9c, 57, 57]));
    assert!(first.contains(&[0x9c, 58, 57]));
    assert!(
        first
            .windows(2)
            .any(|p| p == [[0xbd, 3, 2], [0xbd, 35, 44]])
    );
    assert!(
        first
            .windows(2)
            .any(|p| p == [[0xbd, 7, 1], [0xbd, 39, 22]])
    );
    assert!(
        first
            .windows(2)
            .any(|p| p == [[0xbd, 4, 127], [0xbd, 36, 127]])
    );
    assert!(first.iter().all(|[s, n, v]| *n < 128
        && *v < 128
        && match s {
            0x90..=0x93 => matches!(n,0|1|6..=8|17..=20|26|30|31|33..=37|39..=41|44|69|81|82),
            0x95..=0x9c => *n < 76,
            0xbd => matches!(n,0..=7|32..=39),
            _ => false,
        }));
    lights.draw(panel, Preferences::default(), false);
    assert!(lights.packets().is_empty());
    panel.board.decks[3].pos += HZ / 200.;
    lights.draw(panel, Preferences::default(), false);
    assert_eq!(lights.packets(), [[0xbd, 3, 2], [0xbd, 35, 45]]);
    panel.board.decks[3].pos = HZ * 1.8;
    lights.draw(panel, Preferences::default(), false);
    assert_eq!(lights.packets(), [[0xbd, 3, 0], [0xbd, 35, 0]]);
    lights.dark();
    assert!(lights.packets().contains(&[0x93, 0, 0]));
    assert!(
        lights
            .packets()
            .windows(2)
            .any(|p| p == [[0xbd, 7, 127], [0xbd, 39, 127]])
    );
    lights.draw(panel, Preferences::default(), false);
    assert_eq!(lights.packets().len(), first.len());
}

fn learn_pad(target: &str, status: u8, note: u8) -> Mapping {
    let mut m = rig();
    m.learn = Some(learn::Session::fixture(target, "controller"));
    assert!(m.parse("controller", &[status, note, 127]).is_none());
    assert!(m.parse("controller", &[status - 16, note, 64]).is_none());
    m.accept_fixture();
    m
}

#[test]
fn az_learn_same_slot_keeps_pad_fx_and_its_release() {
    let mut m = learn_pad("a.pad1", 0x95, 4);
    let on = m.parse("controller", &[0x95, 4, 127]).unwrap();
    assert!(matches!(on.target.as_str(), "a.pad1" | "a.padhold1"));
    assert_eq!(on.bank, Some((1, 0)));
    assert!(on.down);
    assert!(m.parse("controller", &[0x95, 4, 127]).is_none());
    let off = m.parse("controller", &[0x85, 4, 64]).unwrap();
    assert!(!off.down);
    assert_eq!((off.target, off.bank), (on.target, on.bank));
}

#[test]
fn az_learn_held_pad_preserves_other_banks_on_the_same_slot() {
    let mut m = learn_pad("d.padhold8", 0x9c, 61);
    for (note, bank) in [
        (57, (0, 0)),
        (59, (6, 0)),
        (66, (2, 0)),
        (72, (7, 0)),
        (74, (2, 1)),
    ] {
        let hit = m
            .parse("controller", &[0x9c, note, 127])
            .expect("unassigned pad bank");
        assert_eq!(hit.target, "d.pad8");
        assert_eq!(hit.bank, Some(bank));
        assert!(hit.down);
        m.parse("controller", &[0x8c, note, 0]);
    }
    let down = m.parse("controller", &[0x9c, 61, 127]).unwrap();
    assert_eq!(down.bank, Some((1, 0)));
    let up = m.parse("controller", &[0x9c, 61, 0]).unwrap();
    assert_eq!(up.bank, down.bank);
    assert!(!up.down);
}

#[test]
fn az_learn_same_slot_keeps_native_page_and_mode() {
    let mut m = learn_pad("b.pad3", 0x96, 55);
    let jump = m.parse("controller", &[0x96, 55, 127]).unwrap();
    assert_eq!(jump.target, "b.pad3");
    assert_eq!(jump.bank, Some((2, 1)));
    let hot = m.parse("controller", &[0x96, 38, 127]).unwrap();
    assert_eq!(hot.target, "b.pad3");
    assert_eq!(hot.bank, Some((0, 0)));
}
