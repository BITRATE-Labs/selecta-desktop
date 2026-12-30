//! The address fixture is independent of the Rust mappings and contains
//! both halves of every fader, every switch byte and all 256 pad addresses.
use super::super::{Preferences, feedback::Panel};
use super::*;
use std::collections::BTreeSet;

fn key(status: u8, number: u8) -> Key {
    Key {
        port: "fixture".into(),
        status,
        number,
    }
}

fn message(d: &mut Decoder, [s, n, v]: [u8; 3], now: Instant) -> Option<Gesture> {
    let w = d.decode(s, n, v, now)?;
    native(&key(s, w.number), &w)
}

fn press(s: u8, n: u8) -> Gesture {
    message(&mut Decoder::default(), [s, n, 127], Instant::now())
        .unwrap_or_else(|| panic!("No action at {s:02X} {n:02X}"))
}

#[test]
fn matches_only_flx4() {
    for name in [
        "DDJ-FLX4",
        "2- DDJ-FLX4",
        "DDJ-FLX4 MIDI IN",
        "ddj flx4 out",
    ] {
        assert!(matches_port(name), "{name}");
    }
    for name in [
        "DDJ-FLX40",
        "DDJ-FLX4A",
        "DDJ-FLX10",
        "DDJ-FLX6",
        "DDJ-FLX4 backup",
        "Virtual DDJ-FLX4",
    ] {
        assert!(!matches_port(name), "{name}");
    }
}

#[test]
fn deck_notes_cannot_turn_into_layer_or_part_commands() {
    for (s, deck) in [(0x90, "a"), (0x91, "b")] {
        for (n, action) in [
            (0x0b, "play"),
            (0x0e, "return"),
            (0x0c, "hold"),
            (0x48, "start"),
            (0x3f, "shift"),
            (0x36, "touch"),
            (0x67, "touch"),
            (0x10, "loopin"),
            (0x4c, "half"),
            (0x11, "loopout"),
            (0x4e, "double"),
            (0x4d, "four"),
            (0x50, "loop"),
            (0x51, "prev"),
            (0x3e, "prevhot"),
            (0x53, "next"),
            (0x3d, "nexthot"),
            (0x58, "sync"),
            (0x5c, "syncmaster"),
            (0x60, "range"),
            (0x54, "cue"),
            (0x68, "quantize"),
            (0x66, "faderplay"),
            (0x52, "fadercue"),
            (0x1b, "bankhot"),
            (0x1e, "bankfx"),
            (0x20, "bankjump"),
            (0x22, "banksampler"),
            (0x69, "bankkeyboard"),
            (0x6b, "bankfx2"),
            (0x6d, "bankloop"),
            (0x6f, "bankkey"),
        ] {
            let g = press(s, n);
            assert_eq!(g.target, format!("{deck}.{action}"));
            assert!(g.down);
            let off = message(&mut Decoder::default(), [s, n, 0], Instant::now());
            if matches!(action, "hold" | "touch" | "shift") {
                let released = off.unwrap();
                assert!(!released.down);
                assert_eq!(released.target, g.target);
            } else {
                assert!(
                    off.is_none(),
                    "Repeated action on release at {s:02X} {n:02X}"
                );
            }
        }
    }
}

#[test]
fn every_pad_has_its_own_bank_shift_and_release_but_no_page_two() {
    let now = Instant::now();
    let mut decoder = Decoder::default();
    for (s, action) in [
        (0x97, "a.pad"),
        (0x98, "a.shiftpad"),
        (0x99, "b.pad"),
        (0x9a, "b.shiftpad"),
    ] {
        for bank in 0..8 {
            for slot in 0..8 {
                for v in [127, 0] {
                    let n = bank * 16 + slot;
                    let g = message(&mut decoder, [s, n, v], now).unwrap();
                    assert_eq!(g.target, format!("{action}{}", slot + 1));
                    assert_eq!(g.bank, Some((bank, 0)));
                    assert_eq!(g.down, v == 127);
                    assert!(message(&mut decoder, [s, n + 8, v], now).is_none());
                }
            }
        }
    }
}

