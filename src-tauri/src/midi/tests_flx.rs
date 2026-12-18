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
            (0x65, "keysync"),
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
            (0x5a, "drop"),
            (0x4a, "link"),
            (0x15, "reverse"),
            (0x35, "quantize"),
            (0x40, "slip"),
            (0x5e, "left4"),
            (0x5f, "right4"),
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
    assert_eq!(input(0xb6, 0x64, 98).value, -150.);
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
        modes: [2; 4],
        pages: [0, 1, 0, 1],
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
        modes: [2, 0, 6, 2],
        pages: [0, 1, 0, 1],
        ..Default::default()
    };
    for d in &mut p.board.decks {
        d.length = 48000 * 131;
        d.marks.bpm = 174.;
        d.marks.cue = 24000.;
        d.pos = 61. * 48000.;
        d.playing = true;
    }
    p.key = [1, 2, 3, 4];
    p.board.decks[2].key_shift = -2;
    p.board.decks[2].tempo_lock = true;
    p.level = [0.5; 4];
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
            .any(|v| v[1] > 127 || v[2] > 127 || v[0] == 0xb6 || v[0] == 0x96 && v[1] == 99)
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
        ("B", 23),
        ("?", 0),
        ("0A", 0),
    ] {
        assert_eq!(feedback::key(raw), code, "{raw}")
    }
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
            panel.modes = [mode; 4];
            panel.pages = [page; 4];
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
        level: [0.25; 4],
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
