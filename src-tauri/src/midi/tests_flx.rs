use super::*;
fn registered() -> Mapping {
    let mut s = Mapping::default();
    s.flx.entry("flx".into()).or_default();
    s
}
#[test]
fn only_an_unambiguous_flx10_name_matches() {
    for name in [
        "DDJ-FLX10",
        "2- DDJ-FLX10",
        "DDJ-FLX10 MIDI IN",
        "DDJ-FLX10 OUT",
    ] {
        assert!(flx10::matches_port(name))
    }
    for name in [
        "DDJ-FLX1",
        "DDJ-FLX100",
        "Unknown",
        "virtual DDJ-FLX10",
        "DDJ-FLX10 backup",
        // Windows MIDI Services names a second endpoint like this.
        "MIDIIN2 (DDJ-FLX10)",
    ] {
        assert!(!flx10::matches_port(name))
    }
}
#[test]
fn native_pair_is_per_deck_and_device() {
    let mut s = registered();
    assert!(s.parse("flx", &[0xb0, 19, 32]).is_none());
    assert!(s.parse("flx", &[0xb2, 19, 64]).is_none());
    assert!(s.parse("another", &[0xb0, 51, 7]).is_none());
    assert_eq!(
        s.parse("flx", &[0xb2, 51, 1]).unwrap().value,
        8193. / 16383.
    );
    let g = s.parse("flx", &[0xb0, 51, 127]).unwrap();
    assert_eq!(g.target, "a.fader");
    assert!(g.fine);
    assert_eq!(g.value, 4223. / 16383.);
    assert!(s.parse("flx", &[0xb0, 51, 7]).is_none());
}

