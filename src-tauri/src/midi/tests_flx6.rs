use super::{
    Gesture, Key, Preferences,
    feedback::Panel,
    flx6::{self, Decoder, Driver},
};
use std::time::{Duration, Instant};

fn dispatch(d: &mut Decoder, [s, n, v]: [u8; 3], now: Instant) -> Option<Gesture> {
    let wire = d.decode(s, n, v, now)?;
    let k = Key {
        port: "synthetic".to_owned(),
        status: s,
        number: wire.number,
    };
    d.native(&k, &wire)
}

fn one(s: u8, n: u8, v: u8) -> Option<Gesture> {
    dispatch(&mut Decoder::default(), [s, n, v], Instant::now())
}

fn fader(d: &mut Decoder, s: u8, n: u8, value: u16) -> Option<Gesture> {
    let t = Instant::now();
    assert!(dispatch(d, [s, n, (value >> 7) as u8], t).is_none());
    dispatch(d, [s, n + 32, (value & 127) as u8], t)
}

#[test]
fn names_are_limited_to_the_two_models_and_midi_suffixes() {
    for name in [
        "DDJ-FLX6",
        "2- DDJ-FLX6-GT",
        "DDJ-FLX6 GT MIDI OUT",
        "ddj flx6 midi in",
        "DDJ-FLX6-GT IN",
    ] {
        assert!(flx6::matches_port(name), "{name}");
    }
    for name in [
        "FLX6",
        "DDJ-FLX60",
        "3-DDJ-FLX6-X",
        "Virtual DDJ-FLX6",
        "DDJ-FLX6 MIDI backup",
        "DDJ-FLX10",
    ] {
        assert!(!flx6::matches_port(name), "{name}");
    }
}

#[test]
fn transport_releases_and_layer_edges_cannot_start_a_deck() {
    for i in 0u8..4 {
        let s = 0x90 + i;
        let letter = char::from(b'a' + i);
        for (n, action) in [
            (11, "play"),
            (71, "return"),
            (72, "start"),
            (17, "loopout"),
            (119, "double"),
            (77, "loop"),
            (61, "memory"),
            (88, "sync"),
            (93, "realign"),
            (92, "syncmaster"),
            (96, "range"),
            (84, "cue"),
            (102, "faderplay"),
            (82, "fadercue"),
        ] {
            assert_eq!(one(s, n, 127).unwrap().target, format!("{letter}.{action}"));
            assert!(one(s, n, 0).is_none());
        }
        for (n, action) in [(12, "hold"), (54, "touch"), (103, "touch"), (63, "shift")] {
            for v in [0, 127] {
                let g = one(s, n, v).unwrap();
                assert_eq!(g.target, format!("{letter}.{action}"));
                assert_eq!(g.down, v != 0);
            }
        }
        for (v, action) in [(0, "leave"), (127, "layer")] {
            assert_eq!(one(s, 60, v).unwrap().target, format!("{letter}.{action}"));
            assert!(flx6::continuous(&Key {
                port: String::new(),
                status: s,
                number: 60
            }));
        }
        assert_eq!(
            one(0x96, 70 + i, 127).unwrap().target,
            format!("{letter}.load")
        );
        assert_eq!(
            one(0x96, [88, 89, 96, 97][i as usize], 127).unwrap().target,
            format!("{letter}.copydeck")
        );
    }
}

#[test]
fn every_pad_address_decodes_the_page_and_bank_from_the_bytes() {
    let banks = [
        Some(0),
        Some(1),
        Some(2),
        Some(3),
        Some(4),
        Some(7),
        Some(6),
        None,
    ];
    for s in 0x97u8..=0x9e {
        let side = char::from(b'a' + (s - 0x97) / 2);
        let prefix = if s % 2 == 0 { "shiftpad" } else { "pad" };
        for n in 0u8..128 {
            for v in [0, 127] {
                let g = one(s, n, v);
                let expected = banks[usize::from(n / 16)].filter(|_| n % 16 < 8);
                match expected {
                    Some(bank) => {
                        let g = g.unwrap();
                        assert_eq!(g.target, format!("{side}.{prefix}{}", n % 8 + 1));
                        assert_eq!(g.bank, Some((bank, 0)));
                        assert_eq!(g.down, v != 0);
                    }
                    None => assert!(g.is_none(), "{s:x} {n:x}"),
                }
            }
        }
    }
    // Page 5 disagrees between decimal and MIDI-IN. Use the hex wire column.
    assert_eq!(one(0x90, 0x6b, 127).unwrap().target, "a.bankkey");
    assert!(one(0x90, 0x6f, 127).is_none());
}

