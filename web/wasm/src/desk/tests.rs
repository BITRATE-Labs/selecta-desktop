use super::*;

#[test]
fn browser_master_choice_round_trips_through_the_pages_settings_file() -> Result<()> {
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    let imported = desk.request(json!({"cmd":"settings","first":{},"from":"0.8.0"}))?;
    let live = desk.core.mode.lock().session()?.live.clone();
    assert_eq!(
        json!(live.lock().mix.board.output),
        imported["values"]["output"]
    );
    assert_eq!(live.lock().mix.board.output.headroom, 5.);
    desk.joining = Some(1);
    assert!(
        desk.request(json!({"cmd":"settings","master":"use"}))
            .is_err()
    );
    desk.joining = None;
    let applied = desk.request(json!({"cmd":"settings","master":"use"}))?;
    assert_eq!(
        json!(live.lock().mix.board.output),
        applied["values"]["output"]
    );
    assert_eq!(live.lock().mix.board.output.headroom, 4.);
    let (kind, bytes) = desk.store().unwrap();
    assert_eq!(kind, 1);
    let mut reopened = Desk::open(&bytes, b"", b"", b"[]")?;
    let saved = reopened.request(json!({"cmd":"settings"}))?;
    assert_eq!(saved["values"]["output"], applied["values"]["output"]);
    assert!(
        saved["about"]["done"]
            .as_array()
            .unwrap()
            .contains(&json!("master-dynamics-v1"))
    );
    assert!(
        reopened
            .request(json!({"cmd":"settings","master":"use"}))
            .is_err()
    );
    Ok(())
}

fn row(n: u8, path: &str) -> Entry {
    Entry {
        id: Id([n; 32]),
        path: path.into(),
        title: path.into(),
        artist: "".into(),
        key: "".into(),
        marks: Marks::default(),
        tagged: true,
        has_grid: true,
        meta: Default::default(),
    }
}

#[test]
fn browser_library_pause_keeps_in_flight_results_and_resumes_pending_tracks() -> Result<()> {
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    let pause = |paused| json!({"cmd":"analysis","action":"pause_work","paused":paused});
    let next = json!({"cmd":"grid_next"});
    desk.request(pause(true))?;
    assert_eq!(desk.snapshot(false)["library_paused"], true);
    assert!(desk.snapshot(false).get("grids").is_none());
    assert!(desk.store().is_none());
    let rows = [1, 2].map(|n| Entry {
        has_grid: false,
        ..row(n, "Local/Music.wav")
    });
    desk.request(json!({"cmd":"add_rows","rows":rows}))?;
    assert!(desk.request(next.clone())?.is_null());
    assert_eq!(desk.snapshot(false)["grids"]["paused"], true);
    desk.request(pause(false))?;
    let id: Id = serde_json::from_value(desk.request(next.clone())?)?;
    desk.request(pause(true))?;
    desk.request(
        json!({"cmd":"grid_done","id":id,"analysis":{"bpm":128.0,"grid":120,
        "recommended":true,"pulse":1.0,"downbeat":1.0,"cues":[]}}),
    )?;
    assert!(desk.core.lib.lookup(id)?.has_grid);
    assert_eq!(desk.snapshot(false)["grids"]["done"], 1);
    assert!(desk.request(next.clone())?.is_null());
    desk.request(pause(false))?;
    let other: Id = serde_json::from_value(desk.request(next)?)?;
    assert_ne!(id, other);
    assert!(rows.iter().any(|row| row.id == other));
    Ok(())
}

#[test]
fn browser_worker_applies_current_bpm_limits_once() -> Result<()> {
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    desk.request(json!({"cmd":"settings","first":{},"from":null}))?;
    let add = |desk: &mut Desk, n| -> Result<Id> {
        let id = Id([n; 32]);
        desk.core.lib.entries.write().insert(
            id,
            Entry {
                id,
                path: Default::default(),
                title: String::new(),
                artist: String::new(),
                key: String::new(),
                marks: Marks {
                    bpm: 87.,
                    ..Default::default()
                },
                tagged: true,
                has_grid: false,
                meta: Default::default(),
            },
        );
        desk.grids.lock().add(vec![id]);
        assert_eq!(desk.grids.lock().up_next(), Some(id));
        desk.grid_done(
            &json!({"id":id,"analysis":{"bpm":174.0,"grid":120,"recommended":true,
            "pulse":1.0,"downbeat":1.0,"cues":[]}}),
        )?;
        Ok(id)
    };
    let fast = add(&mut desk, 1)?;
    desk.request(
        json!({"cmd":"deck_setting","setting":"analysis_bpm","value":{"min":null,"max":120}}),
    )?;
    let slow = add(&mut desk, 2)?;
    assert_eq!(desk.core.lib.lookup(fast)?.marks.bpm, 174.);
    assert_eq!(desk.core.lib.lookup(slow)?.marks.bpm, 87.);
    Ok(())
}

