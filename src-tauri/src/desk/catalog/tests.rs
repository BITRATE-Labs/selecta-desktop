use super::*;
use std::io::Write;
mod live_mapping;
mod midi_latency;

#[test]
fn playlist_drop_saves_compact_collection_with_order_and_metadata() -> Result<()> {
    let root = tempfile::tempdir()?;
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "playlist-test".into(),
    )?;
    let count = 4096u32;
    {
        let mut entries = desk.lib.entries.write();
        for n in 0..count {
            let mut id = Id::default();
            id.0[..4].copy_from_slice(&n.to_le_bytes());
            entries.insert(
                id,
                Entry {
                    id,
                    path: format!("Generated/{n}.wav").into(),
                    title: format!("Reflection {n:04}"),
                    artist: "Lumière".into(),
                    key: "Am".into(),
                    marks: Marks::default(),
                    tagged: true,
                    has_grid: true,
                    meta: [("genre".into(), "Liquid".into())].into(),
                },
            );
        }
    }
    let songs = desk.lib.list();
    let first = songs[1].id;
    let next = songs[0].id;
    let created = desk.library_request(
        "playlist",
        &json!({"action":"create","name":"Friday","id":first}),
    )?;
    let start = std::time::Instant::now();
    desk.library_request(
        "playlist",
        &json!({"action":"place","key":created["created"],"id":next}),
    )?;
    let elapsed = start.elapsed();
    let version = desk.generation.load(Ordering::Acquire);
    let delta = desk.playlist_delta(version - 1).unwrap();
    assert_eq!(delta["placement"]["ids"], json!([first, next]));
    assert_eq!(delta["placement"]["key"], created["created"]);
    assert!(desk.playlist_delta(version - 2).is_none());
    desk.data
        .lock()
        .catalog
        .private_lists
        .insert(created["created"].as_str().unwrap().into());
    assert!(desk.playlist_delta(version - 1).is_none());
    let bytes = fs::read(desk.root.join("collection.json"))?;
    eprintln!(
        "Playlist drop for {count} songs took {elapsed:?}, {} bytes",
        bytes.len()
    );
    let saved: Data = serde_json::from_slice(&bytes)?;
    assert_eq!(
        saved.catalog.playlists[0].ids,
        [first.to_string(), next.to_string()]
    );
    assert_eq!(saved.entries.len(), count as usize);
    assert_eq!(saved.entries[0].meta["genre"], "Liquid");
    assert!(bytes.len() < serde_json::to_vec_pretty(&saved)?.len());
    Ok(())
}

#[test]
fn memory_cue_snaps_on_the_source_grid_even_at_the_edges() {
    let mut d = Deck {
        length: 64_000,
        ..Deck::default()
    };
    d.marks.bpm = 120.;
    d.marks.grid = 19_000.;
    for (pos, expected) in [
        (0., 19_000),
        (30_999., 19_000),
        (31_001., 43_000),
        (63_999., 43_000),
        (64_000., 43_000),
    ] {
        d.pos = pos;
        assert_eq!(nearest_memory_beat(&d), expected);
    }
    d.marks.bpm = 174.;
    d.marks.grid = 1_010.5;
    d.pos = 35_128.;
    assert_eq!(nearest_memory_beat(&d), 34_114);
}

// A new, local signed 16-bit PCM file and two exports. Never inspect a real collection.
pub(super) fn original(path: &Path) {
    let mut out = fs::File::create_new(path).unwrap();
    let samples = 48000u32 * 2;
    for piece in [
        &b"RIFF"[..],
        &(36 + samples * 2).to_le_bytes(),
        b"WAVEfmt ",
        &16u32.to_le_bytes(),
        &1u16.to_le_bytes(),
        &1u16.to_le_bytes(),
        &48000u32.to_le_bytes(),
        &96000u32.to_le_bytes(),
        &2u16.to_le_bytes(),
        &16u16.to_le_bytes(),
        b"data",
        &(samples * 2).to_le_bytes(),
    ] {
        out.write_all(piece).unwrap();
    }
    let pcm = (0..samples)
        .flat_map(|i| (((i % 200) as i16 - 100) * 110).to_le_bytes())
        .collect::<Vec<_>>();
    out.write_all(&pcm).unwrap();
}

#[test]
fn refreshed_library_preserves_custom_cues_hidden_imports_and_local_lists() {
    let base = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work")
        .join(format!("fixture-{:016x}", rand::random::<u64>()));
    fs::create_dir_all(base.join("Imports")).unwrap();
    let path = base.join("a #1 & Æ.wav");
    let file = base.join("Imports/rekordbox.xml");
    original(&path);
    let url = url::Url::from_file_path(&path)
        .unwrap()
        .to_string()
        .replace("file:///", "file://localhost/")
        .replace('&', "&amp;");
    let make = |extra: &str, plays: usize| {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0"><COLLECTION Entries="2">
<TRACK TrackID="5" Location="{url}" Name="Glass &amp; Ice" Artist="A" PlayCount="{plays}" Album="Rose" Tonality="Gm" AverageBpm="172">
<TEMPO Inizio="0.550" Bpm="120" Battito="2" Metro="4/4"/><TEMPO Inizio="0.825" Bpm="172" Battito="1"/>
<POSITION_MARK Type="0" Num="0" Start="0.025" Name="In"/>
<POSITION_MARK Type="4" Num="-1" Start="0.2" End="0.4" Name="Turn"/>
<POSITION_MARK Type="0" Num="-1" Start="0.1" Name="Drop"/>{extra}
</TRACK>
<TRACK TrackID="6" Location="https://example.invalid/music.wav" Name="Offline"/>
</COLLECTION><PLAYLISTS><NODE Name="ROOT" Type="0"><NODE Name="Current" Type="0">
<NODE Name="Order" Type="1" KeyType="0"><TRACK Key="6"/><TRACK Key="5"/></NODE>
<NODE Name="Local paths" Type="1" KeyType="1"><TRACK Key="{url}"/></NODE></NODE></NODE></PLAYLISTS></DJ_PLAYLISTS>"#
        )
    };
    let xml = make("", 15);
    fs::write(&file, &xml).unwrap();
    let detect = exchange::discover(&base, &base, true);
    assert_eq!(detect.files, vec![file.clone()]);
    let staged = exchange::prepare(&file, |_, _| Ok(())).unwrap();
    let id = staged.audio[0].id;
    let lib = Library::default();
    let mut c = Catalog::default();
    c.merge(&lib, staged);
    let list = c.linked.as_ref().unwrap();
    assert_eq!(list.missing, 1);
    assert_eq!(list.lists[0].folder, ["Current"]);
    assert_eq!(list.lists[1].ids, [id.to_string()]);
    assert_eq!(list.lists[0].ids[1], id.to_string());
    let item = &list.items[&id.to_string()];
    assert_eq!(item.markers.len(), 3);
    assert_eq!(item.cues[1].end, Some(19200));
    assert_eq!(item.tempos.len(), 2);
    let e = lib.lookup(id).unwrap();
    assert_eq!(e.title, "Glass & Ice");
    assert_eq!(e.marks.bpm, 120.);
    assert_eq!(e.marks.grid, 2400.);
    assert!(e.has_grid);
    assert_eq!(e.marks.cue, 4800.);
    assert_eq!(e.marks.drop, 4800.);
    let first = list.lists[0].key.clone();
    c.list(
        &json!({"action":"duplicate","key":first,"name":"Warm up"}),
        &lib,
        None,
    )
    .unwrap();
    assert_eq!(c.playlists[0].ids, [id.to_string()]);
    c.additions = serde_json::from_value(json!([{
        "key":first, "source":file, "revision":"first", "rows":[
            {"id":id,"near":{"row":id,"nth":0,"after":true}}
        ]
    }]))
    .unwrap();
    c.local_cue(id, 7020, Some(1), "Top".into()).unwrap();
    c.local_cue(id, 8000, None, "Mine".into()).unwrap();
    let style = CueStyle {
        ink: Ink::Violet,
        icon: Symbol::Drop,
    };
    let owned = c.point(id, 1).unwrap().key.clone();
    c.style_cue(id, &owned, Some(style)).unwrap();
    c.style_cue(id, "hot-0", Some(style)).unwrap();
    assert!(c.style_cue(id, "missing", Some(style)).is_err());
    c.change_cue(id, "hot-0", "hide", "").unwrap();
    assert!(c.point(id, 0).is_none());
    assert!(c.change_cue(id, "hot-0", "remove", "").is_err());
    assert_eq!(fs::read_to_string(&file).unwrap(), xml);
    lib.entries.write().get_mut(&id).unwrap().marks.cue = 7612.;
    c.local.get_mut(&id).unwrap().manual = true;
    let extra = r#"<POSITION_MARK Type="0" Num="1" Start="0.72"/><POSITION_MARK Type="0" Num="2" Start="0.6"/>"#;
    let newer = make(extra, 19);
    fs::write(&file, &newer).unwrap();
    let staged = exchange::prepare(&file, |_, _| Ok(())).unwrap();
    c.merge(&lib, staged);
    let bytes = serde_json::to_vec(&c).unwrap();
    let mut c: Catalog = serde_json::from_slice(&bytes).unwrap();
    assert!(c.point(id, 0).is_none());
    assert_eq!(c.point(id, 1).unwrap().at, 7020);
    assert_eq!(c.point(id, 2).unwrap().at, 28800);
    assert_eq!(c.playlists[0].ids, [id.to_string()]);
    c.list(
        &json!({"action":"duplicate","key":first,"name":"Keep local additions"}),
        &lib,
        None,
    )
    .unwrap();
    assert_eq!(c.playlists[0].ids, [id.to_string(), id.to_string()]);
    assert_eq!(c.playlists[1].name, "Warm up");
    assert_eq!(
        c.linked.as_ref().unwrap().items[&id.to_string()].fields["PlayCount"],
        "19"
    );
    assert_eq!(c.local[&id].cues[1].name, "Mine");
    let key = c.point(id, 1).unwrap().key.clone();
    assert_eq!(c.local[&id].styles.get(&owned), Some(&style));
    c.change_cue(id, &key, "remove", "").unwrap();
    assert!(!c.local[&id].styles.contains_key(&owned));
    assert_eq!(c.local[&id].styles.get("hot-0"), Some(&style));
    assert_eq!(c.point(id, 1).unwrap().at, 34560);
    c.change_cue(id, "hot-0", "restore", "").unwrap();
    assert_eq!(c.point(id, 0).unwrap().at, 1200);
    assert_eq!(lib.lookup(id).unwrap().marks.cue, 7612.);
    assert_eq!(fs::read_to_string(&file).unwrap(), newer);
    assert!(exchange::prepare(&file, |_, _| bail!("test cancel")).is_err());
    fs::write(&file, "<DJ_PLAYLISTS><COLLECTION Entries=\"2\">").unwrap();
    assert!(exchange::prepare(&file, |_, _| Ok(())).is_err());
    assert_eq!(c.point(id, 0).unwrap().at, 1200);
}

