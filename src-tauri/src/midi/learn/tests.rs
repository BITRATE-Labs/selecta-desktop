use super::*;
fn pending(name: &str, source: &str) -> Mapping {
    Mapping {
        learn: Some(Session::fixture(name, source)),
        ..Default::default()
    }
}

#[test]
fn az_mixer_buttons_and_selectors_cannot_be_learned_as_volume() {
    let mut m = pending("mix.master", "az");
    m.flx.insert("az".into(), Model::XdjAz.decoder());
    for n in [
        70, 71, 72, 73, 74, 76, 77, 85, 86, 87, 105, 107, 114, 55, 34,
    ] {
        for value in [127, 0] {
            m.parse("az", &[0xb4, n, value]);
            assert!(
                m.learn.as_ref().unwrap().candidate.is_none(),
                "cc {n}, {value}"
            );
        }
    }
    m.parse("az", &[0xb4, 17, 0]);
    assert_eq!(
        m.learn
            .as_ref()
            .unwrap()
            .candidate
            .as_ref()
            .unwrap()
            .key
            .number,
        17
    );
}

#[test]
fn az_relearns_all_eight_pads_without_erasing_other_modes_or_pages() {
    let mut m = Mapping::default();
    m.flx.insert("az".into(), Model::XdjAz.decoder());
    let banks = [
        (34, 0, 0, 0),
        (37, 9, 2, 0),
        (41, 17, 2, 1),
        (36, 4, 1, 0),
        (35, 2, 6, 0),
        (39, 13, 6, 1),
        (40, 15, 7, 0),
    ];
    for (selector, offset, mode, page) in banks {
        for slot in 0..8 {
            let target = format!("left.padhold{}", slot + 1);
            let channel = 0x95 + slot / 4 * 4;
            let note = slot % 4 * 19 + offset;
            m.learn = Some(Session::new(&target, "az"));
            m.parse("az", &[0x90, selector, 127]);
            assert!(m.learn.as_ref().unwrap().candidate.is_none());
            m.parse("az", &[channel, note, 127]);
            m.parse("az", &[channel - 0x10, note, 0]);
            assert_eq!(
                m.learn.as_ref().unwrap().selected("assign"),
                format!("{target}@{mode}:{page}")
            );
            m.accept_fixture();
        }
    }
    assert_eq!(m.controls.len(), 56);
    let saved = serde_json::to_vec(&m.controls).unwrap();
    let mut m = Mapping {
        controls: serde_json::from_slice(&saved).unwrap(),
        ..Default::default()
    };
    m.flx.insert("az".into(), Model::XdjAz.decoder());
    for side in [1, 3, 1] {
        m.routing.select(0, Some(side)).unwrap();
        for (_, offset, mode, page) in banks {
            for slot in 0..8 {
                let channel = 0x95 + slot / 4 * 4;
                let note = slot % 4 * 19 + offset;
                let on = m.parse("az", &[channel, note, 127]).unwrap();
                assert_eq!(
                    on.target,
                    format!("{}.padhold{}", if side == 1 { 'a' } else { 'c' }, slot + 1)
                );
                assert_eq!(on.bank, Some((mode, page)));
                assert!(on.down);
                assert!(m.parse("az", &[channel, note, 127]).is_none());
                let off = m.parse("az", &[channel - 16, note, 64]).unwrap();
                assert!(!off.down);
                assert_eq!((off.target, off.bank), (on.target, on.bank));
            }
        }
    }
}

#[test]
fn a_custom_pad_can_be_unlinked_by_bank_and_relinked_without_losing_other_pages() {
    let mut m = pending("left.padhold2@2:0", "custom");
    for (index, target) in [
        "left.padhold2@2:0",
        "left.padhold2@2:1",
        "left.padhold2@0:0",
        "c.pad2@0:0",
    ]
    .iter()
    .enumerate()
    {
        m.learn = Some(Session::new(target, "custom"));
        m.parse("custom", &[0x92, index as u8, 127]);
        m.parse("custom", &[0x82, index as u8, 0]);
        m.accept_fixture();
    }
    m.routing.select(0, Some(3)).unwrap();
    assert!(m.parse("custom", &[0x92, 2, 127]).is_none());
    assert!(m.parse("custom", &[0x82, 2, 0]).is_none());
    for (note, bank) in [(0, (2, 0)), (1, (2, 1)), (3, (0, 0))] {
        let hit = m.parse("custom", &[0x92, note, 127]).unwrap();
        assert_eq!(hit.bank, Some(bank));
        assert!(hit.target.starts_with("c."));
        assert!(!m.parse("custom", &[0x82, note, 0]).unwrap().down);
    }
    m.learn = Some(Session::new("c.padhold2@0:0", ""));
    m.controls = m.proposed("remove", false, false).unwrap();
    m.learn = None;
    assert_eq!(
        m.parse("custom", &[0x92, 2, 127]).unwrap().target,
        "c.padhold2"
    );
    for invalid in [
        "a.play@0:0",
        "b.pad9@0:0",
        "a.padhold1@8:0",
        "a.pad1@2:2",
        "left.pad2@2",
        "mix.master@0:0",
    ] {
        assert!(shape(invalid).is_none(), "{invalid}");
    }
}