#[test]
fn pitch_eq_faders_and_mix_keep_all_fourteen_bits_even_at_zero() {
    for raw in [0, 1, 127, 8191, 8192, 16383] {
        let mut d = Decoder::default();
        for s in 0xb0..=0xb3 {
            let shifted = fader(&mut d, s, 5, raw);
            if matches!(s, 0xb1 | 0xb2) {
                assert!(shifted.is_none());
            } else {
                assert_eq!(shifted.unwrap().value, f64::from(raw) / 16383.);
            }
            for (n, action) in [
                (0, "pitch"),
                (4, "trim"),
                (7, "high"),
                (11, "mid"),
                (15, "low"),
                (19, "fader"),
            ] {
                let g = fader(&mut d, s, n, raw).unwrap();
                assert_eq!(
                    g.target,
                    format!("{}.{action}", char::from(b'a' + (s - 0xb0)))
                );
                assert!(g.fine);
                assert_eq!(g.value, f64::from(raw) / 16383.);
            }
        }
        for (n, action) in [
            (5, "mix.miclevel"),
            (8, "mix.master"),
            (9, "mix.booth"),
            (12, "mix.blend"),
            (13, "mix.phones"),
            (31, "mix.cross"),
            (23, "a.color"),
            (26, "d.color"),
        ] {
            let g = fader(&mut d, 0xb6, n, raw).unwrap();
            assert_eq!(g.target, action);
            assert_eq!(g.value, f64::from(raw) / 16383.);
        }
    }
}

#[test]
fn shifted_master_does_not_write_the_other_layers_lamp() {
    let mut out = Driver::default();
    let p = Panel {
        lead: Some(2),
        ..Panel::default()
    };
    out.draw(p, Preferences::default());
    assert!(out.packets.contains(&[0x92, 92, 127]));
    assert!(out.packets.contains(&[0x90, 92, 0]));
    assert!(
        !out.packets
            .iter()
            .any(|&[s, n, _]| matches!(s, 0x90 | 0x92) && n == 96)
    );
}

#[test]
fn stale_tempo_half_dies_on_layer_leave() {
    let mut d = Decoder::default();
    let now = Instant::now();
    dispatch(&mut d, [0xb0, 0, 127], now);
    dispatch(&mut d, [0x90, 60, 0], now);
    assert!(dispatch(&mut d, [0xb0, 32, 127], now).is_none());
    assert!(fader(&mut d, 0xb0, 0, 8192).is_some());
}

#[test]
fn half_pairs_are_single_use_per_port_per_deck_and_time_bounded() {
    let mut a = Decoder::default();
    let mut b = Decoder::default();
    let now = Instant::now();
    assert!(dispatch(&mut a, [0xb0, 19, 20], now).is_none());
    assert!(dispatch(&mut b, [0xb0, 51, 127], now).is_none());
    assert!(dispatch(&mut a, [0xb1, 51, 127], now).is_none());
    assert!(dispatch(&mut a, [0xb0, 51, 127], now + Duration::from_millis(61)).is_none());
    assert!(dispatch(&mut a, [0xb0, 51, 127], now).is_none());
    assert_eq!(fader(&mut a, 0xb0, 19, 1234).unwrap().target, "a.fader");
    assert!(dispatch(&mut a, [0xb0, 51, 1], now).is_none());
}