fn input(a: u8, b: u8, c: u8) -> Gesture {
    registered()
        .parse("flx", &[a, b, c])
        .unwrap_or_else(|| panic!("{a:x} {b:x} {c:x}"))
}
fn decoded(status: u8, n: u8, raw: u16) -> Gesture {
    let mut s = registered();
    assert!(s.parse("flx", &[status, n, (raw >> 7) as u8]).is_none());
    s.parse("flx", &[status, n + 32, (raw & 127) as u8])
        .unwrap()
}
#[test]
fn all_eight_pad_banks_and_both_pages_are_explicit_even_after_a_layer_change() {
    let mut s = registered();
    for side in 0..4 {
        let letter = ["a", "b", "c", "d"][side as usize];
        for n in 0..128 {
            for shift in [false, true] {
                let status = 0x97 + side * 2 + u8::from(shift);
                let g = s.parse("flx", &[status, n, 127]).unwrap();
                let prefix = if shift { "shiftpad" } else { "pad" };
                assert_eq!(g.target, format!("{letter}.{prefix}{}", (n % 8) + 1));
                assert!(g.down);
                assert_eq!(g.bank, Some((n / 16, u8::from(n % 16 >= 8))));
                assert!(s.parse("flx", &[status, n, 10]).is_none());
                let off = s.parse("flx", &[status - 16, n, 88]).unwrap();
                assert!(!off.down);
                assert_eq!(off.bank, g.bank);
            }
        }
        let page1 = input(0x90 + side, 0x26, 127);
        let page2 = input(0x90 + side, 0x2e, 127);
        assert_eq!(page1.bank, Some((2, 0)));
        assert_eq!(page2.bank, Some((2, 1)));
    }
}
#[test]
fn e1_deck_and_browser_controls_cover_four_independent_layers() {
    for side in 0..4 {
        let letter = ["a", "b", "c", "d"][side as usize];
        for (n, target) in [
            (0x0b, "play"),
            (0x0c, "hold"),
            (0x36, "touch"),
            (0x58, "sync"),
            (0x5c, "syncmaster"),
            (0x41, "reset"),
            (0x60, "range"),
            // E1 D8: Key Sync press, long press, and Shift for Master Tempo.
            (0x65, "keysync"),
            (0x1a, "keyreset"),
            (0x64, "lock"),
            (0x51, "prev"),
            (61, "prevhot"),
            (62, "nexthot"),
            (73, "markcue"),
            (66, "markdrop"),
            (67, "guidance"),
            (0x53, "next"),
            (0x10, "loopin"),
            (0x11, "loopout"),
            (0x14, "four"),
            (0x4c, "half"),
            (0x4d, "double"),
            (0x59, "return"),
            // Shift + Play returns to the cue, Shift + Cue to the track start.
            (71, "return"),
            (72, "start"),
            (0x5a, "drop"),
            (0x4a, "link"),
            (0x15, "reverse"),
            (0x35, "quantize"),
            (0x40, "slip"),
            (0x5e, "left4"),
            (0x5f, "right4"),
            (0x61, "left16"),
            (0x62, "right16"),
            (0x54, "cue"),
        ] {
            assert_eq!(
                input(0x90 + side, n, 127).target,
                format!("{letter}.{target}")
            );
        }
        assert_eq!(
            input(0x96, 0x46 + side, 127).target,
            format!("{letter}.load")
        );
        assert_eq!(
            input(0x96, [93, 109, 94, 111][side as usize], 127).target,
            format!("{letter}.copydeck")
        );
        for n in [0x21, 0x22, 0x23] {
            assert_eq!(input(0xb0 + side, n, 0x41).value, 1.);
            assert_eq!(input(0xb0 + side, n, 0x3e).value, -2.);
            assert!(registered().parse("flx", &[0xb0 + side, n, 64]).is_none())
        }
        for (n, value) in [(22, -1.), (29, 0.), (24, 1.)] {
            assert_eq!(input(0x90 + side, n, 127).value, value)
        }
    }
    assert_eq!(input(0x96, 102, 127).target, "mix.prevpane");
    assert_eq!(input(0x96, 104, 127).target, "mix.nextpane");
    assert_eq!(input(0xb6, 0x40, 127).value, -1.);
    assert_eq!(input(0xb6, 0x40, 30).value, 30.);
    assert_eq!(input(0xb6, 0x64, 98).value, -30.);
    for value in [0, 31, 64, 97] {
        assert!(registered().parse("flx", &[0xb6, 0x40, value]).is_none());
    }
}
#[test]
fn all_high_resolution_controls_preserve_every_low_bit_and_true_detents() {
    let mut controls = vec![
        (0xb4, 2, "mix.beatdepth".to_owned()),
        (0xb6, 31, "mix.cross".into()),
        (0xb6, 3, "mix.samplelevel".into()),
        (0xb6, 8, "mix.master".into()),
        (0xb6, 12, "mix.blend".into()),
        (0xb6, 13, "mix.phones".into()),
    ];
    for side in 0..4 {
        let letter = ["a", "b", "c", "d"][side as usize];
        controls.push((0xb6, 23 + side, format!("{letter}.color")));
        for (n, name) in [
            (0, "pitch"),
            (5, "pitch"),
            (4, "trim"),
            (7, "high"),
            (11, "mid"),
            (15, "low"),
            (19, "fader"),
        ] {
            controls.push((0xb0 + side, n, format!("{letter}.{name}")))
        }
    }
    for (status, n, target) in controls {
        for raw in [0, 1, 127, 128, 8190, 8191, 8192, 8193, 16382, 16383] {
            let g = decoded(status, n, raw);
            assert!(g.fine);
            assert_eq!(g.target, target);
            assert_eq!((g.value * 16383.).round() as u16, raw);
            assert_eq!(flx10::bipolar(g.value) == 0., (8191..=8192).contains(&raw));
            if target.ends_with(".pitch") && matches!(raw, 0 | 16383) {
                assert_eq!(
                    flx10::bipolar(g.value) * 100.,
                    if raw == 0 { -100. } else { 100. }
                );
            }
        }
    }
    let mut decoder = flx10::Decoder::default();
    let now = Instant::now();
    assert!(decoder.decode(176, 19, 10, now).is_none());
    assert!(
        decoder
            .decode(176, 51, 29, now + std::time::Duration::from_millis(61))
            .is_none()
    );
}
#[test]
fn a_learned_fader_replaces_both_bytes_after_restart_until_cleared() {
    let mut map = registered();
    map.learn = Some(super::learn::Session::fixture("b.fader", "spare"));
    assert!(map.parse("spare", &[0xb0, 22, 60]).is_none());
    map.accept_fixture();
    let mut after = registered();
    after.controls = serde_json::from_slice(&serde_json::to_vec(&map.controls).unwrap()).unwrap();
    assert!(after.parse("flx", &[0xb1, 19, 1]).is_none());
    assert!(after.parse("flx", &[0xb1, 51, 0]).is_none());
    assert_eq!(
        after.parse("spare", &[0xb0, 22, 110]).unwrap().target,
        "b.fader"
    );
    assert!(after.parse("flx", &[0xb0, 19, 127]).is_none());
    assert_eq!(
        after.parse("flx", &[0xb0, 51, 127]).unwrap().target,
        "a.fader"
    );
    for n in [82, 93, 102] {
        assert!(after.parse("flx", &[0x91, n, 127]).is_none());
        assert!(after.parse("flx", &[0x91, n, 0]).is_none());
        assert!(after.parse("flx", &[0x90, n, 127]).is_some());
    }
    after.controls.remove("b.fader");
    for n in [82, 93, 102] {
        assert!(after.parse("flx", &[0x91, n, 127]).is_some());
    }
    assert!(after.parse("flx", &[0xb1, 19, 1]).is_none());
    assert_eq!(
        after.parse("flx", &[0xb1, 51, 1]).unwrap().target,
        "b.fader"
    );
    assert!(after.parse("spare", &[0xb0, 22, 46]).is_none());
}
#[test]
fn effect_selectors_never_toggle_on_zero_and_release_ignores_velocity() {
    for n in 0x10..=0x16 {
        let g = input(0x94, n, 0x7f);
        assert_eq!(g.target, "mix.beattarget");
        assert_eq!(g.value, (n - 16) as f64)
    }
    for n in 0x20..=0x2d {
        let g = input(0x94, n, 0x7f);
        assert_eq!(g.target, "mix.beatselect");
        assert_eq!(g.value, (n - 32) as f64)
    }
    for (n, name) in ["space", "dub", "crush", "pitch", "noise", "filter"]
        .iter()
        .enumerate()
    {
        assert_eq!(input(0x96, n as u8, 127).target, format!("mix.fx{name}"));
    }
    let mut m = registered();
    for n in [0x0b, 0x0c, 0x36, 0x15] {
        assert!(m.parse("flx", &[0x92, n, 127]).unwrap().down);
        assert!(m.parse("flx", &[0x92, n, 120]).is_none());
        let release = m.parse("flx", &[0x82, n, 99]);
        assert_eq!(release.is_some(), n != 0x0b);
        assert!(release.is_none_or(|g| !g.down));
    }
    for n in 0x10..=0x2d {
        assert!(m.parse("flx", &[0x94, n, 0]).is_none())
    }
    assert!(!Preferences::default().fader_start);
    for (n, action) in [
        (102, "a.faderplay"),
        (93, "a.fadersync"),
        (82, "a.fadercue"),
    ] {
        assert_eq!(m.parse("flx", &[0x90, n, 127]).unwrap().target, action);
        assert!(m.parse("flx", &[0x90, n, 127]).is_none());
        assert!(m.parse("flx", &[0x90, n, 0]).is_none());
    }
}
#[test]
fn jump_feedback_follows_the_users_order_on_each_page_and_shift_reverses_it() {
    let mut p = feedback::Panel {
        modes: [2; selecta_engine::DECKS],
        pages: [0, 1, 0, 1, 0, 0, 0, 0],
        jumps: [
            [64, 16, 4, 1, -1, -4, -16, -64],
            [-8, -4, -2, -1, 1, 2, 4, 8],
        ],
        ..Default::default()
    };
    let mut leds = feedback::Driver::default();
    leds.draw(p, Preferences::default());
    assert!(leds.packets.contains(&[0x97, 0x20, 9]));
    assert!(leds.packets.contains(&[0x97, 0x27, 41]));
    assert!(leds.packets.contains(&[0x99, 0x28, 41]));
    assert!(leds.packets.contains(&[0x99, 0x2f, 9]));
    p.shift[0] = true;
    leds.draw(p, Preferences::default());
    assert_eq!(leds.packets.len(), 8);
    assert!(leds.packets.contains(&[0x97, 0x20, 41]));
    assert!(leds.packets.contains(&[0x97, 0x27, 9]));
}
#[test]
fn e1_output_packets_include_paired_values_only_and_no_master_meter() {
    let mut p = feedback::Panel {
        camelot: true,
        modes: [2, 0, 6, 2, 0, 0, 0, 0],
        pages: [0, 1, 0, 1, 0, 0, 0, 0],
        ..Default::default()
    };
    for d in &mut p.board.decks {
        d.length = 48000 * 131;
        d.marks.bpm = 174.;
        d.marks.cue = 24000.;
        d.pos = 61. * 48000.;
        d.playing = true;
    }
    p.key = [1, 2, 3, 4, 0, 0, 0, 0];
    p.board.decks[2].key_shift = -2;
    p.board.decks[2].tempo_lock = true;
    p.level = [0.5; selecta_engine::DECKS];
    p.cue_bits[1] = 1 << 9;
    p.phones.cue[2] = true;
    p.board.decks[3].sync = true;
    p.board.decks[3].leader = 0;
    // A named sync source is separate from the single tempo master.
    p.board.decks[3].explicit_sync = true;
    p.lead = Some(1);
    let mut out = feedback::Driver::default();
    let pref = Preferences::default();
    out.draw(p, pref);
    let has = |s, n, v| out.packets.contains(&[s, n, v]);
    for i in 0..4u8 {
        assert!(has(0x9f, 0x18 + i, if i == 1 { 127 } else { 0 }));
        assert!(has(0x90 + i, 92, if i == 1 { 127 } else { 0 }));
        assert!(has(0x90 + i, 0x0b, 127) && has(0xbf, 9 + i, 1));
        assert!(has(0xbf, 0x14 + i, 13) && has(0xbf, 0x34 + i, 76));
        assert!(has(0xbf, 0x18 + i, 39) && has(0xbf, 0x38 + i, 8));
        assert!(has(0xbf, 0x1c + i, 0) && has(0xbf, 0x3c + i, 100));
        assert!(has(0xbf, 0x42 + 2 * i, 1) && has(0xbf, 0x43 + 2 * i, 1));
        assert!(has(0xb0 + i, 0x49, i + 1));
        assert!(has(0x9f, 0x5d + i, 0));
        // A free fader parked at zero must not look locked.
        assert!(has(0x90 + i, 65, if i == 2 { 127 } else { 0 }));
        for (alternate, normal) in [
            (26, 101),
            (75, 27),
            (76, 20),
            (77, 20),
            (80, 20),
            (96, 65),
            (120, 88),
        ] {
            let note = |n| {
                out.packets
                    .iter()
                    .find(|x| x[0] == 0x90 + i && x[1] == n)
                    .unwrap()[2]
            };
            assert_eq!(note(normal), note(alternate));
        }
        for color in 0..6 {
            let note = |n| {
                out.packets
                    .iter()
                    .find(|x| x[0] == 0x96 && x[1] == n)
                    .unwrap()[2]
            };
            assert_eq!(note(color), note(color + 8));
        }
        assert!(has(0xb0 + i, 2, 111));
    }
    assert!(has(0x92, 84, 127) && has(0xb2, 0x4a, 11));
    assert!(has(0x9f, 0x1f, 127) && has(0x9f, 0x5b, 127));
    assert!(has(0x99, 9, 9) && has(0x9d, 0x28, 41));
    assert!(
        !out.packets
            .iter()
            .any(|v| v[1] > 127 || v[2] > 127 || v[0] == 0xb6)
    );
    out.draw(p, pref);
    assert!(out.packets.is_empty());
    p.board.decks[0].marks.bpm = 174.1;
    out.draw(p, pref);
    // The follower is now running 174.1/174 of the original speed.
    // Speed becomes 5002. The lock light follows the latch independently.
    assert_eq!(
        out.packets,
        [
            [0xbf, 20, 13],
            [0xbf, 52, 77],
            [0xbf, 23, 13],
            [0xbf, 55, 77],
            [0xbf, 27, 39],
            [0xbf, 59, 10]
        ]
    );
    out.draw(
        p,
        Preferences {
            remaining: true,
            ..pref
        },
    );
    assert!(out.packets.contains(&[0xbf, 0x43, 10]));
    out.dark();
    assert!(out.packets.contains(&[0x90, 11, 0]));
    assert!(out.packets.contains(&[0x9f, 0x60, 127]));
    out.dark();
    assert!(out.packets.is_empty());
}