#[test]
fn one_temporary_song_can_change_without_copying_or_saving_the_catalogue() -> Result<()> {
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    let stored: Vec<_> = (1..=96)
        .map(|i| row(i, &format!("Local/{i}.wav")))
        .collect();
    desk.add_rows(&json!({"rows": stored}))?;
    let first = desk.collection(&json!({"song_version":null}));
    assert_eq!(first["songs"].as_array().unwrap().len(), 96);
    let selected = row(140, "Computer/selection.wav");
    desk.add_rows(&json!({"desktop":true, "rows":[selected]}))?;
    let (_, bytes) = desk.store().unwrap();
    assert!(!std::str::from_utf8(&bytes)?.contains("selection.wav"));
    let basis = json!({"song_version":first["generation"]});
    let added = desk.collection(&basis);
    assert_eq!(added["song_patch"]["positions"], json!([0]));
    assert_eq!(added["songs"], json!([selected]));
    // A second caller which missed the update must not patch the wrong list.
    let late = desk.collection(&basis);
    assert!(late.get("song_patch").is_none());
    assert_eq!(late["songs"].as_array().unwrap().len(), 97);
    desk.request(json!({"cmd":"desktop_closed", "ids":[selected.id]}))?;
    let removed = desk.collection(&json!({"song_version":late["generation"]}));
    assert_eq!(removed["songs"], json!([]));
    assert_eq!(removed["song_patch"]["remove"], json!([selected.id]));
    assert!(desk.store().is_none());
    Ok(())
}

#[test]
fn revocation_during_arrival_drops_the_clip_and_any_edits_before_a_second_visit() -> Result<()> {
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    let song = row(1, "Computer/chosen.wav");
    let id = song.id;
    let add = json!({"cmd":"add_rows","desktop":true,"rows":[song]});
    desk.request(add.clone())?;
    desk.request(json!({"cmd":"cues","action":"note","id":id,"was":"","text":"first visit"}))?;
    assert!(desk.store().is_none());
    desk.request(json!({"cmd":"playlist","action":"create","name":"first visit","ids":[id]}))?;
    let _ = desk.store();
    let out = desk.clip_begin(1)?;
    // SAFETY: clip_begin allocated one stereo frame.
    unsafe { out.write_bytes(0, 2) };
    desk.clip_fill(1)?;
    desk.request(json!({"cmd":"desktop_closed","ids":[id]}))?;
    let error = desk.clip_end(id, &[], b"null").unwrap_err();
    assert!(error.to_string().contains("no longer available"));
    desk.request(add)?;
    let fresh = desk.collection(&Value::Null);
    assert!(!fresh.to_string().contains("first visit"));
    assert!(desk.private(id) && desk.store().is_none());
    Ok(())
}

#[test]
fn vault_rows_are_temporary_and_never_replace_a_local_copy() -> Result<()> {
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    let cloud = |desk: &mut Desk| {
        desk.add_rows(&json!({"vault":true,"rows":[row(1,"Vault/a.wav"),row(2,"Vault/b.wav")]}))
    };
    let local = |desk: &mut Desk| desk.add_rows(&json!({"rows":[row(1,"Music/a.wav")]}));
    for first in [true, false] {
        if first {
            local(&mut desk)?;
        }
        cloud(&mut desk)?;
        if !first {
            local(&mut desk)?;
        }
        assert!(!desk.private(Id([1; 32])));
        assert!(desk.private(Id([2; 32])));
        assert_eq!(
            desk.core.lib.lookup(Id([1; 32]))?.path,
            PathBuf::from("Music/a.wav")
        );
        let id = Id([2; 32]);
        desk.request(json!({"cmd":"privacy","id":id,"private":false}))?;
        assert!(
            desk.request(
                json!({"cmd":"track_tags","revision":0,"definitions":[],"tracks":[{"key":id}]})
            )
            .is_err()
        );
        desk.request(json!({"cmd":"playlist","action":"create","name":"temporary","ids":[id]}))?;
        let shelf = desk.shelf.get_mut();
        shelf.local.entry(id).or_default().manual = true;
        shelf.notes.entry(id.to_string()).or_default().track = "temporary".into();
        let local = Id([1; 32]).to_string();
        shelf.notes.entry(local.clone()).or_default().track = "local".into();
        shelf.playlists.push(selecta_room::playlists::List {
            ids: vec![local.clone(), id.to_string(), local.clone()],
            rows: vec!["first".into(), "temporary".into(), "last".into()],
            group: "owned".into(),
            ..Default::default()
        });
        shelf.playlist_references.insert(
            id.to_string(),
            HashMap::from([("title".into(), "temporary".into())]),
        );
        shelf.samples[0] = Some(sampler::Pad::pending(selecta_desk::samples::Saved {
            name: "temporary".into(),
            cut: SampleCut {
                source: id,
                start: 0,
                end: 512,
            },
            marker: Some("temporary".into()),
        }));
        let (kind, bytes) = desk.store().unwrap();
        assert_eq!(kind, 3);
        assert!(!String::from_utf8_lossy(&bytes).contains("Vault/"));
        assert!(!String::from_utf8_lossy(&bytes).contains(&id.to_string()));
        assert!(!String::from_utf8_lossy(&bytes).contains("temporary"));
        assert_eq!(desk.shelf.lock().notes[&id.to_string()].track, "temporary");
        assert!(desk.shelf.lock().samples[0].is_some());
        assert!(desk.shelf.lock().local[&id].manual);
        assert!(!desk.private(id));
        let saved = Desk::open(b"", b"", &bytes, b"[]")?;
        assert!(saved.core.lib.lookup(Id([1; 32])).is_ok());
        assert!(saved.core.lib.lookup(Id([2; 32])).is_err());
        let restored = saved.shelf.lock();
        assert_eq!(restored.playlists.len(), 1);
        assert_eq!(restored.playlists[0].ids, [local.clone(), local.clone()]);
        assert_eq!(restored.playlists[0].rows, ["first", "last"]);
        assert_eq!(restored.playlists[0].group, "owned");
        assert_eq!(restored.notes[&local].track, "local");
        assert!(restored.samples[0].is_none());
        desk = Desk::open(b"", b"", b"", b"[]")?;
    }
    Ok(())
}

