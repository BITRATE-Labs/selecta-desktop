use super::*;

struct Memory;
impl Store for Memory {
    fn changed(&self, _: &Saved) {}
}

fn migrated() -> Saved {
    let mut saved = Saved::default();
    saved
        .first_reading(&json!({"first":{},"from":"0.8.0"}))
        .unwrap();
    saved
}

#[test]
fn old_cursor_opt_out_becomes_two_independent_choices() -> Result<()> {
    let mut old = migrated();
    old.values.insert("room.cursors".into(), json!(false));
    let mut split = Saved::parse(&serde_json::to_vec(&old)?)?;
    assert_eq!(split.values["room.shareCursor"], false);
    assert_eq!(split.values["room.showCursors"], false);
    split.set("room.showCursors", &json!(true), false);
    let again = Saved::parse(&serde_json::to_vec(&split)?)?;
    assert_eq!(again.values["room.shareCursor"], false);
    assert_eq!(again.values["room.showCursors"], true);
    Ok(())
}

#[test]
fn change_rows_cover_missing_automatic_and_chosen_values_exactly_once() {
    for start in ["missing", "app", "chosen"] {
        for who in ["untouched", "everyone"] {
            // A chosen value cannot be missing.
            for (value, after) in [
                (None, "default"),
                (None, "same"),
                (Some(16), "default"),
                (Some(16), "chosen"),
                (Some(16), "same"),
            ] {
                check_change(start, who, value, after);
            }
        }
    }
}

fn check_change(start: &str, who: &str, value: Option<i32>, after: &str) {
    let mut f = migrated();
    let key = "view.zoom@keyboard.stack";
    if start != "missing" {
        f.set(key, &json!(8), start == "app");
    }
    let mut row = json!({"id":"change","key":key,"for":who,"after":after});
    if let Some(v) = value {
        row["value"] = json!(v);
    }
    f.settle(&[row]);
    let hit = who == "everyone" || start != "chosen";
    let mark = !hit || after == "chosen" || (after == "same" && start == "chosen");
    let expected = if !hit || (mark && value.is_none()) {
        Some(8)
    } else {
        value
    };
    assert_eq!(f.chosen(key), mark, "{start} {who} {value:?} {after}");
    assert_eq!(f.values.get(key).cloned(), expected.map(Value::from));
    let once = f.clone();
    f.settle(&[json!({"id":"change","key":key,"value":32,"for":"everyone"})]);
    assert_eq!(once, f);
}

#[test]
fn old_profiles_are_only_known_not_to_have_seen_newer_pages() {
    let mut file = migrated();
    let mut row = json!({"unseen":"layout.Waves"});
    assert!(!file.unseen(&row));
    row["since"] = json!("0.8.1");
    assert!(file.unseen(&row));
    file.apply(&json!({"seen":"layout.Waves"}), &Values::new())
        .unwrap();
    assert!(!file.unseen(&row));
    row["since"] = json!("0.9.0");
    assert!(file.unseen(&row));
    let mut new = Saved::default();
    new.first_reading(&json!({"first":{},"from":null})).unwrap();
    assert!(new.unseen(&json!({"unseen":"layout.Waves"})));
    assert_eq!(new.about.as_ref().unwrap().shown, VERSION);
    assert!(new.about.as_ref().unwrap().told.is_empty());
    let done = &new.about.as_ref().unwrap().done;
    assert!(done.contains(master::CHOICE));
    assert!(
        CHANGES
            .iter()
            .all(|row| done.contains(row["id"].as_str().unwrap()))
    );
}