#[test]
fn master_cue_lamp_tracks_monitor_state_on_connect_toggle_and_reconnect() {
    let mut p = feedback::Panel::default();
    let mut out = feedback::Driver::default();
    out.draw(p, Preferences::default());
    assert!(out.packets.contains(&[0x96, 99, 0]));
    p.phones.master = true;
    out.draw(p, Preferences::default());
    assert_eq!(out.packets, vec![[0x96, 99, 127]]);
    out.draw(p, Preferences::default());
    assert!(out.packets.is_empty());
    out = feedback::Driver::default();
    out.draw(p, Preferences::default());
    assert!(out.packets.contains(&[0x96, 99, 127]));
    p.phones.master = false;
    out.draw(p, Preferences::default());
    assert_eq!(out.packets, vec![[0x96, 99, 0]]);
}
#[test]
fn key_notation_reaches_loaded_decks_on_change_on_reconnect_and_by_repeat() {
    let mut p = feedback::Panel {
        camelot: true,
        key: [18; selecta_engine::DECKS],
        ..Default::default()
    };
    for d in &mut p.board.decks {
        d.length = 48000;
    }
    let burst = |v: u8| {
        let mut all: Vec<_> = (0..4).map(|i| [0x90 + i, 0x5b, v]).collect();
        all.insert(if v == 0 { 0 } else { 4 }, [0x9f, 0x5b, v]);
        all.extend((0..4).map(|i| [0xb0 + i, 0x49, 18]));
        all
    };
    let pref = Preferences::default();
    let mut out = feedback::Driver::default();
    out.draw(p, pref);
    // The format comes before the key it applies to.
    let at = |out: &feedback::Driver, m: [u8; 3]| out.packets.iter().position(|x| *x == m);
    for i in 0..4 {
        assert!(at(&out, [0x90 + i, 0x5b, 127]).unwrap() < at(&out, [0xb0 + i, 0x49, 18]).unwrap());
    }
    out.draw(p, pref);
    assert!(out.packets.is_empty());
    p.camelot = false;
    out.draw(p, pref);
    assert_eq!(out.packets, burst(0));
    p.camelot = true;
    out.draw(p, pref);
    assert_eq!(out.packets, burst(127));
    // A flag the screens missed while starting is repeated, once per interval.
    let mut repeats = 0;
    for _ in 0..64 {
        out.draw(p, pref);
        if !out.packets.is_empty() {
            assert_eq!(out.packets, burst(127));
            repeats += 1;
        }
    }
    assert_eq!(repeats, 1);
    // Closing and opening the port sends everything again.
    out.dark();
    out.draw(p, pref);
    assert!(burst(127).iter().all(|m| out.packets.contains(m)));
    // The hardware check steps through the public readings of the flag.
    for (step, shared, deck) in [(1, 127, 0), (2, 0, 127), (3, 127, 127), (4, 0, 0)] {
        p.key_step = step;
        out.draw(p, pref);
        assert!(out.packets.contains(&[0x9f, 0x5b, shared]));
        assert!(out.packets.contains(&[0x90, 0x5b, deck]));
        // Whichever channel asks for Camelot speaks last.
        let last = out.packets.iter().rfind(|m| m[1] == 0x5b && m[0] < 0xa0);
        assert_eq!(last.unwrap()[2], shared.max(deck));
    }
    let hid: Vec<bool> = (1..=5)
        .map(|key_step| feedback::Panel { key_step, ..p }.notation().hid)
        .collect();
    assert_eq!(hid, [true, true, true, true, false]);
}
#[test]
fn jog_key_code_uses_relative_minor_pairs() {
    for (raw, code) in [
        ("8B", 1),
        ("C", 1),
        ("Am", 2),
        ("8a", 2),
        ("D♭", 3),
        ("3B", 3),
        ("A#m", 4),
        ("C♯m", 10),
        ("12A", 10),
        ("9m", 18),
        ("1d", 1),
        ("12m", 12),
        ("13m", 0),
        ("B", 23),
        ("?", 0),
        ("0A", 0),
    ] {
        assert_eq!(feedback::key(raw), code, "{raw}")
    }
}

