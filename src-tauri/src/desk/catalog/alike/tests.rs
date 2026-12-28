use super::*;
use sounds::tests::{Lab, wav};

#[path = "../../../../../engine/src/same/tests/music.rs"]
mod music;

const SECOND: usize = RATE as usize;

/// Drums and changing chords, never twice the same.
fn song(seconds: usize, seed: u32) -> Vec<f32> {
    music::samples(seconds, SECOND, seed, false)
        .map(|[mono, _]| mono)
        .collect()
}
/// The file's name is its title.
fn add(lab: &Lab, name: &str, sound: &[f32]) -> Result<Id> {
    let pcm: Vec<i16> = sound.iter().map(|v| (v * 32767.) as i16).collect();
    lab.add(&format!("{name}.wav"), &wav(&pcm, RATE, name))
}
/// Reads and compares until there is nothing left. The steps it took.
fn work(lab: &mut Lab) -> usize {
    lab.listen();
    let mut comparer = Comparer::default();
    std::iter::from_fn(|| comparer.turn(&lab.desk).then_some(())).count()
}
fn alike(lab: &Lab, id: Id) -> Vec<(Id, Level, Option<f64>)> {
    let found = lab.desk.alike(id).expect("not compared yet");
    let place = |m: Match| (m.id, m.verdict.level, m.verdict.carry(20.));
    found.into_iter().map(place).collect()
}
#[track_caller]
fn near(place: Option<f64>, at: f64) {
    assert!(place.is_some_and(|p| (p - at).abs() < 1e-4), "{place:?}");
}

#[test]
fn a_copy_is_found_whatever_its_name() -> Result<()> {
    let mut lab = Lab::new()?;
    let rain = song(40, 7);
    let first = add(&lab, "Rain", &rain)?;
    add(&lab, "Snow", &song(40, 8))?;
    assert!(lab.desk.alike(first).is_none());
    // Nothing is read while something else goes on.
    lab.desk.importing.lock().active = true;
    assert_eq!(work(&mut lab), 0);
    lab.desk.importing.lock().active = false;
    assert!(work(&mut lab) > 0);
    assert_eq!(alike(&lab, first), []);

    // Half as loud and one second late, and one that goes on for longer.
    let mut late = vec![0.; SECOND];
    late.extend(rain.iter().map(|v| v * 0.5));
    let copy = add(&lab, "Track 01", &late)?;
    let long = add(&lab, "Track 02", &[rain.clone(), song(20, 9)].concat())?;
    work(&mut lab);
    let found = alike(&lab, first);
    let level: Vec<_> = found.iter().map(|f| (f.0, f.1)).collect();
    assert_eq!(level, [(copy, Level::B), (long, Level::C)]);
    let links: Vec<[Id; 2]> =
        serde_json::from_value(lab.desk.collection()["recording_matches"].clone())?;
    assert!(
        links
            .iter()
            .any(|pair| pair.contains(&first) && pair.contains(&copy))
    );
    assert!(links.iter().all(|pair| !pair.contains(&long)));
    near(found[0].2, 21.);
    near(found[1].2, 20.);
    // The same from the other side.
    let back = alike(&lab, copy);
    assert_eq!((back[0].0, back[0].1), (first, Level::B));
    near(back[0].2, 19.);

    // The answers are still there after a restart, with nothing left to do.
    let mut lab = lab.reopen()?;
    assert_eq!(alike(&lab, first), found);
    assert_eq!(work(&mut lab), 0);
    let asked = lab.desk.library_request("alike", &json!({"id":first}))?;
    assert_eq!(asked["tracks"][0]["level"], "B");

    // A lost fingerprint is made again, and so is a line cut short.
    let prints = lab.desk.root.join(PRINTS);
    let size = prints.metadata()?.len();
    fs::OpenOptions::new()
        .write(true)
        .open(&prints)?
        .set_len(size - 5)?;
    add(&lab, "Hail", &song(40, 10))?;
    work(&mut lab);
    assert!(prints.metadata()?.len() > size);
    assert_eq!(alike(&lab.reopen()?, first), found);
    Ok(())
}