#[test]
fn sampler_switch_never_retargets_a_pending_half_or_moves_deck_d() {
    let mut d = Decoder::default();
    let t = Instant::now();
    dispatch(&mut d, [0xb3, 19, 64], t);
    assert!(dispatch(&mut d, [0x93, 13, 127], t).is_none());
    assert!(d.sampler());
    assert!(dispatch(&mut d, [0xb3, 51, 127], t).is_none());
    assert_eq!(
        fader(&mut d, 0xb3, 19, 8192).unwrap().target,
        "mix.samplelevel"
    );
    assert_eq!(
        dispatch(&mut d, [0x93, 84, 127], t).unwrap().target,
        "mix.samplecue"
    );
    assert!(dispatch(&mut d, [0x93, 102, 127], t).is_none());
    assert!(fader(&mut d, 0xb3, 4, 1200).is_none());
    assert!(fader(&mut d, 0xb6, 26, 1200).is_none());
    assert_eq!(fader(&mut d, 0xb3, 0, 0).unwrap().target, "d.pitch");
    assert_eq!(fader(&mut d, 0xb2, 19, 0).unwrap().target, "c.fader");
    assert!(dispatch(&mut d, [0x93, 13, 0], t).is_none());
    assert_eq!(fader(&mut d, 0xb3, 19, 0).unwrap().target, "d.fader");
}

#[test]
fn wheel_and_browse_have_different_relative_encodings() {
    for (n, action) in [
        (33, "bend"),
        (34, "wheel"),
        (35, "bend"),
        (38, "scan"),
        (41, "beatwheel"),
    ] {
        assert!(one(0xb2, n, 64).is_none());
        for raw in [0, 63, 65, 127] {
            let g = one(0xb2, n, raw).unwrap();
            assert_eq!(g.target, format!("c.{action}"));
            assert_eq!(g.value, f64::from(raw) - 64.);
        }
    }
    for (n, v, target, expected) in [
        (64, 127, "mix.browse", -1.),
        (64, 2, "mix.browse", 2.),
        (100, 126, "mix.zoom", -2.),
        (100, 1, "mix.zoom", 1.),
    ] {
        let g = one(0xb6, n, v).unwrap();
        assert_eq!(g.target, target);
        assert_eq!(g.value, expected);
    }
    assert!(one(0xb6, 64, 0).is_none());
}

#[test]
fn fx_select_ignores_old_off_and_unimplemented_features_are_silent() {
    for s in [0x94, 0x95] {
        for n in 112..=114 {
            assert!(one(s, n, 0).is_none());
            let g = one(s, n, 127).unwrap();
            assert_eq!(g.target, "mix.beatselect");
            assert_eq!(g.value, f64::from((s - 0x94) * 3 + n - 112));
        }
        for (index, n) in [28, 29, 30, 31, 20].into_iter().enumerate() {
            assert!(one(s, n, 0).is_none());
            let g = one(s, n, 127).unwrap();
            assert_eq!(g.target, "mix.beattarget");
            assert_eq!(g.value, index as f64);
        }
        for n in [2, 4, 6] {
            assert_eq!(
                fader(&mut Decoder::default(), s + 32, n, 6000)
                    .unwrap()
                    .target,
                "mix.beatdepth"
            );
        }
        for n in [46, 47, 48, 49] {
            assert!(one(s, n, 127).is_none());
        }
    }
    for (s, n) in [
        (0x90, 28),
        (0x90, 62),
        (0x96, 80),
        (0x96, 81),
        (0x96, 82),
        (0x96, 83),
        (0xb4, 8),
        (0xb4, 40),
        (0x97, 112),
        (0x90, 120),
        (0xb6, 3),
    ] {
        assert!(one(s, n, 127).is_none());
    }
}