#[test]
fn fast_browse_preserves_turns_reversals_and_load_order() {
    let m = Midi::new(PathBuf::from("work/unopened/MIDI.json"));
    for _ in 0..80 {
        m.navigate("browse", 0, 1);
    }
    m.navigate("browse", 0, -1);
    m.navigate("load", 2, 0);
    m.navigate("browse", 0, -2);
    let commands = m.drain(true);
    assert_eq!(commands.len(), 4);
    assert_eq!(commands[0].value, 80);
    assert_eq!(commands[1].value, -1);
    assert_eq!(commands[2].op, "load");
    assert_eq!(commands[2].side, 2);
    assert_eq!(commands[3].value, -2);
}

#[test]
fn stale_browser_messages_are_discarded_as_a_unit_after_a_window_stall_or_review() {
    let m = Midi::new(PathBuf::from("work/unopened/MIDI.json"));
    m.navigate("browse", 0, 2);
    m.navigate("load", 1, 0);
    m.navigation.lock()[0].0 = Instant::now() - std::time::Duration::from_millis(500);
    assert!(m.drain(true).is_empty());
    m.navigate("load", 0, 0);
    assert!(m.drain(false).is_empty());
    assert!(m.drain(true).is_empty());
    m.navigate("browse", 0, -2);
    m.navigate("load", 2, 0);
    let turn = m.drain(true);
    assert_eq!(turn.len(), 2);
    assert_eq!(turn[0].value, -2);
    assert_eq!(turn[1].side, 2);
    assert!(m.drain(true).is_empty());
}