// The library worker may finish while the previous row is still on screen.
#[test]
fn ordinary_load_reads_the_latest_grid_and_saved_pairs_keep_theirs() -> Result<()> {
    use std::time::{Duration, Instant};
    let root = tempfile::tempdir_in(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("work"),
    )?;
    original(&root.path().join("Sea.wav"));
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "grid-load".into(),
    )?;
    assert_eq!(desk.lib.import(root.path())?.0, 1);
    let old_row = desk.lib.list().remove(0);
    assert!(!old_row.tagged);
    let measured = Marks {
        bpm: 174.,
        grid: 10224.,
        ..Default::default()
    };
    {
        let mut entries = desk.lib.entries.write();
        let song = entries.get_mut(&old_row.id).unwrap();
        song.tagged = true;
        song.marks = measured;
    }
    // Regular loads send the edit ID alone. Recall sends the saved grid.
    let mut row = Change::new(0, Op::Select, 0.);
    row.id = old_row.id;
    desk.control(row)?;
    desk.control(Change::select(1, old_row.id, old_row.marks, 0))?;
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let board = desk.mode.lock().session()?.planned();
        if board.decks[..2].iter().all(|d| d.ready()) {
            assert_eq!(board.decks[0].marks, measured);
            assert_eq!(board.decks[1].marks, old_row.marks);
            return Ok(());
        }
        assert!(Instant::now() < deadline, "Missing library grid on load");
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn live_load_rechecks_the_target_and_resolves_the_file_before_muting() -> Result<()> {
    use std::time::{Duration, Instant};
    let root = tempfile::tempdir()?;
    original(&root.path().join("Sea.wav"));
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "live-load".into(),
    )?;
    desk.lib.import(root.path())?;
    let song = desk.lib.list().remove(0);
    let mut row = Change::new(0, Op::Select, 0.);
    row.id = song.id;
    desk.control(row)?;
    let live = desk.mode.lock().session()?.live.clone();
    let current = || live.lock().mix.board.decks[0];
    let wait = |test: &dyn Fn() -> bool| {
        let deadline = Instant::now() + Duration::from_secs(4);
        while !test() {
            assert!(
                Instant::now() < deadline,
                "Deck did not reach the expected state"
            );
            thread::sleep(Duration::from_millis(5));
        }
    };
    wait(&|| current().ready());
    let d = current();
    desk.control(Change::new(0, Op::Play, 0.).on(&d))?;
    wait(&|| current().playing);
    row.mute_on_load = true;
    row.replace_before = Some(d.rev + 1);
    assert!(desk.control(row).is_err());
    row.replace_before = Some(d.rev);
    let mut missing = row;
    missing.id = Id([77; 32]);
    assert!(desk.control(missing).is_err());
    assert!(current().playing && current().fader > 0.);
    desk.control(row)?;
    wait(&|| current().rev > d.rev && current().ready());
    assert!(!current().playing);
    assert_eq!(current().fader, 0.);

    let loaded = current();
    desk.control(Change::new(0, Op::Play, 0.).on(&loaded))?;
    wait(&|| current().playing);
    let mut eject = Change::new(0, Op::Unload, 1.).on(&loaded);
    assert!(desk.control(eject).is_err());
    eject.replace_before = Some(d.rev);
    assert!(desk.control(eject).is_err());
    assert!(current().playing);
    eject.replace_before = Some(loaded.rev);
    desk.control(eject)?;
    wait(&|| current().id == Id::default());
    Ok(())
}