#[test]
fn feedback_uses_only_binary_note_values_and_the_e1_cc_addresses() {
    let mut out = Driver::default();
    let mut p = Panel::default();
    p.board.beat_fx.step = 4;
    p.board.decks[0].length = 600_000;
    p.board.decks[0].playing = true;
    p.board.decks[0].pos = 43_200.;
    p.phones.cue[1] = true;
    p.phones.master = true;
    p.lead = Some(0);
    p.level[..4].copy_from_slice(&[0., 0.05, 0.5, 1.]);
    p.cue_bits[0] = 0x80;
    out.draw(p, Preferences::default());
    for packet in [
        [0x90, 11, 127],
        [0x90, 92, 127],
        [0x90, 12, 0],
        [0x91, 84, 127],
        [0x96, 99, 127],
        [0xb0, 2, 0],
        [0xb1, 2, 0x26],
        [0xb2, 2, 0x57],
        [0xb3, 2, 0x77],
        [0xbb, 0, 37],
        [0xbb, 1, 0],
        [0xb4, 100, 5],
        [0xb5, 100, 5],
        [0x97, 7, 127],
        [0x98, 7, 127],
        [0x97, 0, 0],
    ] {
        assert!(out.packets.contains(&packet), "{packet:?}");
    }
    out.draw(p, Preferences::default());
    assert!(out.packets.is_empty());
    p.phones.sampler = true;
    out.set_sampler(true);
    out.draw(p, Preferences::default());
    assert!(out.packets.contains(&[0x93, 84, 127]));
    assert!(out.packets.contains(&[0xb3, 2, 0]));
    out.dark();
    assert!(out.packets.contains(&[0xbb, 0, 0]));
    assert!(out.packets.contains(&[0x90, 11, 0]));
    assert!(
        out.packets
            .iter()
            .all(|&[s, _, v]| v == 0 && !matches!(s, 0xb4 | 0xb5))
    );
    out.dark();
    assert!(out.packets.is_empty());
    out.draw(p, Preferences::default());
    assert!(out.packets.contains(&[0x96, 99, 127]));
}

#[test]
fn feedback_covers_every_active_slot_on_both_shift_layers_and_refreshes_after_return() {
    let mut out = Driver::default();
    let mut p = Panel::default();
    for (bank, hardware_group, light) in [
        (0, 0, 27),
        (1, 1, 30),
        (2, 2, 32),
        (3, 3, 34),
        (4, 4, 105),
        (7, 5, 111),
        (6, 6, 109),
        (0, 0, 27),
    ] {
        p.modes.fill(bank);
        out.draw(p, Preferences::default());
        assert!(
            out.packets
                .iter()
                .all(|&[s, n, v]| n < 128 && v < 128 && (s >= 0xb0 || matches!(v, 0 | 127)))
        );
        for s in 0x90..=0x93 {
            assert!(out.packets.contains(&[s, light, 127]));
        }
        for s in 0x97..=0x9e {
            for slot in 0..8 {
                assert!(
                    out.packets
                        .iter()
                        .any(|&[status, n, _]| status == s && n == 16 * hardware_group + slot)
                );
            }
            assert!(
                out.packets
                    .iter()
                    .filter(|&&[status, _, _]| status == s)
                    .all(|&[_, n, _]| n % 16 < 8)
            );
        }
    }
    p.modes[0] = 2;
    p.flash[0] = 16 + 4;
    out.draw(p, Preferences::default());
    assert!(out.packets.contains(&[0x97, 35, 127]));
    for _ in 0..4 {
        out.draw(p, Preferences::default());
    }
    assert!(out.packets.contains(&[0x97, 35, 0]));
}

#[test]
fn meters_wheel_and_beat_lamps_stay_in_range() {
    let mut out = Driver::default();
    let mut p = Panel::default();
    p.board.decks[0].length = 900_000;
    for idx in 0..144 {
        p.board.decks[0].pos = idx as f64 * 1200.;
        p.level[0] = [0., 0.05, 0.2, 0.5, 0.9, 1., f32::NAN, 2.][idx % 8];
        p.board.beat_fx.step = (idx % 9) as u8;
        out.draw(p, Preferences::default());
        for &[s, n, v] in &out.packets {
            match s {
                0x90..=0x9e => assert!(matches!(v, 0 | 127)),
                0xb0..=0xb3 => assert!(n == 2 && matches!(v, 0 | 0x26 | 0x41 | 0x57 | 0x65 | 0x77)),
                0xbb => assert!(n < 4 && v <= 0x48),
                0xb4 | 0xb5 => {
                    assert!(n == 0x64 && v == p.board.beat_fx.step + 1 && (3..=9).contains(&v))
                }
                _ => panic!("undocumented output {s:x} {n:x} {v:x}"),
            }
        }
    }
}