#[test]
fn desktop_rows_cannot_be_taken_by_rooms_or_saved_when_the_visit_ends() -> Result<()> {
    let (mut row, _) = study(1)?;
    row.path = "Computer/Selection.wav".into();
    let id = row.id;
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    desk.request(json!({"cmd":"add_rows","desktop":true,"rows":[row]}))?;
    assert!(desk.private(id) && !desk.shelf.lock().automatic(&desk.core.lib, id));
    desk.session(|s| s.status.lock().group = Some(Default::default()))?;
    let load = json!({"cmd":"load_empty","id":id,"side":0});
    assert!(
        desk.request(load.clone())
            .unwrap_err()
            .to_string()
            .contains("private")
    );
    assert_eq!(desk.session(|s| s.planned().decks[0].id)?, Id::default());
    desk.session(|s| s.status.lock().group = None)?;
    desk.request(json!({"cmd":"privacy","id":id,"private":false}))?;
    desk.request(json!({"cmd":"playlist","action":"create","name":"visit-only","ids":[id]}))?;
    desk.shelf
        .get_mut()
        .notes
        .entry(id.to_string())
        .or_default()
        .track = "visit-only".into();
    desk.request(json!({"cmd":"desktop_closed","ids":[id]}))?;
    assert!(desk.request(load).is_err());
    assert!(desk.core.lib.lookup(id).is_err());
    assert!(desk.private(id));
    let (kind, saved) = desk.store().unwrap();
    assert_eq!(kind, 3);
    let text = std::str::from_utf8(&saved)?;
    for hidden in ["Selection.wav", "visit-only", &id.to_string()] {
        assert!(!text.contains(hidden));
    }
    Ok(())
}

#[test]
fn disconnecting_the_desktop_preserves_local_and_vault_matches_in_either_order() -> Result<()> {
    for first in [true, false] {
        let (a, _) = study(0)?;
        let (b, _) = study(1)?;
        let mut desk = Desk::open(b"", b"", b"", b"[]")?;
        let visit = json!({"cmd":"add_rows","desktop":true,"rows":[a,b]});
        if first {
            desk.request(visit.clone())?;
        }
        desk.request(json!({"cmd":"add_rows","vault":true,"rows":[a]}))?;
        desk.request(json!({"cmd":"add_rows","rows":[b]}))?;
        if !first {
            desk.request(visit)?;
        }
        desk.request(json!({"cmd":"desktop_closed","ids":[a.id,b.id]}))?;
        assert!(desk.core.lib.lookup(a.id).is_ok() && desk.private(a.id));
        assert!(desk.core.lib.lookup(b.id).is_ok() && !desk.private(b.id));
        let (_, saved) = desk.store().unwrap();
        let reopened = Desk::open(b"", b"", &saved, b"[]")?;
        assert!(reopened.core.lib.lookup(a.id).is_err());
        assert!(reopened.core.lib.lookup(b.id).is_ok());
    }
    Ok(())
}

#[test]
fn cloud_rejected_import_does_not_relabel_other_playlists() -> Result<()> {
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    let id = "waiting:0123456789abcdef";
    let request = |title: &str| {
        json!({
            "cmd":"playlist", "action":"create", "ids":[id], "name":"Reference",
            "labels":{(id):{"title":title}, "extra":{"title":"Ignored"}}
        })
    };
    desk.request(request("First"))?;
    assert!(desk.request(request("Second")).is_err());
    let shelf = desk.shelf.lock();
    assert_eq!(shelf.playlist_references.len(), 1);
    assert_eq!(shelf.playlist_references[id]["title"], "First");
    Ok(())
}