#[test]
fn names_turn_a_copy_into_a_suggestion() -> Result<()> {
    let mut lab = Lab::new()?;
    let rain = song(40, 7);
    let first = add(&lab, "Rain", &rain)?;
    let quiet: Vec<f32> = rain.iter().map(|v| v * 0.7).collect();
    let other = add(&lab, "Rain (2020 Remaster)", &quiet)?;
    work(&mut lab);
    let found = alike(&lab, first);
    assert_eq!((found[0].0, found[0].1), (other, Level::C));
    assert!(lab.desk.collection()["recording_matches"].is_null());
    near(found[0].2, 20.);
    Ok(())
}

#[test]
fn a_missing_file_is_compared_when_it_is_back() -> Result<()> {
    let mut lab = Lab::new()?;
    let rain = song(40, 7);
    let first = add(&lab, "Rain", &rain)?;
    work(&mut lab);
    let (path, away) = (lab.path("Rain.wav"), lab.dir.path().join("away"));
    fs::rename(&path, &away)?;
    let quiet: Vec<f32> = rain.iter().map(|v| v * 0.5).collect();
    let copy = add(&lab, "Track 01", &quiet)?;
    work(&mut lab);
    assert_eq!(alike(&lab, copy), []);
    fs::rename(&away, &path)?;
    let mut lab = lab.reopen()?;
    work(&mut lab);
    assert_eq!(alike(&lab, copy)[0].0, first);
    Ok(())
}

#[test]
fn the_grid_worker_shares_only_finished_prints_and_never_holds_a_lock_to_make_them() -> Result<()> {
    let lab = Lab::new()?;
    let id = add(&lab, "Tone", &song(6, 10))?;
    let clip = lab.desk.hear(id, &|| true)?;
    let alike = &lab.desk.alike;
    let once = std::cell::Cell::new(false);
    let duplicate = || panic!("printed the same item twice");
    alike.offer(id, &clip, &|| {
        assert!(alike.heard.try_lock().is_some());
        assert!(!alike.ready.try_lock().unwrap().begin(id));
        if !once.replace(true) {
            alike.offer(id, &clip, &duplicate);
        }
        true
    });
    assert!(once.get());
    alike.offer(id, &clip, &duplicate);
    let expected = selecta_engine::same::print(&clip.data);
    assert!(!expected.is_empty());
    assert_eq!(alike.ready.lock().offered[&id], Some(expected));
    assert!(alike.ready.lock().begin(id));
    alike.offer(id, &clip, &duplicate);
    alike.ready.lock().finish();
    assert!(alike.ready.lock().offered.is_empty());
    Ok(())
}

#[test]
fn a_large_import_limits_work_ahead_of_the_comparer() -> Result<()> {
    let lab = Lab::new()?;
    let id = add(&lab, "Tone", &song(1, 10))?;
    let clip = lab.desk.hear(id, &|| true)?;
    let alike = &lab.desk.alike;
    let mut ready = alike.ready.lock();
    for i in 0u32..18_000 {
        let mut key = Id::default();
        key.0[..4].copy_from_slice(&i.to_le_bytes());
        assert_eq!(ready.reserve(key), (i as usize) < AHEAD);
    }
    assert_eq!(ready.offered.len(), AHEAD);
    drop(ready);
    alike.offer(id, &clip, &|| panic!("full queue still did work"));
    // A cache miss still goes through the ordinary comparison path.
    let mut comparer = Comparer::default();
    while comparer.turn(&lab.desk) {}
    assert!(lab.desk.alike(id).unwrap().is_empty());
    Ok(())
}

/// The test controls transport. A ticking empty deck would stop at its end
/// during analysis, before the fingerprint worker has a chance to check it.
fn loaded_deck(desk: &Desk, clip: Arc<Clip>) -> Arc<LiveMutex> {
    let mut live = Live::default();
    live.mix.board.decks[0].id = clip.id;
    live.mix.board.decks[0].length = clip.frames();
    live.mix.clips[0] = Some(clip);
    let session = Session::polled(desk.lib.clone(), live, Faults::default());
    let live = session.live.clone();
    *desk.mode.lock() = Mode::Active(session);
    live
}