#[test]
fn a_tagged_tempo_and_an_explicit_zero_downbeat_are_distinct() {
    let row = Entry {
        id: Id([11; 32]),
        path: "test.wav".into(),
        title: "Eight".into(),
        artist: String::new(),
        key: String::new(),
        tagged: true,
        has_grid: false,
        marks: Marks {
            bpm: 174.,
            ..Default::default()
        },
        meta: Default::default(),
    };
    let marks = row.marks;
    assert_eq!(cue_basis(marks, &row, None, false), CueBasis::Detected);
    assert_eq!(cue_basis(marks, &row, None, true), CueBasis::Grid);
    let mut saved = row.clone();
    saved.has_grid = true;
    assert_eq!(cue_basis(marks, &saved, None, false), CueBasis::Grid);
    let first = Marks {
        grid: 10224.,
        ..marks
    };
    assert_eq!(cue_basis(first, &row, None, false), CueBasis::Grid);
    let shifted = Marks {
        phrase_offset: 3,
        ..marks
    };
    assert_eq!(cue_basis(shifted, &saved, None, false), CueBasis::Phrases);
    let mut modified = saved.clone();
    modified.marks = shifted;
    let mut notes = Notes::default();
    notes.remember(&modified, &saved);
    // A phrase offset explicitly reset to zero is a valid choice.
    assert_eq!(
        cue_basis(marks, &saved, Some(&notes), false),
        CueBasis::Phrases
    );
    assert_eq!(
        cue_basis(first, &saved, Some(&notes), false),
        CueBasis::Grid
    );
    let mut old = json!(saved);
    old.as_object_mut().unwrap().remove("has_grid");
    assert!(!serde_json::from_value::<Entry>(old).unwrap().has_grid);
}

#[test]
fn changing_one_field_does_not_freeze_unrelated_export_updates() {
    let before = Entry {
        id: Id([7; 32]),
        path: "desk.wav".into(),
        title: "Old title".into(),
        artist: "Solo".into(),
        key: "F".into(),
        tagged: true,
        has_grid: true,
        marks: Marks {
            bpm: 172.,
            grid: 7.,
            cue: 180.,
            drop: 490.,
            ..Default::default()
        },
        meta: Default::default(),
    };
    let mut local = before.clone();
    local.marks.cue = 360.;
    let mut overlay = Notes::default();
    overlay.remember(&before, &local);
    let mut current = local.clone();
    current.key = "8A".into();
    current.marks.bpm = 174.;
    overlay.remember(&local, &current);
    let mut update = before.clone();
    update.artist = "Ensemble".into();
    update.title = "New title".into();
    update.marks = Marks {
        bpm: 128.,
        grid: 71.,
        cue: 190.,
        drop: 821.,
        ..Default::default()
    };
    update.key = "C".into();
    update.path = "new-location.wav".into();
    let kept: Notes = serde_json::from_slice(&serde_json::to_vec(&overlay).unwrap()).unwrap();
    kept.apply(&current, &mut update);
    assert_eq!(update.path, Path::new("new-location.wav"));
    assert_eq!(update.artist, "Ensemble");
    assert_eq!(update.title, "New title");
    assert_eq!(update.key, "8A");
    assert_eq!(update.marks.cue, 360.);
    assert_eq!(update.marks.drop, 821.);
    assert_eq!(update.marks.bpm, 174.);
    assert_eq!(update.marks.grid, 7.);

    // Profiles without per-field ownership must keep their existing edits.
    let legacy: Notes = serde_json::from_str(r#"{"manual":true,"cues":[],"hidden":[]}"#).unwrap();
    legacy.apply(&current, &mut update);
    assert_eq!(update.artist, "Solo");
    assert_eq!(update.title, "Old title");
    assert_eq!(update.marks.drop, 490.);
}

// Exercise the E1 decoder, catalogue settings, session queue and render clock
// as a single path. The four paused decks share one in-memory test edit.
// No WebView, controller, audio device or user's collection is opened.
fn flx_decks(length: usize) -> Result<Arc<Desk>> {
    let base = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work")
        .join(format!("pad-{:016x}", rand::random::<u64>()));
    let desk = Desk::new(base.join("Data"), base, "flx10".to_owned())?;
    Midi::start(&desk);
    let live = desk.mode.lock().session()?.live.clone();
    wait_for_midi(&desk, 0);
    let start = (length / 2) as f64;
    let id = Id([42; 32]);
    let clip = Arc::new(Clip::new(id, vec![[0.; 2]; length]));
    {
        let mut l = live.lock();
        for side in 0..4 {
            l.mix.clips[side] = Some(clip.clone());
            let d = &mut l.mix.board.decks[side];
            d.id = id;
            d.rev = 1;
            d.length = length;
            d.pos = start;
            d.marks.bpm = 174.;
        }
    }
    Ok(desk)
}

#[test]
fn pickup_tracks_the_physical_fader_without_moving_the_mix_until_crossing() -> Result<()> {
    let desk = flx_decks(480_000)?;
    let send = |n: u8| {
        desk.midi
            .test_message(&desk, "lab-flx", vec![[0xb0, 19, n], [0xb0, 51, 0]])
    };
    desk.dispatch(json!({"cmd":"midi_pickup","mode":"catch","overrides":{"mix.cross":"instant"}}))?;
    assert_eq!(
        desk.dispatch(json!({"cmd":"midi"}))?["pickup"]["mode"],
        "catch"
    );
    let initial = desk.snapshot(false);
    assert!(
        initial["midi_targets"]
            .as_array()
            .unwrap()
            .contains(&json!("a.fader"))
    );
    assert!(
        initial["midi_targets"]
            .as_array()
            .unwrap()
            .contains(&json!("mix.master"))
    );
    let live = desk.mode.lock().session()?.live.clone();
    live.lock().mix.board.decks[0].fader = 0.5;
    send(10)?;
    send(11)?;
    let first = desk.snapshot(false);
    assert_eq!(first["midi_positions"]["a.fader"]["waiting"], true);
    assert_eq!(live.lock().mix.board.decks[0].fader, 0.5);
    send(73)?;
    assert!(wait_for_midi(&desk, 1).decks[0].fader > 0.55);
    assert_eq!(
        desk.snapshot(false)["midi_positions"]["a.fader"]["waiting"],
        false
    );
    live.lock().mix.board.decks[0].fader = 0.3;
    assert_eq!(
        desk.snapshot(false)["midi_positions"]["a.fader"]["waiting"],
        true
    );
    send(80)?;
    assert_eq!(live.lock().mix.board.decks[0].fader, 0.3);
    desk.release_hardware();
    send(1)?;
    assert_eq!(
        desk.snapshot(false)["midi_positions"]["a.fader"]["waiting"],
        true
    );
    Ok(())
}

#[test]
fn another_dj_in_the_room_makes_the_crossfader_catch_and_shows_it_waiting() -> Result<()> {
    use selecta_room::stage::{Access, Person, View};
    let desk = flx_decks(480_000)?;
    let cross = |value: f64| {
        let g = crate::midi::Gesture {
            target: "mix.cross".into(),
            value,
            down: true,
            bank: None,
            fine: true,
        };
        desk.midi_gesture("lab-flx", g)
    };
    let shown = || desk.snapshot(false)["midi_positions"]["mix.cross"].clone();
    let (live, status) = {
        let mode = desk.mode.lock();
        let s = mode.session()?;
        (s.live.clone(), s.status.clone())
    };
    cross(0.5)?;
    wait_for_midi(&desk, 1);
    // The room moved it away from this controller.
    live.lock().mix.board.cross = 0.66;
    let person = |role, access| Person {
        role,
        access,
        ..Default::default()
    };
    let people = |access| {
        status.lock().group = Some(View {
            people: vec![
                person(Actor::Solo, Access::Owner),
                person(Actor::Dj(2), access),
            ],
            ..Default::default()
        });
    };
    people(Access::Member);
    let waiting = shown();
    assert_eq!(waiting["waiting"], true, "{waiting}");
    assert_eq!(waiting["moving"], false, "{waiting}");
    cross(0.4)?;
    thread::sleep(std::time::Duration::from_millis(100));
    assert_eq!(live.lock().mix.board.cross, 0.66);
    assert_eq!(shown()["value"], 0.4, "the mark follows the controller");
    // A listener is not a DJ, so the DJ's own Instant applies again.
    people(Access::Listener);
    assert_eq!(shown()["waiting"], false);
    cross(0.3)?;
    assert!(wait_for_midi(&desk, 2).cross < 0.);
    Ok(())
}

/// Fast 14-bit crossfader sweeps, a move about every millisecond. The red
/// mark is drawn by the rule in `src/pickup-rules.ts`, from one snapshot. A
/// loaded computer can hold the board back for longer than pickup allows (600
/// ms). Marks count until that happens; `pickup.rs` has the strict clock.
fn fast_sweep(desk: &Arc<Desk>, mode: &str) -> Result<()> {
    use std::time::{Duration, Instant};
    desk.dispatch(json!({"cmd":"midi_pickup","mode":mode,"overrides":{}}))?;
    let live = |shot: &Value| (shot["view"]["board"]["cross"].as_f64().unwrap() + 1.) / 2.;
    let red = |shot: &Value| {
        let p = &shot["midi_positions"]["mix.cross"];
        p["moving"] != true && (p["value"].as_f64().unwrap() - live(shot)).abs() >= 1. / 127.
    };
    let path = (0..150)
        .map(|i| 0.5 + f64::from(i) / 300.)
        .chain((0..=300).map(|i| 1. - f64::from(i) / 300.))
        .chain((0..=240).map(|i| f64::from(i) / 300.));
    let mut sent: Vec<(Instant, f64)> = vec![];
    // The newest move the board has reached, and whether it fell too far back.
    let (mut reached, mut late, mut marks) = (0, false, vec![]);
    let mut look = |sent: &[(Instant, f64)]| {
        let shot = desk.snapshot(false);
        let x = live(&shot);
        let next = sent[reached..].iter().position(|s| (s.1 - x).abs() < 0.001);
        reached += next.unwrap_or(0);
        let lag = sent.get(reached + 1).map(|s| s.0.elapsed());
        late |= lag.is_some_and(|t| t >= Duration::from_millis(600));
        if !late && red(&shot) {
            marks.push((x, lag, shot["midi_positions"]["mix.cross"].clone()));
        }
    };
    for (n, value) in path.enumerate() {
        sent.push((Instant::now(), value));
        let g = crate::midi::Gesture {
            target: "mix.cross".into(),
            value,
            down: true,
            bank: None,
            fine: true,
        };
        desk.midi_gesture("lab-flx", g)?;
        if n % 8 == 0 {
            look(&sent);
        }
        thread::sleep(Duration::from_millis(1));
    }
    let last = sent.last().unwrap().1;
    let until = Instant::now() + Duration::from_secs(10);
    let cross = || {
        (desk
            .mode
            .lock()
            .session()
            .unwrap()
            .live
            .lock()
            .mix
            .board
            .cross
            + 1.)
            / 2.
    };
    while (f64::from(cross()) - last).abs() > 0.001 && Instant::now() < until {
        look(&sent);
        thread::sleep(Duration::from_millis(5));
    }
    assert!(marks.is_empty(), "{mode}: red marks in a sweep {marks:?}");
    assert!((f64::from(cross()) - last).abs() < 0.001, "{mode}: lost");
    assert!(!red(&desk.snapshot(false)), "{mode}: red at rest");
    // Moved on screen, back onto the path the controller just took.
    desk.dispatch(
        json!({"cmd":"control","via":"mouse","change":{"op":"cross","side":0,
        "value":-0.5,"id":Id::default(),"rev":0}}),
    )?;
    let until = Instant::now() + Duration::from_secs(10);
    let mut shot = desk.snapshot(false);
    while live(&shot) != 0.25 {
        assert!(Instant::now() < until, "{mode}: the screen move was lost");
        thread::sleep(Duration::from_millis(5));
        shot = desk.snapshot(false);
    }
    assert!(red(&shot), "{mode}: a screen move stayed hidden");
    // Reach the board again for the next sweep.
    desk.release_hardware();
    desk.dispatch(
        json!({"cmd":"control","via":"mouse","change":{"op":"cross","side":0,
        "value":0.,"id":Id::default(),"rev":0}}),
    )?;
    let until = Instant::now() + Duration::from_secs(10);
    while cross() != 0.5 && Instant::now() < until {
        thread::sleep(Duration::from_millis(5));
    }
    Ok(())
}

#[test]
fn a_fast_sweep_alone_never_shows_the_controller_mark() -> Result<()> {
    let desk = flx_decks(480_000)?;
    fast_sweep(&desk, "instant")?;
    fast_sweep(&desk, "catch")
}

#[test]
#[ignore = "bench check: a loaded computer makes the room resync mid-sweep"]
fn a_fast_sweep_in_a_room_never_shows_the_controller_mark() -> Result<()> {
    use selecta_room::stage::{Playout, Relay};
    use std::time::{Duration, Instant};
    let desk = flx_decks(480_000)?;
    let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?.with_playout(Playout::Internet);
    let invite = relay.invite();
    thread::spawn(move || relay.run(Duration::from_secs(1)));
    desk.dispatch(json!({"cmd":"join","invite":invite,"name":"Sweep","replaceDecks":null}))?;
    let until = Instant::now() + Duration::from_secs(10);
    while !desk.mode.lock().session()?.status.lock().online {
        assert!(Instant::now() < until, "the room never went live");
        thread::sleep(Duration::from_millis(10));
    }
    fast_sweep(&desk, "instant")?;
    fast_sweep(&desk, "catch")
}

fn wait_for_midi(desk: &Desk, need: u64) -> Board {
    use std::time::{Duration, Instant};
    let live = desk.mode.lock().session().unwrap().live.clone();
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if desk.audio.status.lock().running {
            let l = live.lock();
            if l.mix.seq >= need {
                assert_eq!(l.mix.seq, need, "Unexpected extra controller move");
                return l.mix.board;
            }
        }
        assert!(Instant::now() < deadline, "Waiting for move {need}");
        thread::sleep(Duration::from_millis(1));
    }
}