#[test]
fn cloud_lists_are_tab_only_and_indexing_does_not_request_audio() -> Result<()> {
    let (a, _) = study(0)?;
    let (b, _) = study(1)?;
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    desk.request(json!({"cmd":"add_rows","vault":true,"index":true,"rows":[a,b]}))?;
    desk.request(json!({"cmd":"add_rows","rows":[b]}))?;
    assert!(desk.request(json!({"cmd":"grid_next"}))?.is_null());
    assert_eq!(desk.request(json!({"cmd":"wanted"}))?, json!([]));
    let key = "mine-cloud-123";
    let list =
        json!({"key":key,"name":"Tab only","ids":[a.id,b.id],"rows":["one","two"],"folder":[]});
    let mount =
        json!({"cmd":"cloud","action":"replace","key":key,"expected":null,"list":list,"labels":{}});
    assert_eq!(desk.request(mount.clone())?, true);
    let edit = json!({"cmd":"playlist","action":"rename","key":key,"name":"From this tab"});
    assert!(desk.request(edit.clone()).is_err());
    desk.request(json!({"cmd":"cloud","action":"configure","edit":true}))?;
    desk.request(edit)?;
    assert_eq!(desk.request(mount)?, false);
    let changes = desk.request(json!({"cmd":"cloud","action":"changes"}))?;
    assert_eq!(changes["lists"][0]["list"]["name"], "From this tab");
    let (_, saved) = desk.store().unwrap();
    let text = String::from_utf8(saved.clone())?;
    assert!(
        !text.contains("From this tab") && !text.contains(key) && !text.contains(&a.id.to_string())
    );
    let reopened = Desk::open(b"", b"", &saved, b"[]")?;
    assert!(reopened.core.lib.lookup(b.id).is_ok());
    Ok(())
}

#[test]
fn cloud_preparation_rejects_stale_positions_and_ignores_local_copies() -> Result<()> {
    let (a, _) = study(0)?;
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    desk.request(json!({"cmd":"add_rows","vault":true,"index":true,"rows":[a]}))?;
    let read = json!({"cmd":"cloud","action":"prepared","id":a.id});
    assert!(desk.request(read.clone())?.is_null());
    desk.request(json!({"cmd":"cloud","action":"hydrate","row":a}))?;
    let before = desk.request(read.clone())?;
    let mut after = before.clone();
    after["marks"]["grid"] = json!(12.25);
    after["cues"] = json!([{"key":"pad","name":"Entry","kind":"cue","at":360,"slot":0,"end":null,"memory":true}]);
    let mut apply = json!({"cmd":"cloud","action":"prepare","expected":before,"preparation":after,"length":360,"id":a.id});
    assert!(desk.request(apply.clone()).is_err());
    assert_eq!(desk.request(read.clone())?, before);
    apply["length"] = json!(10_000_000);
    assert_eq!(desk.request(apply.clone())?, true);
    assert!(desk.request(apply)?.is_null());
    assert_eq!(desk.request(read.clone())?, after);
    desk.request(json!({"cmd":"cloud","action":"configure","edit":true}))?;
    desk.request(json!({"cmd":"cues","action":"note","id":a.id,"text":"visit","was":""}))?;
    assert_eq!(
        desk.request(json!({"cmd":"cloud","action":"changes"}))?["tracks"],
        json!([])
    );
    desk.timing_changed(a.id);
    assert_eq!(
        desk.request(json!({"cmd":"cloud","action":"changes"}))?["tracks"],
        json!([a.id])
    );
    desk.request(json!({"cmd":"add_rows","rows":[a]}))?;
    assert!(desk.request(read)?.is_null());
    Ok(())
}

#[test]
fn vault_cannot_replace_or_redirect_an_explicit_deck_load() -> Result<()> {
    let (row, _) = study(1)?;
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    desk.request(json!({"cmd":"add_rows", "rows":[row], "vault":true}))?;
    let load = json!({"cmd":"load_empty","side":1,"id":row.id});
    desk.request(load.clone())?;
    assert!(desk.request(load).is_err());
    let board = desk.session(|s| s.planned())?;
    assert_eq!(board.decks[0].id, Id::default());
    assert_eq!(board.decks[1].id, row.id);
    Ok(())
}

#[test]
fn unlock_tracks_checks_the_full_selection_before_touching_the_browser_library() -> Result<()> {
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    let [a, b, c] = [1, 2, 3].map(|n| Id([n; 32]));
    desk.add_rows(&json!({"rows":[row(1,"One.wav"),row(2,"Two.wav"),row(3,"Other.wav")]}))?;
    for id in [a, b, c] {
        desk.request(json!({"cmd":"privacy","id":id,"private":true}))?;
    }
    let result =
        desk.request(json!({"cmd":"playlist","action":"create","name":"Mix","ids":[a,b]}))?;
    let unlock = |ids: Vec<Id>| json!({"cmd":"privacy","action":"unlock_tracks","key":result["created"],"private":false,"ids":ids});
    assert!(desk.request(unlock(vec![a, c])).is_err());
    assert!(desk.private(a));
    desk.request(unlock(vec![a, b]))?;
    assert_eq!([a, b, c].map(|id| desk.private(id)), [false, false, true]);
    Ok(())
}