#[test]
fn playback_interrupts_an_offer_and_a_comparison_then_the_cue_is_found() -> Result<()> {
    let mut lab = Lab::new()?;
    let a = song(40, 7);
    let first = add(&lab, "First", &a)?;
    work(&mut lab);
    let mut b = vec![0.; SECOND];
    b.extend(a.iter().map(|v| v * 0.5));
    let copy = add(&lab, "Late", &b)?;
    lab.listen();
    let desk = &lab.desk;
    let clip = desk.hear(copy, &|| true)?;
    let live = loaded_deck(desk, clip.clone());
    let playing = |yes| live.lock().mix.board.decks[0].playing = yes;
    let checks = std::cell::Cell::new(0);
    desk.alike.offer(copy, &clip, &|| {
        checks.set(checks.get() + 1);
        if checks.get() == 8 {
            playing(true);
        }
        desk.music_idle()
    });
    assert_eq!(checks.get(), 8);
    assert!(desk.alike.ready.lock().offered.is_empty());
    let mut comparer = Comparer::default();
    assert!(!comparer.turn(desk));
    playing(false);
    desk.alike.offer(copy, &clip, &|| desk.music_idle());
    assert!(comparer.turn(desk));
    assert_eq!(comparer.work.as_ref().unwrap().left, [first]);
    playing(true);
    assert!(!comparer.turn(desk));
    assert!(comparer.work.is_none() && comparer.prints.is_none());
    assert_eq!(comparer.queue.front(), Some(&copy));
    assert!(desk.alike(copy).is_none());
    playing(false);
    while comparer.turn(desk) {}
    assert!(desk.alike.ready.lock().offered.is_empty());
    let found = alike(&lab, first);
    assert_eq!((found[0].0, found[0].1), (copy, Level::B));
    near(found[0].2, 21.);
    Ok(())
}

#[test]
fn interrupting_index_reads_and_candidate_searches_never_truncates_the_index() -> Result<()> {
    let lab = Lab::new()?;
    let desk = &lab.desk;
    for i in 0..32 {
        desk.alike.add(
            &desk.root,
            Heard {
                id: Id([i; 32]),
                others: vec![],
            },
            Some(&[i.into(), 1]),
        )?;
    }
    let path = desk.root.join(PRINTS);
    let bytes = fs::read(&path)?;
    let checks = std::cell::Cell::new(0);
    let pause = || {
        checks.set(checks.get() + 1);
        checks.get() < 5
    };
    assert!(prints(&path, &pause).is_err());
    assert_eq!(fs::read(&path)?, bytes);
    let known = prints(&path, &|| true)?;
    assert_eq!(known.len(), 32);
    assert_eq!(checks.replace(0), 5);
    assert!(Comparer::candidates(desk, Id::default(), &[9, 1], &known, &pause).is_err());
    assert_eq!(checks.get(), 5);
    Ok(())
}

#[test]
fn playback_defers_the_fingerprint_and_preserves_grid_and_key() -> Result<()> {
    let sound = song(40, 7);
    let analyzed = |playing: bool| -> Result<Entry> {
        let lab = Lab::new()?;
        let id = add(&lab, "Analysis", &sound)?;
        let desk = &lab.desk;
        let live = loaded_deck(desk, desk.hear(id, &|| true)?);
        live.lock().mix.board.decks[0].playing = playing;
        assert_eq!(desk.music_idle(), !playing);
        desk.grid_jobs.lock().add(vec![id]);
        assert_eq!(desk.grid_jobs.lock().up_next(), Some(id));
        assert_eq!(desk.analyze(id, |_| true), Some(true));
        assert_eq!(desk.music_idle(), !playing);
        assert_eq!(desk.alike.ready.lock().offered.contains_key(&id), !playing);
        let row = desk.lib.lookup(id)?;
        assert!(!row.wants_grid() && !row.wants_key());
        Ok(row)
    };
    let idle = analyzed(false)?;
    let busy = analyzed(true)?;
    assert_eq!(
        (idle.marks, idle.key, idle.has_grid),
        (busy.marks, busy.key, busy.has_grid)
    );
    Ok(())
}