#[test]
fn flx10_master_matches_the_deck_button_on_repeated_presses() -> Result<()> {
    let desk = flx_decks(96_000)?;
    let press = |seq: u64, side: u8, note: u8| -> Result<Board> {
        let status = 0x90 + side;
        desk.midi.test_message(
            &desk,
            "lab-flx",
            vec![[status, note, 127], [status, note, 0]],
        )?;
        Ok(wait_for_midi(&desk, seq))
    };
    {
        let mode = desk.mode.lock();
        mode.session()?.live.lock().mix.board.tempo_master = Some(0);
    }
    // The first deck is already master. Selecting it must keep it selected.
    assert_eq!(press(1, 0, 92)?.tempo_master, Some(0));
    let first = press(2, 3, 88)?;
    assert!(first.decks[3].sync && first.decks[3].leader == 0);
    for (seq, side) in [1u8, 1, 2, 3, 3, 0].into_iter().enumerate() {
        let b = press(3 + seq as u64, side, 92)?;
        assert_eq!(b.tempo_master, Some(side as usize));
        assert_eq!(b.decks[3].leader, side as usize);
        assert!(b.decks[3].sync);
        assert!(
            b.decks[..4]
                .iter()
                .all(|d| !d.playing && d.starts == 0 && d.pos == 48_000.)
        );
    }
    Ok(())
}