#[test]
fn deck_mixer_and_mic_controls_preserve_both_bytes() {
    let now = Instant::now();
    let mut d = Decoder::default();
    for (s, n, action) in [
        (0xb0, 0x00, "a.pitch"),
        (0xb1, 0x00, "b.pitch"),
        (0xb0, 0x04, "a.trim"),
        (0xb1, 0x04, "b.trim"),
        (0xb0, 0x07, "a.high"),
        (0xb1, 0x07, "b.high"),
        (0xb0, 0x0b, "a.mid"),
        (0xb1, 0x0b, "b.mid"),
        (0xb0, 0x0f, "a.low"),
        (0xb1, 0x0f, "b.low"),
        (0xb0, 0x13, "a.fader"),
        (0xb1, 0x13, "b.fader"),
        (0xb4, 0x02, "mix.beatdepth"),
        (0xb6, 0x05, "mix.miclevel"),
        (0xb6, 0x08, "mix.master"),
        (0xb6, 0x0c, "mix.blend"),
        (0xb6, 0x0d, "mix.phones"),
        (0xb6, 0x17, "a.color"),
        (0xb6, 0x18, "b.color"),
        (0xb6, 0x1f, "mix.cross"),
    ] {
        for raw in [0u16, 1, 127, 128, 8191, 8192, 8193, 16383] {
            assert!(message(&mut d, [s, n, (raw >> 7) as u8], now).is_none());
            let low = [s, n + 32, (raw & 127) as u8];
            let g = message(&mut d, low, now).unwrap();
            assert_eq!(g.target, action);
            assert_eq!(g.value, f64::from(raw) / 16383.);
            assert!(g.fine);
            assert!(message(&mut d, low, now).is_none());
        }
    }
    let mut other = Decoder::default();
    assert!(message(&mut d, [0xb1, 0x13, 48], now).is_none());
    assert!(message(&mut other, [0xb1, 0x33, 1], now).is_none());
    assert!(message(&mut d, [0xb0, 0x33, 1], now).is_none());
    assert!(message(&mut d, [0xb1, 0x33, 1], now + Duration::from_millis(61)).is_none());
}

#[test]
fn jog_and_browser_use_different_signed_counts() {
    let now = Instant::now();
    let mut decoder = Decoder::default();
    for (s, side) in [(0xb0, "a"), (0xb1, "b")] {
        for (n, action) in [
            (0x21, "bend"),
            (0x22, "wheel"),
            (0x23, "bend"),
            (0x29, "scan"),
        ] {
            for (v, expected) in [(0x41, 1.), (0x3d, -3.), (0, -64.)] {
                let g = message(&mut decoder, [s, n, v], now).unwrap();
                assert_eq!(g.target, format!("{side}.{action}"));
                assert_eq!(g.value, expected);
            }
            assert!(message(&mut decoder, [s, n, 64], now).is_none());
        }
    }
    // Shift + turn zooms the waveforms one step per detent.
    for (n, v, target, expected) in [
        (0x40, 1, "mix.browse", 1.),
        (0x40, 127, "mix.browse", -1.),
        (0x64, 2, "mix.zoom", 2.),
        (0x64, 126, "mix.zoom", -2.),
    ] {
        let g = message(&mut decoder, [0xb6, n, v], now).unwrap();
        assert_eq!(g.target, target);
        assert_eq!(g.value, expected);
    }
    for v in [0, 64] {
        assert!(message(&mut decoder, [0xb6, 0x40, v], now).is_none());
    }
}

#[test]
fn select_fx_once_only_after_a_complete_valid_switch_sequence() {
    let now = Instant::now();
    let mut d = Decoder::default();
    for (a, b, expected) in [(127, 0, 0.), (0, 127, 1.), (127, 127, 4.), (127, 0, 0.)] {
        for msg in [[0x94, 0x10, a], [0x94, 0x11, 0], [0x95, 0x10, 0]] {
            assert!(message(&mut d, msg, now).is_none());
        }
        let g = message(&mut d, [0x95, 0x11, b], now).unwrap();
        assert_eq!(g.target, "mix.beattarget");
        assert_eq!(g.value, expected);
        assert!(continuous(&key(0x95, 0x11)));
        assert!(message(&mut d, [0x95, 0x11, b], now).is_none());
    }
    for msgs in [
        [
            [0x94, 0x10, 0],
            [0x94, 0x11, 0],
            [0x95, 0x10, 0],
            [0x95, 0x11, 0],
        ],
        [
            [0x94, 0x10, 127],
            [0x95, 0x10, 0],
            [0x94, 0x11, 0],
            [0x95, 0x11, 127],
        ],
        [
            [0x94, 0x10, 127],
            [0x94, 0x11, 127],
            [0x95, 0x10, 0],
            [0x95, 0x11, 127],
        ],
        [
            [0x94, 0x10, 127],
            [0x94, 0x11, 0],
            [0x95, 0x10, 0],
            [0x95, 0x11, 64],
        ],
    ] {
        for msg in msgs {
            assert!(message(&mut d, msg, now).is_none());
        }
    }
    for msg in [[0x94, 0x10, 127], [0x94, 0x11, 0], [0x95, 0x10, 0]] {
        assert!(message(&mut d, msg, now).is_none());
    }
    assert!(message(&mut d, [0x95, 0x11, 127], now + Duration::from_millis(61)).is_none());
}

