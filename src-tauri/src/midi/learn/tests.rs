use super::*;
fn pending(name: &str, source: &str) -> Mapping {
    Mapping {
        learn: Some(Session::fixture(name, source)),
        ..Default::default()
    }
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