#[test]
fn flx10_jumps_reach_the_right_playhead_once_per_hit() -> Result<()> {
    let length = 4_800_000;
    let desk = flx_decks(length)?;
    let until = |need| wait_for_midi(&desk, need);
    let start = (length / 2) as f64;
    let step = 48000. * 60. / 174.;
    let mut seq = 0;
    let mut intended = [0i32; 4];
    let verify = |b: Board, offsets: [i32; 4]| {
        for (deck, offset) in b.decks.into_iter().zip(offsets) {
            assert!(
                (deck.pos - start - step * f64::from(offset)).abs() < 0.001,
                "Wanted {offset} beats, got {} frames",
                deck.pos - start
            );
            assert!(!deck.playing && deck.starts == 0);
        }
    };
    let defaults = [
        [-1, 1, -4, 4, -16, 16, -64, 64],
        [-2, 2, -8, 8, -32, 32, -128, 128],
    ];
    for i in 0..4 {
        let channel = 0x90 + i as u8;
        for (note, beats) in [(0x5e, -4), (0x5f, 4), (0x61, -16), (0x62, 16)] {
            desk.midi.test_message(
                &desk,
                "lab-flx",
                vec![[channel, note, 127], [channel, note, 0]],
            )?;
            seq += 1;
            intended[i] += beats;
            verify(until(seq), intended);
        }
        for (page, assignments) in defaults.into_iter().enumerate() {
            for shifted in [false, true] {
                let channel = 0x97 + 2 * i as u8 + u8::from(shifted);
                for (slot, jump) in assignments.into_iter().enumerate() {
                    // Begin on an unrelated bank to catch use of a stale window state.
                    desk.bank(i, Bank::Hot, 1 - page as u8)?;
                    let note = 0x20 + (page * 8 + slot) as u8;
                    desk.midi.test_message(
                        &desk,
                        "lab-flx",
                        vec![
                            [channel, note, 127],
                            [channel, note, 127],
                            [channel, note, 27],
                            [channel - 16, note, 99],
                        ],
                    )?;
                    seq += 1;
                    intended[i] += if shifted { -jump } else { jump };
                    verify(until(seq), intended);
                    let panel = desk.feedback_panel().unwrap();
                    assert_eq!((panel.modes[i], panel.pages[i]), (2, page as u8));
                }
            }
        }
    }
    assert_eq!(intended, [0; 4]);
    // 32 presses interleaved across layers, no polling between presses.
    let mut burst = vec![];
    for slot in [1, 3, 5, 0, 2, 7, 4, 1] {
        for i in 0..4 {
            let channel = 0x97 + 2 * i + (i % 2);
            burst.extend([[channel, 0x20 + slot, 127], [channel, 0x20 + slot, 0]]);
            seq += 1;
        }
    }
    desk.midi.test_message(&desk, "lab-flx", burst)?;
    verify(until(seq), [65, -65, 65, -65]);
    println!(
        "FLX10 Beat Jump: 16 arrows, 128 individual pads and 32 interleaved hits on four decks, {seq} changes and no starts"
    );
    Ok(())
}

#[test]
fn private_crates_block_the_same_edit_from_any_view_and_survive_restart() {
    let x = Id([1; 32]);
    let y = Id([2; 32]);
    let mut c: Catalog = serde_json::from_str("{}").unwrap();
    let library = Library::default();
    for (key, tracks) in [
        ("mine-one", vec![x.to_string()]),
        ("mine-two", vec![y.to_string(), x.to_string()]),
    ] {
        c.playlists.push(List {
            key: key.to_string(),
            name: key.to_string(),
            ids: tracks,
            ..Default::default()
        });
    }
    assert!(c.automatic(x));
    c.privacy(&json!({"key":"mine-one","private":true}), &library, &[])
        .unwrap();
    let mut c: Catalog = serde_json::from_str(&serde_json::to_string(&c).unwrap()).unwrap();
    assert!(!c.automatic(x) && c.protected(x) && c.automatic(y));
    c.playlists[0].ids.push(y.to_string());
    assert!(!c.automatic(y));
    c.private_tracks.insert(x.to_string());
    c.privacy(&json!({"key":"mine-one","private":false}), &library, &[])
        .unwrap();
    assert!(!c.automatic(x) && c.automatic(y));
    c.previews_off = true;
    assert!(!c.automatic(y) && !c.protected(y));
}

// A late Reverse release must not cancel our obligation to release the wheel.
#[test]
fn flx10_releases_the_wheel_even_if_reverse_was_released_first() -> Result<()> {
    for layer_change in [false, true] {
        let desk = flx_decks(480_000)?;
        let send = |msg| desk.midi.test_message(&desk, "lab-flx", vec![msg]);
        send([0x90, 0x0b, 127])?;
        send([0x90, 0x0b, 0])?;
        assert!(wait_for_midi(&desk, 1).decks[0].playing);
        send([0x90, 0x15, 127])?;
        assert!(wait_for_midi(&desk, 2).decks[0].jog.reverse);
        send([0x90, 0x36, 127])?;
        assert!(wait_for_midi(&desk, 3).decks[0].jog.touch);
        send([0x90, 0x15, 0])?;
        let held = wait_for_midi(&desk, 4).decks[0];
        assert!(held.jog.touch && !held.jog.reverse && !held.sounding());
        if layer_change {
            send([0x90, 0x3c, 0])?;
            send([0x92, 0x3c, 127])?;
        } else {
            desk.release_hardware();
        }
        let released = wait_for_midi(&desk, 5).decks[0];
        assert!(!released.jog.moving() && released.sounding());
        assert_eq!(released.starts, held.starts);
    }
    Ok(())
}

// E1 F13/F14: Beat FX CH SELECT 94 10-16, BEAT FX SELECT 94 20-2D,
// LEVEL/DEPTH B4 02/22 and ON/OFF 94 47 reach the board through the
// FLX10 decoder. No mic is assigned here, so the mic position must refuse.
#[test]
fn flx10_beat_fx_selectors_and_depth_reach_the_board() -> Result<()> {
    use std::time::{Duration, Instant};
    let desk = flx_decks(96_000)?;
    let live = desk.mode.lock().session()?.live.clone();
    let send = |msgs: Vec<[u8; 3]>| desk.midi.test_message(&desk, "lab-flx", msgs);
    let until = |what: &str, ok: &dyn Fn(&selecta_engine::beat_fx::BeatFx) -> bool| {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if ok(&live.lock().mix.board.beat_fx) {
                return;
            }
            assert!(Instant::now() < deadline, "Waiting for {what}");
            thread::sleep(Duration::from_millis(1));
        }
    };
    // Each rotary position is its own note. Leaving one sends 00.
    let mut last = 0x14;
    for (n, target) in [
        (0x16, SAMPLER),
        (0x10, 0),
        (0x11, 1),
        (0x12, 2),
        (0x13, 3),
        (0x14, DECKS),
    ] {
        send(vec![[0x94, last, 0], [0x94, n, 0x7f]])?;
        until(&format!("target {target}"), &|fx| fx.target == target);
        last = n;
    }
    send(vec![[0x94, 0x47, 0x7f], [0x94, 0x47, 0]])?;
    until("on", &|fx| fx.on);
    let err = send(vec![[0x94, last, 0], [0x94, 0x15, 0x7f]]).unwrap_err();
    assert!(err.to_string().contains("Assign a mic"), "{err}");
    until("mic refusal turns the send off", &|fx| {
        !fx.on && fx.target == DECKS
    });
    let mut last = 0x20;
    for n in (0x20..=0x2d).rev() {
        send(vec![[0x94, last, 0], [0x94, n, 0x7f]])?;
        until(&format!("effect {n:x}"), &|fx| fx.effect == n - 0x20);
        last = n;
    }
    for raw in [0u16, 4223, 16383] {
        send(vec![
            [0xb4, 0x02, (raw >> 7) as u8],
            [0xb4, 0x22, (raw & 127) as u8],
        ])?;
        until(&format!("depth {raw}"), &|fx| {
            (fx.depth - raw as f32 / 16383.).abs() < 1e-4
        });
    }
    Ok(())
}