#[test]
fn e1_profile_addresses() {
    use std::collections::BTreeMap;
    let mut inputs = BTreeMap::new();
    for channel in 0..16u8 {
        for status in [0x90 + channel, 0xb0 + channel] {
            for number in 0..128u8 {
                let mut m = registered();
                let first = m.parse("flx", &[status, number, 127]);
                if let Some(g) = first {
                    inputs.insert((u16::from(status) << 8) | u16::from(number), g.target);
                } else if status >= 0xb0
                    && number < 32
                    && let Some(g) = m.parse("flx", &[status, number + 32, 127])
                    && g.fine
                {
                    for byte in [number, number + 32] {
                        let prev = inputs
                            .insert((u16::from(status) << 8) | u16::from(byte), g.target.clone());
                        assert!(prev.is_none(), "Ambiguous CC {byte}");
                    }
                }
            }
        }
    }
    let mut outputs = std::collections::BTreeSet::new();
    let mut panel = feedback::Panel::default();
    for d in &mut panel.board.decks {
        d.length = 480000;
        d.marks.bpm = 174.;
    }
    for mode in 0..8 {
        for page in 0..2 {
            let mut driver = feedback::Driver::default();
            panel.modes = [mode; selecta_engine::DECKS];
            panel.pages = [page; selecta_engine::DECKS];
            driver.draw(panel, Preferences::default());
            for &[status, n, v] in &driver.packets {
                assert!(v < 128 && n < 128);
                outputs.insert((u16::from(status) << 8) | u16::from(n));
            }
        }
    }
    // Every normal and shifted pad on every layer, across all modes and pages.
    for status in 0x97..=0x9eu16 {
        for note in 0..128 {
            let id = (status << 8) | note;
            assert!(inputs.contains_key(&id) && outputs.contains(&id));
        }
    }
    assert_eq!(inputs.len(), 1611);
    assert!(outputs.remove(&0x9663), "Master Cue mirror outside E1");
    // E1 gives the key format channels 1 to 4 but status 9F. The audit follows
    // the status column, so the channel reading counts as outside it.
    for id in 0x9000..=0x9300u16 {
        if id & 0xff == 0 {
            assert!(
                outputs.remove(&(id | 0x5b)),
                "Key format on the deck channel"
            );
        }
    }
    assert_eq!(outputs.len(), 1423);
    if std::env::var_os("SELECTA_DESKTOP_E1_AUDIT").is_some() {
        println!(
            "FLX10_AUDIT={}",
            serde_json::json!({"inputs":inputs,"outputs":outputs})
        );
    }
}