#[test]
fn a_private_file_stays_private_after_its_tags_change() -> Result<()> {
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    let row = |n: u8, path: &str| Entry {
        title: "Tide".into(),
        ..row(n, path)
    };
    let [old, new, other] = [1, 2, 3].map(|n| Id([n; 32]));
    let mark = |desk: &mut Desk, id: Id, on: bool| {
        desk.request(json!({"cmd":"privacy","id":id,"private":on}))
    };
    desk.add_rows(&json!({"rows":[row(1, "Music/a.wav"), row(3, "Music/b.wav")]}))?;
    mark(&mut desk, old, true)?;
    // The same file again, with other tags and so another hash.
    desk.add_rows(&json!({"rows":[row(2, "Music/a.wav")]}))?;
    let shown = |desk: &mut Desk| {
        let listed = desk.collection(&Value::Null)["catalog"]["private_tracks"].clone();
        [old, new, other].map(|id| {
            let private = desk.private(id);
            assert_eq!(listed.as_array().unwrap().contains(&json!(id)), private);
            assert_eq!(desk.shelf.lock().automatic(&desk.core.lib, id), !private);
            private
        })
    };
    assert_eq!(shown(&mut desk), [true, true, false]);
    let show = |desk: &mut Desk, id, private, expected| -> Result<()> {
        mark(desk, id, private)?;
        assert_eq!(shown(desk), expected);
        Ok(())
    };
    show(&mut desk, new, false, [true, false, false])?;
    mark(&mut desk, new, true)?;
    show(&mut desk, old, false, [false, true, false])?;
    // An identical copy in another folder, then an edit of the first
    // file. That version is copied and edited in turn.
    mark(&mut desk, other, true)?;
    let [edit, later] = [4, 5].map(|n| Id([n; 32]));
    for (copied, copy_path, edited_path, changed) in [
        (3, "Copy/b.wav", "Music/b.wav", edit),
        (4, "Third/b.wav", "Third/b.wav", later),
    ] {
        desk.add_rows(&json!({"rows":[row(copied, copy_path)]}))?;
        desk.add_rows(&json!({"rows":[row(copied + 1, edited_path)]}))?;
        assert!(desk.private(changed));
    }
    mark(&mut desk, later, false)?;
    assert!(!desk.private(later) && desk.private(edit) && desk.private(other));
    Ok(())
}

#[test]
fn recording_preview_never_follows_a_new_route_or_an_active_mix() {
    let mut desk = Desk::open(b"", b"", b"", b"[]").unwrap();
    let live = desk.core.mode.lock().session().unwrap().live.clone();
    live.lock().mix.board.master = 0.5;
    desk.core.preferences.speakers(0.5);
    assert_eq!(desk.preview_level(false), 0.25);
    assert!(desk.preview_level(true) < 0.);
    live.lock().mix.board.decks[0].playing = true;
    assert!(desk.preview_level(false) < 0.);
    desk.separate = true;
    live.lock().mix.phones.level = 0.75;
    assert_eq!(desk.preview_level(true), 0.75);
    live.lock().mix.board.decks[0].playing = false;
    assert!(desk.preview_level(false) < 0.);
    desk.separate = false;
    assert!(desk.preview_level(true) < 0.);
    // A room changes nothing: only this browser hears it.
    desk.core.mode.lock().session().unwrap().status.lock().role = Actor::Host;
    assert_eq!(desk.preview_level(false), 0.25);
}

#[test]
fn listener_boost_is_local_temporary_and_does_not_change_the_recording() -> Result<()> {
    let mut d = Desk::open(b"", b"", b"", b"[]")?;
    d.command("speakers", &json!({"value":0.5}))?;
    let gain =
        |d: &mut Desk, value: Value| d.command("speakers", &json!({"listener":true,"value":value}));
    assert!(gain(&mut d, json!(2.01)).is_err());
    for (value, level) in [(json!(2.), 2.), (json!(0.), 0.), (Value::Null, 0.5)] {
        gain(&mut d, value)?;
        let _ = d.store();
        assert_eq!(d.core.preferences.get().speakers, 0.5);
        for _ in 0..RATE / 200 {
            d.speakers.output([0., 0.]);
        }
        d.render(1, 0.);
        d.block[0].master = [0.25, -0.25];
        d.route_audio();
        assert_eq!(&d.audio[..2], &[0.25 * level, -0.25 * level]);
        assert_eq!(&d.audio[4..6], &[0.25, -0.25]);
    }
    Ok(())
}

#[test]
fn private_cue_isolated_from_speakers_and_clean_master() {
    let mut desk = Desk::open(b"", b"", b"", b"[]").unwrap();
    assert_eq!(desk.render(2, 0.).len(), 12);
    desk.speakers = Speakers::new(RATE, 0.);
    desk.block[0].master = [0.5, -0.5];
    desk.block[1].phones = [-0.25, 0.25];
    desk.route_audio();
    assert_eq!(&desk.audio[..4], &[0.; 4]);
    assert_eq!(&desk.audio[4..8], &[0., 0., -0.25, 0.25]);
    assert_eq!(&desk.audio[8..], &[0.5, -0.5, 0., 0.]);
}