#[test]
fn flx10_each_sound_color_button_toggles_on_then_off() -> Result<()> {
    let desk = flx_decks(96_000)?;
    let mut seq = 0;
    assert_eq!(wait_for_midi(&desk, seq).fx, ColorFx::Off);
    for (note, index) in [2, 3, 4, 5, 6, 1].into_iter().enumerate() {
        for expected in [ColorFx::ALL[index], ColorFx::Off] {
            desk.midi.test_message(
                &desk,
                "lab-flx",
                vec![[0x96, note as u8, 127], [0x96, note as u8, 0]],
            )?;
            seq += 1;
            assert_eq!(wait_for_midi(&desk, seq).fx, expected);
        }
    }
    Ok(())
}

#[test]
fn single_playlist_review_keeps_order_refs_and_imports_only_the_selection() -> Result<()> {
    let root = tempfile::tempdir()?;
    let audio = root.path().join("Sea Æ.wav");
    original(&audio);
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "playlist-test".into(),
    )?;
    desk.lib.import(root.path())?;
    let id = desk.lib.list()[0].id.to_string();
    let xml = root.path().join("Colour.xml");
    fs::write(
        &xml,
        format!(
            r#"<DJ_PLAYLISTS><COLLECTION Entries="3">
    <TRACK TrackID="1" Location="{}"/>
    <TRACK TrackID="2" Name="Spark" Artist="Mundo" Location="file://localhost/soundcloud:tracks:2336775251"/>
    <TRACK TrackID="3" Location="file://localhost//v4/catalog/tracks/17994844/"/>
    </COLLECTION><PLAYLISTS><NODE Name="ROOT" Type="0">
    <NODE Type="1" Name="Other"><TRACK Key="99"/></NODE>
    <NODE Type="1" Name="Colour"><TRACK Key="2"/><TRACK Key="1"/><TRACK Key="3"/><TRACK Key="1"/></NODE>
    </NODE></PLAYLISTS></DJ_PLAYLISTS>"#,
            url::Url::from_file_path(&audio).unwrap()
        ),
    )?;
    let plan = desk.preview_playlist(xml.clone())?;
    assert_eq!(plan["lists"][0]["missing"], 1);
    assert_eq!(plan["lists"][1]["local"], 2);
    assert_eq!(plan["lists"][1]["references"], 2);
    assert!(desk.data.lock().catalog.playlists.is_empty());
    let apply =
        |p: &Value, i: usize| desk.accept_playlist(&json!({"ticket":p["ticket"],"index":i}));
    assert!(apply(&plan, 0).is_err());
    let plan = desk.preview_playlist(xml.clone())?;
    let saved = apply(&plan, 1)?;
    assert!(apply(&plan, 1).is_err());
    let again = apply(&desk.preview_playlist(xml)?, 1)?;
    assert_eq!(saved["key"], again["key"]);
    {
        let data = desk.data.lock();
        let c = &data.catalog;
        assert_eq!(c.playlists.len(), 1);
        assert!(c.private_lists.contains(&c.playlists[0].key));
        assert_eq!(
            c.playlists[0].ids,
            [
                "ref:soundcloud:2336775251",
                &id,
                "ref:beatport:17994844",
                &id
            ]
        );
        assert_eq!(
            c.playlist_references["ref:soundcloud:2336775251"]["title"],
            "Spark"
        );
    }
    let m = root.path().join("Colour.m3u8");
    fs::write(
        &m,
        format!(
            "\u{feff}#EXTM3U\n#EXTINF:199,Sea\n{}\nSea Æ.wav\n",
            audio.display()
        ),
    )?;
    let plan = desk.preview_playlist(m.clone())?;
    assert_eq!(plan["lists"][0]["local"], 2);
    assert!(apply(&plan, 1).is_err());
    let saved = apply(&desk.preview_playlist(m.clone())?, 0)?;
    assert_eq!(saved["name"], "Colour (2)");
    fs::write(&m, "https://example.invalid/a.mp3\n../missing.mp3\n")?;
    let bad = desk.preview_playlist(m)?;
    assert_eq!(bad["lists"][0]["missing"], 2);
    assert!(apply(&bad, 0).is_err());
    assert_eq!(desk.data.lock().catalog.playlists.len(), 2);
    Ok(())
}

#[test]
fn link_reference_respects_each_playlists_privacy_and_exact_row() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("my copy.wav");
    original(&path);
    let desk = Desk::new(
        root.path().join("Data"),
        root.path().to_owned(),
        "link-test".into(),
    )?;
    let id = "ref:soundcloud:1733835861";
    let row = List {
        key: "mine-1".into(),
        name: "Colour".into(),
        ids: vec![id.into(), id.into()],
        folder: vec![],
    };
    {
        let mut data = desk.data.lock();
        data.catalog.playlists = vec![
            row.clone(),
            List {
                key: "mine-2".into(),
                ..row
            },
        ];
        data.catalog
            .playlist_references
            .insert(id.into(), Default::default());
    }
    let link = |at| desk.link_reference_file("mine-1", id, at, &path, None);
    assert!(link(2).is_err());
    let local = link(1)?;
    {
        let data = desk.data.lock();
        assert!(!data.catalog.private_lists.contains("mine-1"));
        assert!(!data.catalog.protected(local));
        assert_eq!(data.catalog.playlists[0].ids[0], id);
        assert_eq!(data.catalog.playlists[1].ids, [id, id]);
    }
    desk.data
        .lock()
        .catalog
        .private_lists
        .insert("mine-1".into());
    assert!(link(2).is_err());
    assert!(link(1).is_err());
    let data = desk.data.lock();
    assert_eq!(
        data.catalog.playlists[0].ids,
        [id, local.to_string().as_str()]
    );
    assert_eq!(data.catalog.playlists[1].ids, [id, id]);
    assert!(data.catalog.protected(local));
    assert_eq!(desk.lib.list().len(), 1);
    drop(data);
    let existing = |expected| desk.link_reference_file("mine-1", id, 0, &path, Some(expected));
    assert!(existing(Id::default()).is_err());
    assert_eq!(desk.data.lock().catalog.playlists[0].ids[0], id);
    assert_eq!(existing(local)?, local);
    assert_eq!(desk.lib.list().len(), 1);
    assert_eq!(desk.data.lock().catalog.playlists[1].ids, [id, id]);
    Ok(())
}