#[test]
fn all_part_and_input_controls_are_bound_to_the_correct_layers() {
    let mut m = registered();
    for deck in 0..4u8 {
        let name = ["a", "b", "c", "d"][deck as usize];
        for (n, action) in [
            (13, "drums"),
            (14, "vocal"),
            (15, "inst"),
            (57, "parteq"),
            (120, "realign"),
            (112, "repeatleft"),
            (113, "repeatright"),
        ] {
            let msg = m.parse("flx", &[0x90 + deck, n, 127]).unwrap();
            assert_eq!(msg.target, format!("{name}.{action}"));
            assert!(m.parse("flx", &[0x90 + deck, n, 127]).is_none());
            let off = m.parse("flx", &[0x80 + deck, n, 70]);
            assert_eq!(off.is_some(), matches!(n, 112 | 113));
        }
        for (n, action) in [(36, "splitdrums"), (40, "splitvocal"), (44, "splitinst")] {
            assert_eq!(
                input(0x96, n + deck, 127).target,
                format!("{name}.{action}")
            )
        }
        for ch in 85..=87 {
            assert!(m.parse("flx", &[0x90 + deck, ch, 0]).is_none());
            let g = m.parse("flx", &[0x90 + deck, ch, 127]).unwrap();
            assert_eq!(g.target, format!("{name}.input"));
            assert_eq!(g.value, (ch - 85) as f64)
        }
        if deck >= 2 {
            for raw in [0, 127, 0] {
                let g = m.parse("flx", &[0x90 + deck, 70, raw]).unwrap();
                assert_eq!(g.target, format!("{name}.line"));
                assert_eq!(g.down, raw != 0);
            }
        }
    }
    for (n, action) in [
        (27, "sendvocal"),
        (28, "senddrums"),
        (29, "sendinst"),
        (30, "solovocal"),
        (31, "solodrums"),
        (32, "soloinst"),
    ] {
        assert_eq!(input(0x96, n, 127).target, format!("mix.{action}"));
    }
    for n in 106..=108 {
        assert!(m.parse("flx", &[0x96, n, 0]).is_none());
        let g = input(0x96, n, 127);
        assert_eq!((g.target, g.value), ("mix.mic".into(), (n - 106) as f64));
    }
    for (n, action) in [(7, "michigh"), (9, "booth"), (15, "miclow")] {
        assert!(m.parse("flx", &[0xb6, n, 64]).is_none());
        let g = m.parse("flx", &[0xb6, n + 32, 0]).unwrap();
        assert!(g.fine);
        assert_eq!(g.target, format!("mix.{action}"));
    }
}
#[test]
fn shifted_light_only_marks_the_isolated_part_and_led_state_follows_the_mix() {
    let mut p = feedback::Panel::default();
    for d in &mut p.board.decks {
        d.length = 4000;
    }
    p.board.decks[0].parts = 5;
    p.board.decks[2].parts = 2;
    p.board.decks[0].part_eq = true;
    p.board.beat_fx.parts = 4;
    let mut d = feedback::Driver::default();
    d.draw(p, Preferences::default());
    for packet in [
        [0x90, 13, 127],
        [0x90, 14, 0],
        [0x90, 15, 127],
        [0x90, 57, 127],
        [0x96, 40, 127],
        [0x96, 42, 0],
        [0x96, 27, 0],
        [0x96, 29, 127],
        [0x96, 32, 127],
    ] {
        assert!(d.packets.contains(&packet), "{packet:?}");
    }
    d.draw(p, Preferences::default());
    assert!(d.packets.is_empty());
}