#[test]
fn mixer_browser_and_effect_keys_are_independent() {
    for (s, n, target) in [
        (0x96, 0x41, "mix.browsepush"),
        (0x96, 0x42, "mix.view"),
        (0x96, 0x46, "a.load"),
        (0x96, 0x47, "b.load"),
        (0x96, 0x68, "a.copydeck"),
        (0x96, 0x7a, "b.copydeck"),
        (0x96, 0x63, "mix.mastercue"),
        (0x96, 0x78, "mix.samplecue"),
        (0x94, 0x4a, "mix.beatminus"),
        (0x94, 0x66, "mix.beatminus"),
        (0x94, 0x4b, "mix.beatplus"),
        (0x94, 0x6b, "mix.beatplus"),
        (0x94, 0x47, "mix.beattoggle"),
        (0x94, 0x43, "mix.beattoggle"),
        (0x95, 0x47, "mix.beattoggle"),
        (0x95, 0x43, "mix.beattoggle"),
        (0x96, 0x01, "mix.smartfader"),
        (0x96, 0x09, "mix.shiftsmartfader"),
        (0x96, 0x6d, "mix.mobilemono"),
    ] {
        assert_eq!(press(s, n).target, target);
    }
    for (code, value) in [(0x63, 1.), (0x64, -1.)] {
        let g = press(0x94, code);
        assert_eq!(g.target, "mix.beatcycle");
        assert_eq!(g.value, value);
    }
    let off = message(&mut Decoder::default(), [0x96, 0x6d, 0], Instant::now()).unwrap();
    assert!(!off.down);
    assert_eq!(off.target, "mix.mobilemono");
}

#[test]
fn smart_cfx_toggles_once_and_shift_selects_the_next_effect() {
    for (n, action) in [(0x00, "mix.colortoggle"), (0x08, "mix.colorcycle")] {
        let mut decoder = Decoder::default();
        let now = Instant::now();
        let g = message(&mut decoder, [0x96, n, 127], now).unwrap();
        assert_eq!(g.target, action);
        assert_eq!(g.value, 1.);
        assert!(message(&mut decoder, [0x96, n, 0], now).is_none());
    }
}

#[test]
fn smart_cfx_lamp_tracks_filter_and_every_effect_after_reconnect() {
    use selecta_engine::ColorFx;
    let mut driver = Driver::default();
    let mut p = Panel::default();
    for fx in ColorFx::ALL {
        p.board.fx = fx;
        driver.invalidate();
        let value = if fx == ColorFx::Off { 0 } else { 127 };
        driver.draw(p, Preferences::default());
        assert!(driver.packets.contains(&[0x96, 0, value]), "{fx:?}");
        p.board.fx = ColorFx::Off;
        driver.draw(p, Preferences::default());
        if value != 0 {
            assert_eq!(driver.packets, [[0x96, 0, 0]]);
        } else {
            assert!(driver.packets.is_empty());
        }
    }
}

fn reference(which: &str) -> BTreeSet<[u8; 2]> {
    let mut set = BTreeSet::new();
    for line in include_str!("e1.txt").lines() {
        let mut cols = line.split_whitespace();
        if cols.next() != Some(which) {
            continue;
        }
        let mut numbers = cols.map(|c| u8::from_str_radix(c, 16).unwrap());
        let s = numbers.next().unwrap();
        for n in numbers {
            assert!(set.insert([s, n]));
        }
    }
    set
}

#[test]
fn e1_complete_input_address_space_with_no_extras() {
    let now = Instant::now();
    let mut seen = BTreeSet::new();
    for status in (0x90..=0x9f).chain(0xb0..=0xbf) {
        for n in 0..128 {
            let mut d = Decoder::default();
            if message(&mut d, [status, n, 127], now).is_some() {
                seen.insert([status, n]);
            } else if status >= 0xb0
                && n < 32
                && let Some(g) = message(&mut d, [status, n + 32, 127], now)
                && g.fine
            {
                seen.extend([[status, n], [status, n + 32]]);
            }
        }
    }
    let mut d = Decoder::default();
    let selector = [
        [0x94, 0x10, 127],
        [0x94, 0x11, 0],
        [0x95, 0x10, 0],
        [0x95, 0x11, 127],
    ];
    let mut count = 0;
    for [s, n, v] in selector {
        count += usize::from(message(&mut d, [s, n, v], now).is_some());
        seen.insert([s, n]);
    }
    assert_eq!(count, 1);
    assert_eq!(seen.len(), 397);
    assert_eq!(seen, reference("in"));
}