#[test]
fn portable_playlist_round_trip_uses_exact_files_and_preserves_private_edits() -> Result<()> {
    let root = tempfile::tempdir()?;
    let src = Desk::new(
        root.path().join("Home"),
        root.path().to_owned(),
        "package-home".into(),
    )?;
    let dest = Desk::new(
        root.path().join("Away"),
        root.path().to_owned(),
        "package-away".into(),
    )?;
    let path = root.path().join("Source.wav");
    original(&path);
    let mut entry = scan(&path)?;
    let id = entry.id;
    entry.marks.grid = 1_234.;
    entry.marks.bpm = 174.;
    entry.has_grid = true;
    entry.tagged = true;
    entry.title = "Carry me".into();
    src.lib.entries.write().insert(id, entry);
    let ids = vec![
        id.to_string(),
        "ref:soundcloud:45".into(),
        id.to_string(),
        "ref:beatport:33".into(),
    ];
    src.data.lock().catalog.playlists.push(List {
        key: "mine-1".into(),
        name: "Travel".into(),
        folder: vec![],
        ids: ids.clone(),
    });
    let small = root.path().join("List.selecta");
    let full = root.path().join("Full.selecta");
    src.export_package("mine-1", false, false, &small)?;
    let report = src.export_package("mine-1", true, true, &full)?;
    assert_eq!(report["files"], 1);
    assert_eq!(report["references"], 2);
    let import = |v: &Value| dest.accept_playlist(&json!({"ticket":v["ticket"],"index":0}));
    let preview = dest.preview_playlist(small.clone())?;
    assert_eq!(preview["package"]["offline"], 2);
    assert!(dest.lib.list().is_empty());
    let saved = import(&preview)?;
    assert_eq!(
        dest.data.lock().catalog.playlist_references[&id.to_string()]["title"],
        "Carry me"
    );
    let preview = dest.preview_playlist(full.clone())?;
    assert_eq!(preview["package"]["files"], 1);
    assert_eq!(preview["lists"][0]["local"], 2);
    assert!(dest.lib.list().is_empty());
    let added = import(&preview)?;
    assert_eq!(added["key"], saved["key"]);
    let copy = dest.lib.lookup(id)?;
    assert!(copy.path.starts_with(&dest.root));
    assert_eq!(scan(&copy.path)?.id, id);
    assert_eq!(copy.marks.grid, 1234.);
    assert_eq!(copy.marks.bpm, 174.);
    dest.lib.entries.write().get_mut(&id).unwrap().marks.grid = 2345.;
    assert!(import(&dest.preview_playlist(full.clone())?)?["existing"] == true);
    assert_eq!(dest.lib.lookup(id)?.marks.grid, 2345.);
    assert_eq!(dest.lib.lookup(id)?.path, copy.path);
    assert_eq!(dest.lib.list().len(), 1);
    {
        let data = dest.data.lock();
        assert_eq!(data.catalog.playlists.len(), 1);
        assert_eq!(data.catalog.playlists[0].ids, ids);
        assert!(data.catalog.protected(id));
    }
    let stale = dest.preview_playlist(full.clone())?;
    fs::copy(small, full)?;
    assert!(import(&stale).is_err());
    assert_eq!(dest.data.lock().catalog.playlists.len(), 1);
    Ok(())
}

// Each case starts from a profile saved twice: "Older" is in the good copy,
// "Older" and "Newer" are in the current file.
fn twice_saved() -> Result<(tempfile::TempDir, PathBuf)> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("Data");
    let desk = reopen(&dir)?;
    for name in ["Older", "Newer"] {
        desk.library_request("playlist", &json!({"action":"create","name":name}))?;
    }
    Ok((dir, root))
}
fn reopen(dir: &tempfile::TempDir) -> Result<Arc<Desk>> {
    let base = dir.path().to_owned();
    // A background worker can hold the previous desk, and its lock, a moment longer.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        match Desk::new(base.join("Data"), base.clone(), "auto-saves".into()) {
            Err(e) if e.to_string().contains("in use") && std::time::Instant::now() < deadline => {
                thread::sleep(std::time::Duration::from_millis(5));
            }
            result => return result,
        }
    }
}
fn names(desk: &Desk) -> Vec<String> {
    let data = desk.data.lock();
    let mut names: Vec<_> = data.catalog.playlists.iter().map(|l| &l.name).collect();
    names.sort();
    names.into_iter().cloned().collect()
}
fn files(root: &std::path::Path) -> Result<Vec<String>> {
    let mut found = vec![];
    for f in fs::read_dir(root)? {
        let name = f?.file_name().to_string_lossy().into_owned();
        if name.starts_with("collection.") && name != "collection.lock" {
            found.push(name);
        }
    }
    found.sort();
    Ok(found)
}

#[test]
fn a_new_profile_starts_empty_and_each_save_keeps_the_previous_contents() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("Data");
    let desk = reopen(&dir)?;
    assert!(names(&desk).is_empty() && files(&root)?.is_empty());
    assert_eq!(desk.take_warning(), "");
    let mut previous = None;
    for name in ["A", "B", "C"] {
        desk.library_request("playlist", &json!({"action":"create","name":name}))?;
        assert_eq!(fs::read(root.join("collection.good.json")).ok(), previous);
        previous = Some(fs::read(root.join("collection.json"))?);
    }
    assert_eq!(files(&root)?, ["collection.good.json", "collection.json"]);
    // Damage behind the app's back must not reach the good copy.
    let good = fs::read(root.join("collection.good.json"))?;
    fs::write(root.join("collection.json"), b"{\"entries\":[")?;
    desk.library_request("playlist", &json!({"action":"create","name":"D"}))?;
    assert_eq!(fs::read(root.join("collection.good.json"))?, good);
    drop(desk);
    let desk = reopen(&dir)?;
    assert_eq!(names(&desk), ["A", "B", "C", "D"]);
    assert_eq!(desk.take_warning(), "");
    Ok(())
}

#[test]
fn a_damaged_or_missing_library_opens_from_the_good_copy() -> Result<()> {
    let whole = {
        let (_dir, root) = twice_saved()?;
        fs::read(root.join("collection.json"))?
    };
    let half = whole[..whole.len() / 2].to_vec();
    let zeros = vec![0; whole.len()];
    for damage in [Some(half), Some(vec![]), Some(zeros), None] {
        let (dir, root) = twice_saved()?;
        let main = root.join("collection.json");
        let good = fs::read(root.join("collection.good.json"))?;
        match &damage {
            Some(bytes) => fs::write(&main, bytes)?,
            None => fs::remove_file(&main)?,
        }
        let desk = reopen(&dir)?;
        assert_eq!(names(&desk), ["Older"]);
        let warning = desk.take_warning().as_str().unwrap().to_owned();
        assert!(warning.contains("last good copy"), "{warning}");
        assert_eq!(fs::read(&main)?, good);
        assert_eq!(fs::read(root.join("collection.good.json"))?, good);
        let kept = root.join("collection.damaged-1.json");
        assert_eq!(fs::read(&kept).ok(), damage);
        assert_eq!(
            warning.contains("collection.damaged-1.json"),
            damage.is_some()
        );
        drop(desk);
        // The repaired profile opens normally. A second accident keeps both files.
        assert_eq!(reopen(&dir)?.take_warning(), "");
        fs::write(&main, b"again")?;
        reopen(&dir)?;
        assert_eq!(fs::read(&kept).ok(), damage.or(Some(b"again".into())));
    }
    Ok(())
}

#[test]
fn an_unusable_library_is_refused_without_changing_any_file() -> Result<()> {
    let newer = br#"{"entries":{"format":2},"links":[],"favorites":{}}"#.as_slice();
    // (current file, good copy, expected words). None leaves the good copy alone.
    for (main, copy, words) in [
        (b"{".as_slice(), Some(b"".as_slice()), "damaged"),
        (newer, None, "newer version"),
        (b"{", Some(newer), "newer version"),
    ] {
        let (dir, root) = twice_saved()?;
        fs::write(root.join("collection.json"), main)?;
        if let Some(copy) = copy {
            fs::write(root.join("collection.good.json"), copy)?;
        }
        let good = fs::read(root.join("collection.good.json"))?;
        let error = format!("{:#}", reopen(&dir).err().context("Opened")?);
        assert!(error.contains(words), "{error}");
        assert_eq!(files(&root)?, ["collection.good.json", "collection.json"]);
        assert_eq!(fs::read(root.join("collection.json"))?, main);
        assert_eq!(fs::read(root.join("collection.good.json"))?, good);
    }
    // Damaged with no copy at all, and only a damaged copy left.
    for name in ["collection.json", "collection.good.json"] {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("Data");
        fs::create_dir(&root)?;
        fs::write(root.join(name), b"{")?;
        assert!(reopen(&dir).is_err());
        assert_eq!(files(&root)?, [name]);
        assert_eq!(fs::read(root.join(name))?, b"{");
    }
    Ok(())
}