#[test]
fn separate_controller_edits_never_restore_a_stale_form() {
    let parse = |value| serde_json::from_str::<Setting>(value).unwrap();
    let mut prefs = Preferences::default();
    for change in [
        r#"{"remaining":true}"#,
        r#"{"fader_start":true}"#,
        r#"{"fader_start":false}"#,
        r#"{"ticks":2100}"#,
        r#"{"ticks":2400}"#,
    ] {
        prefs = parse(change).apply(prefs).unwrap();
        assert!(prefs.remaining);
    }
    assert!(prefs.automatic && prefs.feedback && !prefs.fader_start);
    assert_eq!(prefs.ticks, 2400);
    assert!(parse(r#"{"ticks":0}"#).apply(prefs).is_err());
    assert!(
        serde_json::from_value::<Setting>(serde_json::to_value(Preferences::default()).unwrap())
            .is_err()
    );
    let stored = serde_json::to_vec(&prefs).unwrap();
    let saved: Preferences = serde_json::from_slice(&stored).unwrap();
    assert!(saved.remaining && !saved.fader_start && saved.ticks == 2400);
}

#[test]
fn an_external_strip_owns_its_meter_until_usb_returns() {
    let mut p = feedback::Panel {
        level: [0.25; selecta_engine::DECKS],
        ..Default::default()
    };
    let mut driver = feedback::Driver::default();
    driver.draw(p, Preferences::default());
    assert!(driver.packets.contains(&[0xb2, 2, 95]));
    p.external[2] = true;
    p.level[2] = 1.;
    driver.draw(p, Preferences::default());
    assert!(!driver.packets.iter().any(|row| row[..2] == [0xb2, 2]));
    p.external[2] = false;
    p.level[2] = 0.25;
    driver.draw(p, Preferences::default());
    assert!(driver.packets.contains(&[0xb2, 2, 95]));
    p.external[2] = true;
    driver.draw(p, Preferences::default());
    driver.dark();
    assert!(!driver.packets.iter().any(|row| row[..2] == [0xb2, 2]));
}

// The reply a DDJ-FLX10 sent to its state request on a real unit. Opposite
// switch positions arrive as notes, faders and knobs as 14-bit pairs.
const FLX10_STATE: [[u8; 3]; 121] = [
    [0xb0, 0x00, 0x41],
    [0xb0, 0x20, 0x33],
    [0xb2, 0x00, 0x41],
    [0xb2, 0x20, 0x33],
    [0xb3, 0x00, 0x2d],
    [0xb3, 0x20, 0x68],
    [0xb0, 0x04, 0x3f],
    [0xb0, 0x24, 0x67],
    [0xb1, 0x04, 0x42],
    [0xb1, 0x24, 0x4d],
    [0xb2, 0x04, 0x46],
    [0xb2, 0x24, 0x76],
    [0xb3, 0x04, 0x36],
    [0xb3, 0x24, 0x54],
    [0xb0, 0x07, 0x3f],
    [0xb0, 0x27, 0x5f],
    [0xb1, 0x07, 0x40],
    [0xb1, 0x27, 0x00],
    [0xb2, 0x07, 0x40],
    [0xb2, 0x27, 0x00],
    [0xb3, 0x07, 0x3f],
    [0xb3, 0x27, 0x1d],
    [0xb0, 0x0b, 0x3e],
    [0xb0, 0x2b, 0x6b],
    [0xb1, 0x0b, 0x40],
    [0xb1, 0x2b, 0x42],
    [0xb2, 0x0b, 0x40],
    [0xb2, 0x2b, 0x53],
    [0xb3, 0x0b, 0x3f],
    [0xb3, 0x2b, 0x6f],
    [0xb0, 0x0f, 0x60],
    [0xb0, 0x2f, 0x00],
    [0xb1, 0x0f, 0x7b],
    [0xb1, 0x2f, 0x1a],
    [0xb2, 0x0f, 0x00],
    [0xb2, 0x2f, 0x00],
    [0xb3, 0x0f, 0x6d],
    [0xb3, 0x2f, 0x2b],
    [0xb6, 0x17, 0x40],
    [0xb6, 0x37, 0x00],
    [0xb6, 0x18, 0x40],
    [0xb6, 0x38, 0x00],
    [0xb6, 0x19, 0x40],
    [0xb6, 0x39, 0x00],
    [0xb6, 0x1a, 0x3e],
    [0xb6, 0x3a, 0x7b],
    [0xb0, 0x13, 0x7f],
    [0xb0, 0x33, 0x7f],
    [0xb1, 0x13, 0x00],
    [0xb1, 0x33, 0x00],
    [0xb2, 0x13, 0x00],
    [0xb2, 0x33, 0x00],
    [0xb3, 0x13, 0x00],
    [0xb3, 0x33, 0x00],
    [0xb6, 0x1f, 0x43],
    [0xb6, 0x3f, 0x28],
    [0xb4, 0x02, 0x15],
    [0xb4, 0x22, 0x0f],
    [0xb6, 0x03, 0x40],
    [0xb6, 0x23, 0x7a],
    [0xb6, 0x07, 0x61],
    [0xb6, 0x27, 0x36],
    [0xb6, 0x0f, 0x3e],
    [0xb6, 0x2f, 0x28],
    [0x94, 0x13, 0x7f],
    [0x90, 0x55, 0x7f],
    [0x91, 0x55, 0x7f],
    [0x92, 0x55, 0x7f],
    [0x93, 0x55, 0x7f],
    [0x92, 0x46, 0x00],
    [0x93, 0x46, 0x00],
    [0x90, 0x1d, 0x7f],
    [0x91, 0x1d, 0x7f],
    [0x92, 0x16, 0x7f],
    [0x93, 0x1d, 0x7f],
    [0x94, 0x21, 0x7f],
    [0x92, 0x3c, 0x00],
    [0x90, 0x3c, 0x7f],
    [0x93, 0x3c, 0x00],
    [0x91, 0x3c, 0x7f],
    [0x96, 0x1b, 0x00],
    [0x96, 0x1c, 0x00],
    [0x96, 0x1d, 0x00],
    [0x90, 0x3a, 0x7f],
    [0x91, 0x3a, 0x7f],
    [0x92, 0x3a, 0x7f],
    [0x93, 0x3a, 0x7f],
    [0x90, 0x3b, 0x00],
    [0x91, 0x3b, 0x00],
    [0x92, 0x3b, 0x00],
    [0x93, 0x3b, 0x00],
    [0x96, 0x1a, 0x00],
    [0x96, 0x00, 0x00],
    [0x96, 0x01, 0x00],
    [0x96, 0x02, 0x00],
    [0x96, 0x03, 0x00],
    [0x96, 0x04, 0x00],
    [0x96, 0x05, 0x00],
    [0x96, 0x19, 0x00],
    [0x94, 0x46, 0x00],
    [0xb4, 0x30, 0x19],
    [0xb4, 0x31, 0x19],
    [0xb4, 0x32, 0x19],
    [0xb4, 0x33, 0x19],
    [0xb4, 0x34, 0x0f],
    [0xb4, 0x35, 0x14],
    [0xb4, 0x37, 0x1e],
    [0xb4, 0x38, 0x1e],
    [0xb4, 0x36, 0x55],
    [0xb4, 0x39, 0x19],
    [0xb4, 0x3a, 0x14],
    [0xb4, 0x3b, 0x14],
    [0xb4, 0x3c, 0x55],
    [0xb4, 0x3d, 0x55],
    [0x94, 0x60, 0x00],
    [0xb4, 0x50, 0x09],
    [0xb4, 0x70, 0x30],
    [0xb6, 0x04, 0x40],
    [0x92, 0x4e, 0x7f],
    [0xb1, 0x00, 0x2d],
    [0xb1, 0x20, 0x68],
];
#[test]
fn state_reply_sets_switches_selectors_and_faders_without_pressing_anything() {
    assert_eq!(
        Model::Flx10.state_request(),
        Some(
            &[
                0xf0, 0x00, 0x40, 0x05, 0x00, 0x00, 0x04, 0x01, 0x00, 0x03, 0x01, 0xf7
            ][..]
        )
    );
    let mut s = registered();
    let mut got = BTreeMap::new();
    for msg in FLX10_STATE {
        if let Some(g) = s.parse("flx", &msg) {
            got.insert(g.target, g.value);
        }
    }
    for (target, value) in [
        ("a.assign", 0.),
        ("b.assign", 0.),
        ("c.assign", -1.),
        ("d.assign", 0.),
        ("a.input", 0.),
        ("b.input", 0.),
        ("c.input", 0.),
        ("d.input", 0.),
        ("a.fader", 1.),
        ("b.fader", 0.),
        ("c.fader", 0.),
        ("d.fader", 0.),
        ("mix.cross", (0x43 * 128 + 0x28) as f64 / 16383.),
        ("a.trim", (0x3f * 128 + 0x67) as f64 / 16383.),
        ("d.low", (0x6d * 128 + 0x2b) as f64 / 16383.),
    ] {
        assert_eq!(got.get(target), Some(&value), "{target}");
    }
    // A position report never acts as a button press or a fader start.
    for target in got.keys() {
        let action = target.split_once('.').unwrap().1;
        assert!(
            !matches!(
                action,
                "play" | "hold" | "faderplay" | "fadercue" | "fadersync" | "load"
            ),
            "{target}"
        );
    }
    // A second report of the same positions still applies.
    let again = FLX10_STATE
        .iter()
        .filter_map(|m| s.parse("flx", m))
        .filter(|g| g.target.ends_with(".assign") || g.target.ends_with(".input"))
        .count();
    assert_eq!(again, 8);
}
#[test]
fn shifted_browse_zooms_one_step_per_detent() {
    let mut s = registered();
    for (n, v, target, value) in [
        (64, 1, "mix.browse", 1.),
        (64, 127, "mix.browse", -1.),
        (100, 2, "mix.zoom", 2.),
        (100, 126, "mix.zoom", -2.),
    ] {
        let g = s.parse("flx", &[0xb6, n, v]).unwrap();
        assert_eq!((g.target.as_str(), g.value), (target, value));
    }
}
#[test]
fn flx_busy_then_released_toasts_once_each_way() {
    use runtime::Link::{Absent, Busy, Connected};
    let busy = Busy("DDJ-FLX10".into());
    let live = Connected("DDJ-FLX10".into());
    // Rekordbox holds the port at start, every rescan sees it busy.
    let toast = busy.announce(&Absent).unwrap();
    assert!(toast.contains("Close any application"), "{toast}");
    assert_eq!(busy.announce(&busy), None);
    // Rekordbox closes: the next rescan connects.
    assert_eq!(
        live.announce(&busy).as_deref(),
        Some("DDJ-FLX10 connected.")
    );
    assert_eq!(live.announce(&live), None);
    // Plugged in or powered on late: it simply works, no toast.
    assert_eq!(live.announce(&Absent), None);
    assert_eq!(Absent.announce(&live), None);
    // Taken again after a loss (another app grabbed it on replug).
    assert!(busy.announce(&Absent).is_some());
}

#[test]
fn all_color_lamps_start_dark_and_follow_bypass() {
    let mut driver = feedback::Driver::default();
    let mut panel = feedback::Panel::default();
    let prefs = Preferences::default();
    driver.draw(panel, prefs);
    for i in 0..6 {
        assert!(driver.packets.contains(&[0x96, i, 0]));
    }
    for (i, fx) in [2, 3, 4, 5, 6, 1].into_iter().enumerate() {
        panel.board.fx = selecta_engine::ColorFx::ALL[fx];
        driver.draw(panel, prefs);
        assert!(driver.packets.contains(&[0x96, i as u8, 127]));
        panel.board.fx = selecta_engine::ColorFx::Off;
        driver.draw(panel, prefs);
        assert!(driver.packets.contains(&[0x96, i as u8, 0]));
    }
}

#[test]
fn a_mic_switch_left_on_never_opens_the_mic_when_the_controller_connects() {
    let dir = tempfile::tempdir().unwrap();
    let desk = crate::desk::Desk::new(
        dir.path().join("Data"),
        dir.path().to_owned(),
        "flx10-switch".into(),
    )
    .unwrap();
    desk.midi.test_ports();
    let send = |v| desk.dispatch(v).unwrap();
    send(serde_json::json!({"cmd": "audio", "choice":
        {"main": "", "phones": "", "pair": 0, "microphone": "Test microphone"}}));
    let see = || {
        let s = send(serde_json::json!({"cmd": "snapshot"}));
        (
            s["audio"]["local"]["mic"].as_u64().unwrap(),
            s["warning"].as_str().unwrap_or_default().to_owned(),
        )
    };
    // 106 to 108 are the switch's Off, On and Talkover.
    let switch = |n| desk.midi.feed(&desk, "lab-flx", &[0x96, n, 127]).unwrap();
    desk.midi.pickup.lock().begin_dump();
    switch(107);
    std::thread::sleep(std::time::Duration::from_millis(200));
    let (mic, warning) = see();
    assert_eq!(mic, 0);
    assert!(
        warning.contains("Flip the mic switch off and on"),
        "{warning}"
    );
    // The answer is over. Now it is a hand on the switch.
    std::thread::sleep(std::time::Duration::from_millis(900));
    switch(106);
    switch(107);
    let end = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while see().0 != 1 {
        assert!(std::time::Instant::now() < end, "the mic never opened");
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    // A later answer, such as after a light setting, leaves it on air.
    desk.midi.pickup.lock().begin_dump();
    switch(107);
    assert_eq!(see(), (1, String::new()));
    // The hand that turns it off in that same second is obeyed.
    switch(106);
    assert_eq!(see().0, 0);
    // On from the screen with the switch at Off: the answer changes nothing.
    send(serde_json::json!({"cmd": "local_audio", "name": "mic", "side": 0, "value": 1}));
    desk.midi.pickup.lock().begin_dump();
    switch(106);
    assert_eq!(see().0, 1);
}