#[test]
fn each_sparse_profile_keeps_the_sound_it_last_used_even_if_notes_were_skipped() -> Result<()> {
    for (done, shown, full_mix) in [
        (vec!["0.8.1-columns"], "0.8.1", false),
        (vec!["0.8.2-playhead"], "0.8.0", true),
        (vec![], "0.8.2", true),
    ] {
        let prior = json!({"about":{"done":done,"shown":shown}});
        let file = Saved::parse(&serde_json::to_vec(&prior)?)?;
        let p = Profile::new(file, Box::new(Memory));
        let old = p.get().output;
        assert_eq!((old.upward, old.multiband), (!full_mix, !full_mix));
        assert_eq!(old.lift_max, 2.);
        assert_eq!(
            (
                old.threshold,
                old.ratio,
                old.attack_ms,
                old.makeup,
                old.headroom,
                old.rider_max
            ),
            if full_mix {
                (-1., 4., 1.5, 0., 4., 0.)
            } else {
                (-12., 2., 8., 2.5, 5., 6.)
            }
        );
        let snapshot = p.request(&json!({"shown":true}))?;
        assert_eq!(
            snapshot["defaults"]["output"],
            json!(MasterBus::performance())
        );
        assert_eq!(snapshot["values"]["output"], json!(old));
        assert!(
            !p.current
                .lock()
                .saved
                .about
                .as_ref()
                .unwrap()
                .done
                .contains(master::CHOICE)
        );
        let bytes = serde_json::to_vec(&p.current.lock().saved)?;
        assert_eq!(Settings::parse(&bytes)?.output, old);
    }
    Ok(())
}

#[test]
fn a_saved_strip_moves_to_the_new_defaults_once_unless_its_dynamics_were_chosen() -> Result<()> {
    let was = MasterBus::banded();
    let mut tone = Tone::default();
    tone.set(0, 2.)?;
    for (saved, moves) in [
        (was, true),
        (MasterBus { eq: tone, ..was }, true),
        (MasterBus { ratio: 3., ..was }, false),
        (
            MasterBus {
                headroom: 2.,
                ..was
            },
            false,
        ),
        (MasterBus::default(), false),
    ] {
        let about = json!({"shown":"0.8.9","done":[master::CHOICE]});
        let file = Saved::parse(&serde_json::to_vec(&json!({"about":about,"output":saved}))?)?;
        let p = Profile::new(file, Box::new(Memory));
        let now = MasterBus {
            eq: saved.eq,
            ..MasterBus::performance()
        };
        assert_eq!(p.get().output, if moves { now } else { saved });
        // Somebody who asks for the old sound again keeps it.
        p.output(was);
        let bytes = serde_json::to_vec(&p.current.lock().saved)?;
        let again = Profile::new(Saved::parse(&bytes)?, Box::new(Memory));
        assert_eq!(again.get().output, was);
    }
    Ok(())
}

#[test]
fn new_defaults_taken_from_0_8_4_to_0_8_9_move_on_unless_a_value_was_set_later() -> Result<()> {
    let open = |about: &Value, output: Option<MasterBus>| -> Result<_> {
        let mut file = json!({"about":about});
        if let Some(output) = output {
            file["output"] = json!(output);
        }
        let file = Saved::parse(&serde_json::to_vec(&file)?)?;
        Ok(Profile::new(file, Box::new(Memory)).get().output)
    };
    for shown in ["0.8.1", "0.8.3"] {
        let was = open(&json!({"shown":shown}), None)?;
        // What "Use new defaults" set in 0.8.4 to 0.8.7, then in 0.8.8 and 0.8.9.
        for (rider_max, lift_threshold, lift_max) in [(1., -36., 1.), (2., -22., 2.)] {
            let mut used = MasterBus {
                multiband: true,
                upward: true,
                rider_max,
                lift_threshold,
                lift_max,
                lift_ratio: 1.5,
                lift_attack_ms: 300.,
                lift_release_ms: 4.,
                lift_makeup: 0.,
                ..was
            };
            used.eq.set(0, 2.)?;
            let about = json!({"shown":"0.8.9","done":[master::CHOICE]});
            let now = MasterBus {
                eq: used.eq,
                ..MasterBus::performance()
            };
            assert_eq!(open(&about, Some(used))?, now, "{shown} {lift_max}");
            used.headroom = 2.;
            assert_eq!(open(&about, Some(used))?, used);
        }
    }
    Ok(())
}