/// Run `work` elsewhere, so a blocked controller fails the test and not the run.
fn promptly(desk: &Arc<Desk>, what: &str, work: impl FnOnce(&Desk) -> Result<()> + Send + 'static) {
    let (tx, rx) = crossbeam_channel::bounded(1);
    let desk = desk.clone();
    thread::spawn(move || tx.send(work(&desk)));
    rx.recv_timeout(std::time::Duration::from_secs(30))
        .unwrap_or_else(|_| panic!("{what} waited for the disk"))
        .unwrap();
}

#[test]
fn controller_input_never_waits_for_a_library_save() -> Result<()> {
    let desk = flx_decks(480_000)?;
    let live = desk.mode.lock().session()?.live.clone();
    let clip = live.lock().mix.clips[0].clone().unwrap();
    let id = clip.id;
    desk.lib.remember(clip);
    desk.lib.entries.write().insert(
        id,
        Entry {
            id,
            path: "Generated/slow.wav".into(),
            title: "Slow disk".into(),
            artist: String::new(),
            key: String::new(),
            marks: live.lock().mix.board.decks[0].marks,
            tagged: true,
            has_grid: true,
            meta: Default::default(),
        },
    );
    let marks = |cue: f64| {
        let mut marks = live.lock().mix.board.decks[0].marks;
        marks.cue = cue;
        json!({"side":0,"id":id,"rev":1,"marks":marks})
    };
    type Save = (&'static str, Value, fn(&Desk, &Value) -> Result<()>);
    let saves: [Save; 3] = [
        ("a grid edit", marks(4_800.), |d, v| d.edit(v)),
        (
            "a sampler pad",
            json!({"index":2,"name":"Horn","cut":{"source":id,"start":0,"end":4800}}),
            |d, v| d.sample_command("sample_edit", v).map(drop),
        ),
        (
            "a new playlist",
            json!({"action":"create","name":"Slow"}),
            |d, v| d.library_request("playlist", v).map(drop),
        ),
    ];
    for (n, (what, request, save)) in saves.into_iter().enumerate() {
        desk.flush_library()?;
        let disk = desk.disk.lock();
        let worker = desk.clone();
        let saving = thread::spawn(move || save(&worker, &request));
        // The edit shows only once its save has let go of the library.
        promptly(&desk, what, move |d| {
            loop {
                let done = match n {
                    0 => d.lib.lookup(id)?.marks.cue == 4_800. && d.data.try_lock().is_some(),
                    1 => d.data.lock().samples[2].is_some(),
                    _ => !d.data.lock().catalog.playlists.is_empty(),
                };
                if done {
                    return Ok(());
                }
                thread::sleep(std::time::Duration::from_millis(1));
            }
        });
        assert!(!saving.is_finished());
        // Hot cue pad, mark cue and memory cue, as the MIDI thread runs them.
        promptly(&desk, what, move |d| {
            let note = n as u8;
            d.midi
                .test_message(d, "lab-flx", vec![[0x97, note, 127], [0x97, note, 0]])?;
            d.midi
                .test_message(d, "lab-flx", vec![[0x90, 73, 127], [0x90, 73, 0]])?;
            d.remember_beat(0, id, 1)
        });
        drop(disk);
        saving.join().unwrap()?;
    }
    desk.flush_library()?;
    let saved: Data = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
    let mut slots: Vec<_> = saved.catalog.local[&id]
        .cues
        .iter()
        .map(|c| c.slot)
        .collect();
    slots.sort();
    assert_eq!(slots, [None, Some(0), Some(1), Some(2)]);
    assert_eq!(saved.entries[0].marks.cue, 240_000.);
    assert!(saved.samples[2].is_some());
    assert_eq!(saved.catalog.playlists[0].name, "Slow");
    Ok(())
}

#[test]
fn a_failed_controller_save_warns_and_is_tried_again() -> Result<()> {
    let desk = flx_decks(480_000)?;
    let id = Id([42; 32]);
    let blocker = desk.root.join("collection.tmp");
    fs::create_dir(&blocker)?;
    desk.take_warning();
    desk.remember_beat(0, id, 1)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
        let warning = desk.take_warning();
        if warning.as_str().unwrap().contains("save your library") {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "No warning");
        thread::sleep(std::time::Duration::from_millis(1));
    }
    assert!(!desk.root.join("collection.json").exists());
    fs::remove_dir(blocker)?;
    // Closing the app takes this path.
    desk.flush_library()?;
    let saved: Data = serde_json::from_slice(&fs::read(desk.root.join("collection.json"))?)?;
    assert_eq!(saved.catalog.local[&id].cues.len(), 1);
    Ok(())
}

#[test]
fn a_failed_restore_leaves_the_damaged_file_and_says_the_copy_is_safe() -> Result<()> {
    let (dir, root) = twice_saved()?;
    fs::write(root.join("collection.json"), b"{")?;
    let good = fs::read(root.join("collection.good.json"))?;
    // Stands in for a full disk.
    fs::create_dir(root.join("collection.tmp"))?;
    let error = format!("{:#}", reopen(&dir).err().context("Opened")?);
    assert!(error.contains("last good copy is safe"), "{error}");
    assert_eq!(fs::read(root.join("collection.json"))?, b"{");
    assert_eq!(fs::read(root.join("collection.good.json"))?, good);
    fs::remove_dir(root.join("collection.tmp"))?;
    let warning = reopen(&dir)?.take_warning();
    assert!(
        warning
            .as_str()
            .unwrap()
            .contains("collection.damaged-1.json")
    );
    Ok(())
}

#[cfg(windows)]
#[test]
fn a_blocked_save_keeps_the_older_good_copy() -> Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    let (dir, root) = twice_saved()?;
    let desk = reopen(&dir)?;
    let before =
        ["collection.good.json", "collection.json"].map(|n| fs::read(root.join(n)).unwrap());
    assert_ne!(before[0], before[1]);
    // Read and write sharing without delete, as a backup tool may hold it.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(3)
        .open(root.join("collection.json"))?;
    let edit = json!({"action":"create","name":"Blocked"});
    assert!(desk.library_request("playlist", &edit).is_err());
    drop(held);
    assert_eq!(files(&root)?, ["collection.good.json", "collection.json"]);
    let after =
        ["collection.good.json", "collection.json"].map(|n| fs::read(root.join(n)).unwrap());
    assert_eq!(before, after);
    Ok(())
}

#[test]
fn a_saved_xml_collection_loses_a_macs_leftover_files() {
    let item = |file: &str| json!({"fields":{"Location":format!("file://localhost/C:/None/{file}")},"issue":"File not found"});
    let mut c: Catalog = serde_json::from_value(json!({
        "linked":{"file":"x.xml","stamp":"1","missing":2,"skipped_refs":0,
            "items":{"unavailable-0-1":item("._a.mp3"),"unavailable-1-2":item("a.mp3")},
            "lists":[{"key":"xml:1","name":"One","folder":[],"ids":["unavailable-0-1","unavailable-1-2"]}]},
        "additions":[{"key":"xml:1","source":"x.xml","revision":"1","rows":[
            {"id":Id::default(),"near":{"row":"unavailable-0-1","nth":0,"after":true}}]}]
    }))
    .unwrap();
    c.drop_leftovers();
    let link = c.linked.as_ref().unwrap();
    assert_eq!((link.missing, link.items.len()), (1, 1));
    assert_eq!(link.lists[0].ids, ["unavailable-1-2"]);
    assert_eq!(
        serde_json::to_value(&c.additions).unwrap()[0]["rows"][0]["near"],
        json!({"row":"unavailable-1-2","nth":0,"after":false})
    );
}