#[test]
fn guest_preview_can_close_or_rejoin_during_playback() {
    let mut desk = Desk::open(b"", b"", b"", b"[]").unwrap();
    let invite = format!("listen/{}/{}", "ab".repeat(32), "cd".repeat(32));
    let join = |attempt, name: &str| json!({"cmd":"join","invite":invite,"attempt":attempt,"name":name,"preview":true});
    let cancel = |attempt| json!({"cmd":"cancel_room","attempt":attempt,"preview":true});
    desk.request(join(1, "Guest")).unwrap();
    desk.request(cancel(1)).unwrap();
    desk.request(join(2, "Guest")).unwrap();
    desk.request(cancel(1)).unwrap();
    assert_eq!(desk.joining, Some(2));
    {
        let mode = desk.core.mode.lock();
        let s = mode.session().unwrap();
        s.status.lock().role = Actor::Dj(1);
        s.live.lock().mix.board.decks[0].playing = true;
    }
    assert!(desk.request(json!({"cmd":"admitted","attempt":1})).is_err());
    assert_eq!(
        desk.request(json!({"cmd":"admitted","attempt":2})).unwrap(),
        true
    );
    assert!(desk.request(json!({"cmd":"offline"})).is_err());
    desk.request(cancel(2)).unwrap();
    desk.request(join(3, "Named")).unwrap();
    desk.request(cancel(2)).unwrap();
    assert_eq!(desk.joining, Some(3));
}