#[test]
fn window_import_distinguishes_a_legacy_setup_from_a_new_native_save() -> Result<()> {
    let initial = Saved::parse(br#"{"sync":true}"#)?;
    for from in [Some("0.8.0"), None] {
        let mut profile = initial.clone();
        profile.first_reading(&json!({"first":{},"from":from}))?;
        let settings = profile.section::<Settings>("");
        assert!(settings.sync);
        assert_eq!(
            settings.output.headroom,
            if from.is_some() { 5. } else { 4. }
        );
        assert_eq!(
            profile.about.unwrap().done.contains(master::CHOICE),
            from.is_none()
        );
    }
    Ok(())
}

#[test]
fn opening_a_new_profile_twice_never_offers_an_upgrade() -> Result<()> {
    let mut file = Saved::default();
    file.first_reading(&json!({"first":{},"from":null}))?;
    let reopened = Saved::parse(&serde_json::to_vec(&file)?)?;
    assert_eq!(reopened, file);
    assert!(
        reopened
            .about
            .as_ref()
            .unwrap()
            .done
            .contains(master::CHOICE)
    );
    assert!(!reopened.values.contains_key("output"));
    let profile = Profile::new(reopened, Box::new(Memory));
    assert_eq!(profile.get().output, MasterBus::performance());
    assert!(profile.request(&json!({"master":"keep"})).is_err());
    Ok(())
}

#[test]
fn an_update_acts_on_each_view_and_saves_undo_values_until_a_later_edit() {
    let mut f = migrated();
    let a = "view.zoom@review.stack";
    let b = "view.zoom@review.mix";
    f.set(a, &json!(32), false);
    f.set(b, &json!(4), true);
    let mut other = f.clone();
    f.settle(&[json!({"id":"zoom","key":"view.zoom","was":8,"tell":true})]);
    assert_eq!(f.values[a], 32);
    assert!(!f.values.contains_key(b));
    other.settle(&[json!({"id":"zoom","key":"view.zoom","was":8,"tell":true,
                         "for":"everyone","after":"default"})]);
    assert!(!other.values.contains_key(a) && !other.values.contains_key(b));
    let history = other.about.unwrap();
    let old = &history.told.last().unwrap().old;
    assert_eq!(old[a], 32);
    assert_eq!(old[b], 4);
    let mut file = Saved::default();
    let col = "browse.columns@0";
    let old = json!({"fields":["artist","key"], "numbers":false});
    file.first_reading(&json!({"first":{(col):old},"from":"0.8.0"}))
        .unwrap();
    file.apply(&json!({"shown":true}), &Values::new()).unwrap();
    assert_eq!(file.about.as_ref().unwrap().told[0].old[col], old);
    assert!(!file.values.contains_key(col));
    file.set(col, &old, false);
    assert!(file.about.unwrap().told[0].changed);
}

#[test]
fn raise_fader_turns_off_unless_somebody_chose_it() -> Result<()> {
    // (file, first window of 0.8.0?, on after the update)
    for (file, from, on) in [
        (json!({}), None, false),
        (json!({"solo_fader":true}), Some("0.8.0"), false),
        (json!({"about":{"from":"0.8.0"}}), None, false),
        (
            json!({"about":{"from":"0.8.0"},"solo_fader":true}),
            None,
            true,
        ),
        (
            json!({"about":{"from":"0.8.0"},"solo_fader":false}),
            None,
            false,
        ),
        (
            json!({"about":{"from":"0.8.0","by":{"solo_fader":"app"}},"solo_fader":true}),
            None,
            false,
        ),
    ] {
        let mut saved = Saved::parse(&serde_json::to_vec(&file)?)?;
        if from.is_some() {
            saved.first_reading(&json!({"first":{},"from":from}))?;
        }
        let profile = Profile::new(saved, Box::new(Memory));
        assert_eq!(profile.get().solo_fader, on, "{file}");
    }
    Ok(())
}

#[test]
fn a_new_sync_or_lock_rule_also_applies_to_remembered_decks() {
    for key in ["sync", "lock"] {
        let mut saved = migrated();
        saved
            .values
            .insert("last".into(), json!([{"sync":true,"lock":true,"assign":1}]));
        saved.settle(&[json!({"id":"new","key":key,"was":true})]);
        let deck = &saved.values["last"][0];
        assert!(deck.get(key).is_none());
        assert_eq!(deck["assign"], 1);
    }
}

#[test]
fn display_orders_are_permutations_and_local_to_the_selected_page() {
    let p = Profile::new(migrated(), Box::new(Memory));
    let order = "view.deckSlots@controller.stack";
    for value in ["11234567", "123456789", "1234567", "12345670", "auto"] {
        assert!(p.request(&json!({"set":{(order):value}})).is_err());
    }
    p.request(&json!({"set":{(order):"58142367", "view.channelSlots@controller.stack":"auto", "view.waveDock@controller.stack":"below"}})).unwrap();
    let row = p.request(&json!({})).unwrap();
    assert_eq!(row["values"][order], "58142367");
    assert!(row["values"]["view.deckSlots@keyboard.stack"].is_null());
}

#[test]
fn the_window_cannot_bypass_audio_guards_or_reset_held_or_outside_values() {
    let p = Profile::new(migrated(), Box::new(Memory));
    p.change(Choice::ConfirmClose, false);
    for bad in [
        json!({"set":{"sync":true}}),
        json!({"set":{"updates":false}}),
        json!({"set":{"view.zoom@review.here":8}}),
        json!({"set":{"view.zoom@review.stack":-999}}),
        json!({"set":{"view.zoom":8}}),
        json!({"set":{"deckPresentation@8":"deck"}}),
        json!({"touch":"view.zoom"}),
        json!({"clear":["output"]}),
        json!({"clear":["stem_cache"]}),
        json!({"clear":["room.listed"]}),
        json!({"clear":["confirm_close"]}),
        json!({"clear":["last"]}),
        json!({"clear":["usage.selecta"]}),
    ] {
        assert!(p.request(&bad).is_err(), "{bad}");
    }
    assert!(!p.get().confirm_close);
    p.change(Choice::ConfirmClose, true);
    assert_eq!(
        p.request(&json!({})).unwrap()["values"]["confirm_close"],
        true
    );
    let reset = p.request(&json!({"clear":["confirm_close"]})).unwrap();
    assert!(reset["values"].get("confirm_close").is_none());
    p.touched("updates");
    p.touched("updates");
    assert_eq!(
        p.request(&json!({})).unwrap()["about"]["touched"],
        json!(["updates"])
    );
}

#[test]
fn old_floats_compare_after_decoding_and_one_invalid_field_does_not_erase_the_chain() {
    let mut old = json!(Settings::default());
    old["confirm_close"] = json!(false);
    old["studio"] = json!("broken");
    old["solo_fader"] = json!(true);
    old["smart_load"] = json!(true);
    old["jog_breaks_sync"] = json!(false);
    old["output"]["threshold"] = json!(-22.);
    old["last"] = json!([{"sync":true,"lock":true},{},{},{}]);
    let mut saved = Saved::parse(&serde_json::to_vec(&old).unwrap()).unwrap();
    assert_eq!(saved.values.len(), 3);
    assert_eq!(saved.values["confirm_close"], false);
    assert_eq!(saved.values["output"], old["output"]);
    let mut expected: Settings = saved.section("");
    (expected.smart_load, expected.jog_breaks_sync) = (true, false);
    assert!(expected.load(0).sync && expected.load(0).lock);
    saved
        .first_reading(&json!({"first":{"view.waveColor":"rgb"},"from":"0.8.0"}))
        .unwrap();
    saved
        .first_reading(&json!({"first":{"view.waveColor":"deck"},"from":null}))
        .unwrap();
    assert_eq!(saved.values["view.waveColor"], "rgb");
    let bytes = serde_json::to_vec(&saved).unwrap();
    // The previous reader deserialises just its own keys.
    let rollback: Settings = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(rollback, expected);
    assert_eq!(Saved::parse(&bytes).unwrap(), saved);
    assert!(Saved::parse(b"not-json").is_err());
}

#[test]
fn app_writes_neither_claim_nor_unchoose_a_setting() {
    let mut f = migrated();
    let k = "view.library@keyboard.mix";
    f.set(k, &json!(true), true);
    assert!(!f.chosen(k));
    f.set(k, &json!(false), false);
    f.set(k, &json!(true), true);
    assert!(f.chosen(k));
    assert_eq!(f.values[k], true);
    assert!(!f.about.unwrap().by.contains_key(k));
}

#[test]
fn bad_window_edits_are_rejected_as_a_unit_and_damaged_fields_repair_alone() {
    let p = Profile::new(migrated(), Box::new(Memory));
    for (key, value) in [
        ("voice.key", json!("ControlRight")),
        ("shortcut.settings", json!("Mouse1")),
        ("shortcut.settings", json!("Ctrl+KeyZ")),
        ("shortcut.audience", json!("Alt+Ctrl+KeyZ")),
        ("shortcut.deckCueLeft", json!("Shift+KeyP")),
        ("shortcut.audience", json!("Ctrl+Ctrl+F1")),
        ("room.startup", json!({"version":1,"listed":true})),
        ("display.colors", json!({"dark":{"url":"#000000"}})),
        ("display.colors", json!({"light":{"text":"#ffffff;bad"}})),
        ("view.colorA@keyboard.mix", json!("#863f")),
        ("view.vocalColor", json!("blue ")),
        ("decks.padTabs", json!(["hot", "hot"])),
        ("decks.padTabs", json!(["jump", "wrong"])),
        ("decks.padTabs", json!(["loop", null])),
        ("controller.custom", json!({"z.bad":"manual"})),
        ("controller.custom", json!({"a.low":"no"})),
        (
            "browse.columns@0",
            json!({"fields":["artist","artist"],"numbers":false}),
        ),
        (
            "browse.columns@1",
            json!({"fields":["invalid"],"numbers":true}),
        ),
        ("browse.pct@1", json!("-7")),
        ("headset.pair", json!(1.5)),
    ] {
        let values = json!({key:value,"record.performance":true,"future.key":true});
        let mut set = values.clone();
        set.as_object_mut().unwrap().remove("future.key");
        assert!(p.request(&json!({"set":set})).is_err(), "{key}");
        assert!(
            p.request(&json!({})).unwrap()["values"]
                .get("record.performance")
                .is_none()
        );
        let fixed = Saved::parse(&serde_json::to_vec(&values).unwrap()).unwrap();
        assert!(!fixed.values.contains_key(key), "{key}");
        assert_eq!(fixed.values["record.performance"], true);
        assert_eq!(fixed.values["future.key"], true);
    }
    p.request(&json!({"set":{
        "display.theme":"system",
        "display.colors":{"light":{"text":"#113355"},"dark":{"accent":"#cafeba"}},
        "view.colorA@keyboard.mix":"#198fe3",
        "view.vocalColor":"#0055FF",
        "decks.padTabs":["fx2","hot","memory","jump","sampler","fx","loop","keyboard","key"],
        "voice.key":"F13", "headset.pair":1,
        "controller.custom":{"a.low":"manual","mix.cross":"assist"},
        "browse.columns@0":{"fields":["artist","bpm"],"numbers":false},
        "browse.pct@0":"20.5",
        "room.startup":{"version":1,"listed":false,"requests":true,"reactions":true,"openControl":false,"autoApprove":true,"name":"Room","dj":"DJ"}
    }})).unwrap();
}

#[test]
fn shortcuts_can_be_reassigned_or_cleared_and_mics_keep_separate_modes() {
    let p = Profile::new(migrated(), Box::new(Memory));
    let values = json!({"shortcut.settings":"Ctrl+Alt+Shift+KeyP", "voice.key":"", "shortcut.audience":"Shift+Mouse4", "mic.activation":"toggle", "shortcut.deckCueLeft":"F14", "shortcut.load6":"ArrowLeft"});
    p.request(&json!({"set":values})).unwrap();
    let saved = p.request(&json!({})).unwrap();
    for (k, v) in values.as_object().unwrap() {
        assert_eq!(&saved["values"][k], v, "{k}");
    }
}

#[test]
fn joining_prompts_are_optional_and_boolean() {
    let mut v = json!({"version":1,"listed":false,"requests":false,"reactions":true,"openControl":false,"autoApprove":false,"name":"Room","dj":"DJ"});
    assert!(can_start_room(&v));
    for key in ["askLibrary", "offerTheme", "splitDecks", "allowCursors"] {
        for value in [true, false] {
            v[key] = value.into();
            assert!(can_start_room(&v));
        }
        v[key] = "yes".into();
        assert!(!can_start_room(&v));
        v[key] = true.into();
    }
    v["unexpected"] = false.into();
    assert!(!can_start_room(&v));
}

/// How 0.8.9 loaded when nobody had chosen anything.
const LOADS_BEFORE: [(&str, Value); 3] = [
    ("load.mode", Value::Bool(true)),
    ("load.practicePlay", Value::Bool(true)),
    ("load.firstAtZero", Value::Bool(true)),
];

#[test]
fn a_new_profile_loads_paused_and_stays_that_way() -> Result<()> {
    let mut file = Saved::default();
    file.first_reading(&json!({"first":{},"from":null}))?;
    for _ in 0..2 {
        let profile = Profile::new(file, Box::new(Memory));
        let s = profile.get();
        assert!(!s.smart_load && !s.snap_cue && !s.phrase_call && !s.sync);
        assert!(!s.jog_breaks_sync);
        assert!(!profile.practice_start());
        for (key, _) in LOADS_BEFORE {
            assert!(profile.value(key).is_null());
            assert_eq!(REGISTRY[key]["default"], false, "{key}");
        }
        assert_eq!(REGISTRY["view.transport"]["default"], "wide");
        let saved = profile.current.lock().saved.clone();
        file = Saved::parse(&serde_json::to_vec(&saved)?)?;
    }
    Ok(())
}

#[test]
fn a_profile_of_0_8_9_keeps_how_its_decks_load() -> Result<()> {
    let done: Vec<_> = CHANGES
        .iter()
        .filter(|r| r.get("value").is_none())
        .map(|r| r["id"].clone())
        .collect();
    let about = json!({"from":null,"shown":"0.8.9","done":done});
    // Nothing chosen, apart from a CUE button that must not change others.
    let file = json!({"about":about,"snap_cue":true});
    let mut file = Saved::parse(&serde_json::to_vec(&file)?)?;
    for _ in 0..2 {
        let profile = Profile::new(file, Box::new(Memory));
        let s = profile.get();
        assert!(s.smart_load && !s.jog_breaks_sync && !s.phrase_call);
        assert!(profile.practice_start());
        for (key, value) in LOADS_BEFORE {
            assert_eq!(profile.value(key), value, "{key}");
        }
        for (p, v) in PRESETS.iter().flat_map(|p| VIEWS.map(|v| (p, v))) {
            assert_eq!(profile.value(&format!("view.transport@{p}.{v}")), "snap");
        }
        let saved = profile.current.lock().saved.clone();
        assert!(!saved.chosen("load.mode") && !saved.chosen("smart_load"));
        assert!(saved.about.as_ref().unwrap().told.is_empty());
        file = Saved::parse(&serde_json::to_vec(&saved)?)?;
    }
    // Every choice stays, also on one page.
    let file = json!({"about":about,"smart_load":false,"jog_breaks_sync":true,
        "load.mode":false,"load.practicePlay":false,"load.firstAtZero":false,
        "view.transport@keyboard.mix":"minimal"});
    let profile = Profile::new(Saved::parse(&serde_json::to_vec(&file)?)?, Box::new(Memory));
    let s = profile.get();
    assert!(!s.smart_load && s.jog_breaks_sync && !profile.practice_start());
    for (key, _) in LOADS_BEFORE {
        assert_eq!(profile.value(key), false, "{key}");
    }
    assert_eq!(profile.value("view.transport@keyboard.mix"), "minimal");
    assert_eq!(profile.value("view.transport@keyboard.stack"), "snap");
    // So does a profile that comes straight from 0.8.0.
    let old = json!({"smart_load":true,"jog_breaks_sync":false});
    let mut old = Saved::parse(&serde_json::to_vec(&old)?)?;
    old.first_reading(&json!({"first":{},"from":"0.8.0"}))?;
    let profile = Profile::new(old, Box::new(Memory));
    assert!(profile.get().smart_load && profile.practice_start());
    assert_eq!(profile.value("load.mode"), true);
    Ok(())
}
