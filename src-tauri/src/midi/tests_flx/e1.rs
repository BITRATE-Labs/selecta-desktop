//! E1 address inventory and packet checks for a simulated four-deck panel.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn playing_panel() -> feedback::Panel {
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
    p.guidance = true;
    p.board.decks[3].sync = true;
    p.board.decks[3].leader = 0;
    // A named sync source is separate from the single tempo master.
    p.board.decks[3].explicit_sync = true;
    p.lead = Some(1);
    p
}

fn lamp(out: &feedback::Driver, status: u8, n: u8) -> u8 {
    out.packets
        .iter()
        .find(|x| x[0] == status && x[1] == n)
        .unwrap()[2]
}

fn paired_lamps(out: &feedback::Driver, i: u8) {
    for (alternate, normal) in [
        (26, 101),
        (75, 27),
        (76, 20),
        (77, 20),
        (80, 20),
        (96, 65),
        (120, 88),
    ] {
        let note = |n| lamp(out, 0x90 + i, n);
        assert_eq!(note(normal), note(alternate));
    }
    for color in 0..6 {
        let note = |n| lamp(out, 0x96, n);
        assert_eq!(note(color), note(color + 8));
    }
}

fn deck_packets(out: &feedback::Driver, i: u8) {
    let has = |s, n, v| out.packets.contains(&[s, n, v]);
    assert!(has(0x9f, 0x18 + i, if i == 1 { 127 } else { 0 }));
    assert!(has(0x90 + i, 92, if i == 1 { 127 } else { 0 }));
    assert!(has(0x90 + i, 67, 127) && has(0x90 + i, 74, 0));
    assert!(has(0x90 + i, 0x0b, 127) && has(0xbf, 9 + i, 1));
    assert!(has(0xbf, 0x14 + i, 13) && has(0xbf, 0x34 + i, 76));
    assert!(has(0xbf, 0x18 + i, 7) && has(0xbf, 0x38 + i, 104));
    assert!(has(0xbf, 0x1c + i, 0) && has(0xbf, 0x3c + i, 100));
    assert!(has(0xbf, 0x42 + 2 * i, 1) && has(0xbf, 0x43 + 2 * i, 1));
    assert!(has(0xb0 + i, 0x49, i + 1));
    assert!(has(0x9f, 0x5d + i, 0));
    // A free fader parked at zero must not look locked.
    assert!(has(0x90 + i, 65, if i == 2 { 127 } else { 0 }));
    paired_lamps(out, i);
    assert!(has(0xb0 + i, 2, 111));
}

pub(super) fn initial_packets(out: &feedback::Driver) {
    let has = |s, n, v| out.packets.contains(&[s, n, v]);
    for i in 0..4u8 {
        deck_packets(out, i);
    }
    assert!(has(0x92, 84, 127) && has(0xb2, 0x4a, 11));
    assert!(has(0x9f, 0x1f, 127) && has(0x9f, 0x5b, 127));
    assert!(has(0x99, 9, 9) && has(0x9d, 0x28, 41));
    assert!(
        !out.packets
            .iter()
            .any(|v| v[1] > 127 || v[2] > 127 || v[0] == 0xb6)
    );
}

pub(super) fn check_follow_speed(
    out: &mut feedback::Driver,
    mut p: feedback::Panel,
    pref: Preferences,
) {
    p.board.decks[0].marks.bpm = 174.1;
    out.draw(p, pref);
    // The follower is now running 174.1/174 of the original speed.
    // Speed becomes 1001, +0.1%. The lock light follows the latch independently.
    assert_eq!(
        out.packets,
        [
            [0xbf, 20, 13],
            [0xbf, 52, 77],
            [0xbf, 23, 13],
            [0xbf, 55, 77],
            [0xbf, 27, 7],
            [0xbf, 59, 105]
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
}

fn collect_address(inputs: &mut BTreeMap<u16, String>, status: u8, number: u8) {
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
            let prev = inputs.insert((u16::from(status) << 8) | u16::from(byte), g.target.clone());
            assert!(prev.is_none(), "Ambiguous CC {byte}");
        }
    }
}

pub(super) fn inputs() -> BTreeMap<u16, String> {
    let mut inputs = BTreeMap::new();
    for channel in 0..16u8 {
        for status in [0x90 + channel, 0xb0 + channel] {
            for number in 0..128u8 {
                collect_address(&mut inputs, status, number);
            }
        }
    }
    inputs
}
pub(super) fn outputs() -> BTreeSet<u16> {
    let mut outputs = BTreeSet::new();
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
    outputs
}

pub(super) fn check_pads_and_links(inputs: &BTreeMap<u16, String>, outputs: &BTreeSet<u16>) {
    // Every normal and shifted pad on every layer, across all modes and pages.
    for status in 0x97..=0x9eu16 {
        for note in 0..128 {
            let id = (status << 8) | note;
            assert!(inputs.contains_key(&id) && outputs.contains(&id));
        }
    }
    // Mix Point Link is unassigned on each layer. Shift still toggles the countdown.
    for channel in 0x90..=0x93u16 {
        assert!(!inputs.contains_key(&(channel << 8 | 0x4a)));
        assert!(inputs[&(channel << 8 | 0x43)].ends_with(".guidance"));
    }
}

pub(super) fn remove_mirrors(outputs: &mut BTreeSet<u16>) {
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
}

#[test]
fn shift_link_feedback_changes_on_every_layer_and_plain_link_stays_dark() {
    let mut p = feedback::Panel::default();
    let mut driver = feedback::Driver::default();
    for guidance in [false, true, false] {
        p.guidance = guidance;
        driver.draw(p, Preferences::default());
        for status in 0x90..=0x93 {
            assert_eq!(lamp(&driver, status, 67), if guidance { 127 } else { 0 });
            assert!(!driver.packets.contains(&[status, 74, 127]));
        }
    }
}