/// The browser's crate is the desktop's crate: same rows, same IDs,
/// and the samples a deck decodes from the generated files.
#[test]
fn browser_demo_crate_matches_the_generated_files() {
    let dir = std::env::temp_dir().join(format!("selecta-web-crate-{}", std::process::id()));
    demo::generate(&dir).unwrap();
    let native = Library::default();
    let native_ids = native.demos(&dir).unwrap();
    for (n, id) in native_ids.into_iter().enumerate() {
        let (made_row, made) = study(n).unwrap();
        let mut row = native.lookup(id).unwrap();
        row.path = row.path.file_name().unwrap().into();
        assert_eq!(json!(made_row), json!(row));
        let decoded = native.load(id).unwrap();
        assert!(decoded.data == made.data && decoded.peaks == made.peaks);
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn browser_select_applies_mute_only_when_requested() {
    let (mut row, _) = study(1).unwrap();
    row.path = "Music/Study.wav".into();
    for mute in [false, true] {
        let mut desk = Desk::open(b"", b"", b"", b"[]").unwrap();
        desk.request(json!({"cmd": "add_rows", "rows": [row]}))
            .unwrap();
        let mut change = json!({"op":"select","side":0,"id":row.id});
        if mute {
            change["mute_on_load"] = json!(true);
        }
        desk.request(json!({"cmd":"control", "change":change}))
            .unwrap();
        let board = desk.core.mode.lock().session().unwrap().planned();
        assert_eq!(board.decks[0].id, row.id);
        assert_eq!(board.decks[0].fader, if mute { 0. } else { 1. });
        assert!(!board.decks[0].playing);
    }
}

fn browser_cue_commands(desk: &mut Desk, id: Id, key: &str) -> Result<()> {
    let mut req =
        json!({"cmd":"cues","side":0,"id":id,"rev":1,"key":key,"at":123,"name":"Changed"});
    let before = desk.collection(&Value::Null)["catalog"].take();
    for action in ["store", "rename", "hide", "restore", "style", "remove"] {
        req["action"] = json!(action);
        let error = desk.request(req.clone()).unwrap_err();
        assert_eq!(error.to_string(), "Unknown cue action", "{action}");
    }
    req["action"] = json!("go");
    req["rev"] = json!(2);
    assert!(desk.request(req.clone()).is_err());
    req["rev"] = json!(1);
    desk.request(req)?;
    assert_eq!(desk.collection(&Value::Null)["catalog"], before);
    Ok(())
}

/// Own music in a tab: a row joins, its load waits for the clip the page
/// decodes, hot cues and memory cues land in the saved catalogue, and the
/// catalogue opens again after a reload.
#[test]
fn marker_browser_put_and_undo_persist_without_an_audio_device() -> Result<()> {
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    let id = Id([2; 32]);
    desk.request(json!({"cmd":"cues","action":"note","id":id,"was":"","text":"Track text"}))?;
    desk.session(|s| {
        s.live.lock().mix.board.decks[0] = Deck {
            id,
            length: 5000,
            rev: 1,
            pos: 200.,
            ..Default::default()
        }
    })?;
    let key = "mine-0123456789abcdef";
    let mut request = json!({"cmd":"cues","action":"put","side":0,"id":id,"rev":1,
        "puts":[{"key":key,"was":null,"now":{"memory":true,"pad":2,"end":600,"name":"Entry",
        "art":null,"hidden":false,"note":"Marker text","hover":false}}]});
    let reply = desk.request(request.clone())?;
    assert_eq!(reply[0]["now"]["at"], 200);
    assert!(desk.request(request.clone()).is_err());
    browser_cue_commands(&mut desk, id, key)?;
    let mut stored = vec![];
    while let Some((kind, bytes)) = desk.store() {
        if kind == 3 {
            stored = bytes;
        }
    }
    let mut again = Desk::open(b"", b"", &stored, b"[]")?;
    let catalog = &again.collection(&Value::Null)["catalog"];
    let notes = &catalog["notes"][id.to_string()];
    assert_eq!(notes["track"], "Track text");
    assert_eq!(notes["on"][key]["text"], "Marker text");
    assert_eq!(catalog["local"][id.to_string()]["cues"][0]["memory"], true);
    request["puts"][0]["was"] = reply[0]["now"].clone();
    request["puts"][0]["now"] = Value::Null;
    desk.request(request)?;
    let catalog = &desk.collection(&Value::Null)["catalog"];
    assert_eq!(
        catalog["notes"][id.to_string()],
        json!({"track":"Track text"})
    );
    assert_eq!(catalog["local"], json!({}));
    Ok(())
}

#[test]
fn borrowed_playback_ends_with_its_deck_and_is_absent_from_the_catalogue() -> Result<()> {
    let (row, clip) = study(1)?;
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    let id = Id([101; 32]);
    let offer = json!({"borrowed":row,"side":1,"analysis":null});
    let p = desk.clip_begin(clip.data.len())?;
    // SAFETY: the page writes the same number of complete stereo frames.
    unsafe { std::ptr::copy_nonoverlapping(clip.data.as_ptr().cast(), p, clip.data.len() * 2) };
    desk.clip_fill(clip.data.len())?;
    desk.clip_end(id, &clip.measured_wave(), &serde_json::to_vec(&offer)?)?;
    let borrowed = desk.request(json!({"cmd":"borrowed_row","id":id,"side":1}))?;
    assert_eq!(borrowed["path"], "");
    assert_eq!(borrowed["meta"].as_object().unwrap().len(), 1);
    assert!(desk.core.lib.lookup(id).is_err());
    let select = Change::select(1, id, row.marks, 0);
    desk.request(json!({"cmd":"control","change":select}))?;
    for _ in 0..200 {
        desk.render(128, 0.);
    }
    let d = desk.core.mode.lock().session()?.planned().decks[1];
    assert!(d.ready() && d.id == id);
    assert_eq!(desk.waveform(id)?, clip.wave());
    assert!(desk.core.lib.lookup(id).is_err());

    // A called memory cue is its Cue. The start it came with stays a stop.
    let start = d.marks.cue;
    catalog::add_cue(&mut desk.shelf.lock().local, id, 12345, None, String::new())?;
    for (forward, at) in [(false, 12345.), (true, start)] {
        desk.request(json!({"cmd":"cues","action":"adjacent","side":1,
            "id":id,"rev":d.rev,"forward":forward}))?;
        for _ in 0..4 {
            desk.render(128, 0.);
        }
        let now = desk.core.prepared(1)?;
        assert_eq!((now.pos, now.marks.cue), (at, at));
    }

    desk.request(json!({"cmd":"borrowed_discard","id":id}))?;
    assert!(desk.core.lib.borrowed_entry(id).is_some());
    let eject = Change::new(1, Op::Unload, 0.).on(&d);
    desk.request(json!({"cmd":"control","change":eject}))?;
    for _ in 0..200 {
        desk.render(128, 0.);
    }
    desk.request(json!({"cmd":"borrowed_discard","id":id}))?;
    assert!(
        desk.request(json!({"cmd":"control","change":select}))
            .is_err()
    );
    Ok(())
}

#[test]
fn own_music_loads_from_a_handed_over_clip_and_keeps_its_cues() {
    let (mut row, clip) = study(1).unwrap();
    row.path = "Music/Study.wav".into();
    let id = row.id;
    let mut desk = Desk::open(b"", b"", b"", b"[]").unwrap();
    let added = desk
        .request(json!({"cmd": "add_rows", "rows": [row]}))
        .unwrap();
    assert_eq!(added["new"], 1);
    let marks = desk.core.lib.lookup(id).unwrap().marks;
    let select = Change::select(0, id, marks, 0);
    desk.request(json!({"cmd": "control", "change": select}))
        .unwrap();
    assert_eq!(desk.request(json!({"cmd": "wanted"})).unwrap(), json!([id]));
    let p = desk.clip_begin(clip.data.len()).unwrap();
    // SAFETY: as the page does: write the frames where clip_begin said.
    unsafe { std::ptr::copy_nonoverlapping(clip.data.as_ptr().cast(), p, clip.data.len() * 2) };
    desk.clip_fill(clip.data.len()).unwrap();
    desk.clip_end(id, &clip.measured_wave(), b"null").unwrap();
    for _ in 0..200 {
        desk.render(128, 0.);
    }
    let d = desk.core.mode.lock().session().unwrap().planned().decks[0];
    assert!(d.ready() && d.id == id);
    assert_eq!(desk.waveform(id).unwrap(), clip.wave());
    // Another DJ loads the same track: the copy here is drawn at once.
    let swap = |clip| {
        let mode = desk.core.mode.lock();
        let mut live = mode.session().unwrap().live.lock();
        live.mix.clips[0].replace(clip).unwrap()
    };
    let own = swap(Clip::paged(id, clip.frames(), vec![]).unwrap().into());
    assert!(desk.waveform(id).unwrap() == clip.wave());
    swap(own);
    desk.request(json!({"cmd": "bank", "side": 0, "bank": "hot"}))
        .unwrap();
    desk.request(
        json!({"cmd": "pad", "side": 0, "slot": 2, "id": id, "rev": d.rev, "bank": "hot"}),
    )
    .unwrap();
    desk.request(json!({"cmd": "cues", "side": 0, "id": id, "rev": d.rev, "action": "memory"}))
        .unwrap();
    let edits = json!([{"original":{"at":400,"kind":"drop"},
        "replacement":{"at":0,"kind":"drop","origin":"manual","bass_at":300}}]);
    let mut save = json!({"cmd":"cues","side":0,"id":id,"rev":d.rev + 1,
        "action":"phrases","phrases":edits});
    assert!(desk.request(save.clone()).is_err());
    save["rev"] = json!(d.rev);
    desk.request(save).unwrap();
    let mut revised = d.marks;
    revised.grid = 32.;
    let mut update = json!({"cmd":"edit","side":0,"id":id,"rev":d.rev,
        "marks":revised,"phrases":[{"original":{"at":d.length}}]});
    assert!(desk.request(update.clone()).is_err());
    assert_eq!(desk.core.lib.lookup(id).unwrap().marks, d.marks);
    assert_eq!(
        desk.session(|s| s.planned().decks[0].marks).unwrap(),
        d.marks
    );
    update["phrases"] = edits;
    update["phrases"][0]["replacement"]["at"] = json!(32);
    desk.request(update.clone()).unwrap();
    let mut saved = None;
    while let Some((kind, bytes)) = desk.store() {
        if kind == 3 {
            saved = Some(bytes);
        }
    }
    let saved = saved.unwrap();
    let mut again = Desk::open(b"", b"", &saved, b"[]").unwrap();
    let lib = again.collection(&Value::Null);
    assert_eq!(lib["songs"][0]["id"], json!(id));
    assert_eq!(again.core.lib.lookup(id).unwrap().marks, revised);
    assert_eq!(
        lib["catalog"]["local"][id.to_string()]["phrases"],
        update["phrases"]
    );
    let cues = &lib["catalog"]["local"][id.to_string()]["cues"];
    assert_eq!(cues.as_array().unwrap().len(), 2);
    assert!(cues.as_array().unwrap().iter().any(|c| c["slot"] == 2));
    assert_eq!(desk.snapshot(false)["recent"], json!([]));
    desk.request(json!({"cmd":"control","change":Change::new(0,Op::Play,0.).on(&d)}))
        .unwrap();
    for _ in 0..200 {
        desk.render(128, 0.);
    }
    assert_eq!(desk.snapshot(false)["recent"], json!([[id, 1]]));
    assert_eq!(desk.collection(&Value::Null)["totals"][id.to_string()], 1);
    let before = desk.core.prepared(0).unwrap();
    let mut previous = json!({"cmd":"cues","action":"adjacent","side":0,
        "id":id,"rev":before.rev + 1,"forward":false,"hot_only":true});
    assert!(
        desk.request(previous.clone())
            .unwrap_err()
            .to_string()
            .contains("Track changed")
    );
    previous["rev"] = json!(before.rev);
    desk.request(previous.clone()).unwrap();
    for _ in 0..100 {
        desk.render(128, 0.);
    }
    let after = desk.core.prepared(0).unwrap();
    assert!(after.pos < before.pos);
    previous["hot_only"] = json!(false);
    previous["rev"] = json!(after.rev);
    desk.request(previous).unwrap();

    // A called memory cue is the deck's Cue. The saved start stays.
    let saved = desk.core.lib.lookup(id).unwrap().marks;
    let key = {
        let local = &mut desk.shelf.lock().local;
        catalog::add_cue(local, id, 12345, None, String::new()).unwrap();
        let memory = local[&id].cues.iter().find(|c| c.at == 12345);
        memory.unwrap().key.clone()
    };
    desk.request(json!({"cmd":"cues","action":"go","side":0,"id":id,"rev":after.rev,"key":key}))
        .unwrap();
    for _ in 0..4 {
        desk.render(128, 0.);
    }
    let called = desk.core.prepared(0).unwrap().marks;
    assert!(saved.cue != 12345. && called.cue == 12345.);
    assert_eq!(desk.core.lib.lookup(id).unwrap().marks, saved);
}

#[test]
fn personal_tags_round_trip_with_the_browser_catalogue() -> Result<()> {
    let mut desk = Desk::open(b"", b"", b"", b"[]")?;
    desk.add_rows(&json!({"rows":[row(1,"Music/a.wav")]}))?;
    let id = Id([1; 32]).to_string();
    let request = json!({"cmd":"track_tags","revision":0,"definitions":[{"id":"style","name":"Jungle","color":"#43efe2"}],"tracks":[{"key":id}],"add":["style"]});
    assert_eq!(desk.request(request.clone())?, 1);
    assert!(desk.request(request).is_err());
    let lib = desk.collection(&Value::Null);
    let (kind, bytes) = desk.store().context("Expected a catalogue write")?;
    assert_eq!(kind, 3);
    let mut reopened = Desk::open(b"", b"", &bytes, b"[]")?;
    let stored = reopened.collection(&Value::Null);
    assert_eq!(
        lib["catalog"]["track_tags"],
        stored["catalog"]["track_tags"]
    );
    assert_eq!(
        lib["catalog"]["track_tags"]["assigned"][&id],
        json!(["style"])
    );
    Ok(())
}