#[test]
fn e1_feedback_addresses_levels_and_load_pulses() {
    let mut driver = Driver::default();
    let mut p = Panel::default();
    let prefs = Preferences::default();
    let mut seen = BTreeSet::new();
    for side in 0..2 {
        p.board.decks[side].length = 480_000;
        p.board.decks[side].marks.bpm = 120.;
        p.board.decks[side].playing = side == 0;
        p.phones.cue[side] = side == 1;
    }
    p.cue_bits[0] = 1 << 7;
    p.bend_only[1] = true;
    p.pages[1] = 1;
    p.level[0] = 1.;
    for bank in 0..8 {
        p.modes = [bank; selecta_engine::DECKS];
        driver.draw(p, prefs);
        if bank == 0 {
            for packet in [
                [0x90, 0x0b, 127],
                [0x91, 0x0b, 0],
                [0x91, 0x54, 127],
                [0x90, 0x17, 127],
                [0x91, 0x17, 0],
                [0xb0, 2, 127],
                [0x97, 7, 127],
                [0x98, 7, 127],
                [0x9f, 0, 127],
                [0x9f, 1, 127],
            ] {
                assert!(driver.packets.contains(&packet), "{packet:02X?}");
            }
        } else {
            assert!(!driver.packets.iter().any(|p| p[0] == 0x9f));
        }
        for &[s, n, v] in &driver.packets {
            assert!(matches!(v, 0 | 127) || s >= 0xb0);
            seen.insert([s, n]);
        }
        driver.draw(p, prefs);
        assert!(driver.packets.is_empty(), "unchanged panel retransmitted");
    }
    assert_eq!(seen.len(), 304);
    assert_eq!(seen, reference("out"));
    p.board.decks[1].rev += 1;
    driver.draw(p, prefs);
    assert_eq!(driver.packets, [[0x9f, 1, 127]]);
    for (peak, wire) in [
        (0.02, 0x26),
        (0.1, 0x41),
        (0.3, 0x57),
        (0.6, 0x65),
        (1.1, 0x7f),
        (0., 0),
    ] {
        p.level[1] = peak;
        driver.draw(p, prefs);
        assert_eq!(driver.packets, [[0xb1, 2, wire]]);
    }
    driver.dark();
    for [s, n, v] in driver.packets {
        assert!(seen.contains(&[s, n]));
        assert_ne!(s, 0x9f);
        assert_eq!(v, if n == 0x17 && s <= 0x91 { 127 } else { 0 });
    }
}

#[test]
fn pad_feedback_tracks_the_live_bank_without_false_cues() {
    let mut driver = Driver::default();
    let mut p = Panel::default();
    let prefs = Preferences::default();
    p.board.decks[0].length = 480_000;
    p.board.decks[0].marks.bpm = 120.;
    p.modes[0] = 2;
    p.flash[0] = 19;
    driver.draw(p, prefs);
    assert!(driver.packets.contains(&[0x97, 0x22, 0]));
    p.flash[0] += 16;
    driver.draw(p, prefs);
    assert_eq!(driver.packets, [[0x97, 0x22, 127], [0x98, 0x22, 127]]);
    p.modes[0] = 0;
    driver.draw(p, prefs);
    assert!(driver.packets.contains(&[0x97, 0x02, 0]));
    p.board.sampler.mask = 1 << 2;
    p.board.decks[0].key_pad = 3;
    p.board.decks[0].loop_out = 96_000.;
    p.board.decks[0].key_shift = -2;
    for (mode, fx) in [(1, 3), (3, 0), (4, 0), (5, 19), (6, 0), (7, 0)] {
        p.modes[0] = mode;
        p.board.decks[0].pad_fx = fx;
        driver.draw(p, prefs);
        for s in [0x97, 0x98] {
            let n = (mode << 4) + 2;
            assert!(driver.packets.contains(&[s, n, 127]), "mode {mode}");
            assert!(driver.packets.contains(&[s, n + 1, 0]), "mode {mode}");
        }
    }
}