#[test]
fn a_legacy_pad_remains_available_when_a_second_bank_is_taught() {
    let mut m = pending("a.padhold1", "az");
    m.flx.insert("az".into(), Model::XdjAz.decoder());
    m.controls =
        serde_json::from_str(r#"{"a.pad1":{"port":"az","status":149,"number":0}}"#).unwrap();
    m.parse("az", &[0x95, 9, 127]);
    m.parse("az", &[0x85, 9, 0]);
    m.accept_fixture();
    assert_eq!(m.controls.len(), 2);
    assert_eq!(m.parse("az", &[0x95, 0, 127]).unwrap().bank, Some((0, 0)));
    m.parse("az", &[0x85, 0, 0]);
    m.learn = Some(Session::new("a.padhold1@0:0", "az"));
    m.controls = m.proposed("remove", false, false).unwrap();
    assert_eq!(m.controls.len(), 1);
    assert!(m.controls.contains_key("a.padhold1@2:0"));
}

#[test]
fn a_fixed_pad_overrides_just_that_deck_in_a_following_binding() {
    let mut m = pending("left.padhold1", "spare");
    m.parse("spare", &[0x90, 70, 127]);
    m.accept_fixture();
    assert_eq!(
        m.parse("spare", &[0x80, 70, 0]).unwrap().target,
        "a.padhold1"
    );
    m.learn = Some(Session::new("c.pad1", "spare"));
    m.parse("spare", &[0x90, 71, 127]);
    m.accept_fixture();
    m.parse("spare", &[0x80, 71, 0]);
    m.routing.select(0, Some(3)).unwrap();
    assert!(m.parse("spare", &[0x90, 70, 127]).is_none());
    assert!(m.parse("spare", &[0x80, 70, 0]).is_none());
    assert_eq!(m.parse("spare", &[0x90, 71, 127]).unwrap().target, "c.pad1");
    m.controls.remove("c.pad1");
    assert_eq!(
        m.parse("spare", &[0x90, 70, 127]).unwrap().target,
        "c.padhold1"
    );
    m.parse("spare", &[0x80, 70, 0]);
    m.routing.select(0, Some(1)).unwrap();
    assert_eq!(
        m.parse("spare", &[0x90, 70, 127]).unwrap().target,
        "a.padhold1"
    );
}

#[test]
fn learns_without_modifying_live_routing_until_explicit_commit() {
    let mut m = pending("a.low", "spare");
    for (id, msg) in [
        ("other", [0xb0, 16, 54]),
        ("spare", [0x90, 8, 127]),
        ("spare", [0x80, 8, 120]),
        ("spare", [0xa0, 8, 80]),
    ] {
        assert!(m.parse(id, &msg).is_none());
        assert!(m.proposed("assign", false, false).is_err());
    }
    m.parse("spare", &[0xb0, 16, 12]);
    m.parse("spare", &[0xb0, 25, 88]);
    assert!(m.controls.is_empty());
    m.controls = m.proposed("assign", true, false).unwrap();
    m.learn = None;
    assert_eq!(m.parse("spare", &[0xb0, 16, 0]).unwrap().value, 1.);
    assert!(m.parse("other", &[0xb0, 16, 11]).is_none());
    assert!(m.parse("spare", &[0xb0, 25, 22]).is_none());
    m.learn = Some(Session::new("d.pitch", ""));
    m.parse("spare", &[0xb0, 16, 127]);
    assert!(m.proposed("assign", false, false).is_err());
    assert_eq!(m.controls.len(), 1);
    let next = m.proposed("assign", false, true).unwrap();
    assert!(!next.contains_key("a.low") && next.contains_key("d.pitch"));
    m.learn.as_mut().unwrap().interrupted();
    assert!(m.proposed("assign", false, true).is_err());
}
#[test]
fn pitch_bend_coalesces_both_bytes_and_accepts_legacy_bindings() {
    let mut m = pending("a.pitch", "");
    m.parse("keys", &[0xe2, 2, 64]);
    m.accept_fixture();
    let center = m.parse("keys", &[0xe2, 0, 64]).unwrap();
    assert!(center.fine);
    assert_eq!(flx10::bipolar(center.value), 0.);
    assert_eq!(m.parse("keys", &[0xe2, 127, 127]).unwrap().value, 1.);
    assert!(m.parse("keys", &[0xe3, 127, 127]).is_none());
    m.controls =
        serde_json::from_str(r#"{"a.fader":{"port":"spare","status":176,"number":7}}"#).unwrap();
    assert_eq!(m.parse("spare", &[176, 7, 127]).unwrap().value, 1.);
}
#[test]
fn controller_table_previews_both_bytes_and_blocks_silent_reassignment() {
    assert_eq!(defaults(Model::Flx10).get("a.play"), Some(&(0x90, 11)));
    assert_eq!(defaults(Model::Flx10).get("b.fader"), Some(&(0xb1, 19)));
    let mut m = pending("c.fader", "flx");
    m.flx.insert("flx".into(), Default::default());
    assert!(m.parse("flx", &[0xb1, 19, 33]).is_none());
    assert!(m.learn.as_ref().unwrap().candidate.is_none());
    m.parse("flx", &[0xb1, 51, 17]);
    let c = m.learn.as_ref().unwrap().candidate.as_ref().unwrap();
    assert!(c.fine && c.factory);
    assert_eq!(c.conflict.as_deref(), Some("b.fader"));
    assert!(m.proposed("assign", false, false).is_err());
    assert_eq!(
        m.proposed("assign", false, true).unwrap()["c.fader"]
            .key
            .number,
        19
    );
}
#[test]
fn one_pad_slot_has_exactly_one_override_for_press_and_release() {
    let mut m = pending("b.pad2", "board");
    m.parse("board", &[0x92, 1, 127]);
    m.accept_fixture();
    m.learn = Some(Session::new("b.padhold2", "board"));
    m.parse("board", &[0x92, 2, 110]);
    m.accept_fixture();
    assert_eq!(m.controls.len(), 1);
    assert!(!m.parse("board", &[0x82, 2, 42]).unwrap().down);
    assert!(m.parse("board", &[0x92, 1, 127]).is_none());
    assert!(shape("a.master").is_none());
    assert!(shape("mix.hold").is_none());
}
#[test]
fn learned_keyboard_pads_keep_their_page_release_and_other_banks() {
    let mut m = pending("a.pad2", "flx");
    m.flx.insert("flx".into(), Default::default());
    m.parse("flx", &[0x97, 73, 127]);
    m.parse("flx", &[0x87, 73, 64]);
    m.accept_fixture();
    for (key, mode, page) in [(73, 4, 1), (1, 0, 0), (17, 1, 0), (41, 2, 1), (65, 4, 0)] {
        let press = m.parse("flx", &[0x97, key, 127]).unwrap();
        assert_eq!(press.target, "a.pad2");
        assert_eq!(press.bank, Some((mode, page)));
        assert!(press.down);
        assert!(m.parse("flx", &[0x97, key, 127]).is_none());
        let release = m.parse("flx", &[0x87, key, 52]).unwrap();
        assert_eq!(release.bank, press.bank);
        assert!(!release.down);
        assert!(m.parse("flx", &[0x97, key, 0]).is_none());
    }
}

#[test]
fn remapping_a_factory_pad_only_replaces_the_destination_in_its_bank() {
    let mut m = pending("b.padhold1", "flx");
    m.flx.insert("flx".into(), Default::default());
    m.parse("flx", &[0x97, 17, 127]);
    m.parse("flx", &[0x87, 17, 0]);
    m.controls = m.proposed("assign", false, true).unwrap();
    m.learn = None;
    let reassigned = m.parse("flx", &[0x97, 17, 127]).unwrap();
    assert_eq!(reassigned.target, "b.padhold1");
    assert_eq!(reassigned.bank, Some((1, 0)));
    assert!(!m.parse("flx", &[0x97, 17, 0]).unwrap().down);
    assert!(m.parse("flx", &[0x99, 16, 127]).is_none());
    assert!(m.parse("flx", &[0x99, 16, 0]).is_none());
    assert_eq!(m.parse("flx", &[0x99, 0, 127]).unwrap().bank, Some((0, 0)));
}

#[test]
fn learned_faders_address_all_eight_decks() {
    for (i, side) in "abcdefgh".chars().enumerate() {
        let target = format!("{side}.fader");
        let mut m = pending(&target, "spare");
        m.parse("spare", &[0xb0, 16, 12]);
        m.accept_fixture();
        assert_eq!(m.parse("spare", &[0xb0, 16, 64]).unwrap().target, target);
        assert_eq!(super::super::deck_side(&side.to_string()), Some(i));
    }
    assert!(shape("i.fader").is_none());
    assert!(shape("h.dual").is_none());
}

#[test]
fn a_pad_learned_for_the_visuals_leaves_the_deck_and_ignores_deck_select() {
    let mut m = pending("visuals.show-tunnel", "az");
    m.flx.insert("az".into(), Model::XdjAz.decoder());
    m.parse("az", &[0x95, 0, 127]);
    let c = m.learn.as_ref().unwrap().candidate.clone().unwrap();
    assert_eq!(c.target, "visuals.show-tunnel");
    assert_eq!(
        c.conflict.as_deref(),
        Some("a.pad1@0:0"),
        "it says what the pad did"
    );
    m.controls = m.proposed("assign", false, true).unwrap();
    m.learn = None;
    m.parse("az", &[0x85, 0, 0]);
    for side in [1, 3] {
        m.routing.select(0, Some(side)).unwrap();
        let g = m.parse("az", &[0x95, 0, 127]).unwrap();
        assert_eq!((g.target.as_str(), g.down), ("visuals.show-tunnel", true));
        assert!(m.parse("az", &[0x85, 0, 0]).is_none());
    }
    // The other pads of that mode still belong to the deck.
    let g = m.parse("az", &[0x95, 19, 127]).unwrap();
    assert_eq!(g.target, "c.pad2");
}
