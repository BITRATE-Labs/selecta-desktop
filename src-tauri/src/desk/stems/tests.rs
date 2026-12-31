use super::*;
use selecta_engine::detail::{CHUNK, SAMPLES};
fn job() -> Arc<Clip> {
    Arc::new(Clip::new(Id([123; 32]), vec![[0.25; 2]; CHUNK * 6]))
}

// A desk with the queue stepped by the test. No model or audio device opens.
fn paused_fixture() -> Result<(tempfile::TempDir, Arc<Desk>, Arc<Clip>, Deck)> {
    let dir = tempfile::tempdir()?;
    let app = dir.path().join("App");
    let engine = app.join("StemEngine");
    fs::create_dir_all(&engine)?;
    for name in ["SelectaParts.exe", "htdemucs_fixed.onnx", "onnxruntime.dll"] {
        fs::write(engine.join(name), [])?;
    }
    let desk = Desk::open(dir.path().join("Data"), app, "stem-work".into(), true)?;
    let clip = job();
    let deck = Deck {
        id: clip.id,
        length: clip.frames(),
        playing: true,
        fader: 1.,
        ..Default::default()
    };
    {
        let mode = desk.mode.lock();
        let mut live = mode.session()?.live.lock();
        live.mix.clips[0] = Some(clip.clone());
        live.mix.board.decks[0] = deck;
    }
    Ok((dir, desk, clip, deck))
}

fn pause_work(desk: &Arc<Desk>, paused: bool) -> Result<()> {
    desk.dispatch(json!({"cmd":"stems","action":"pause_work","paused":paused}))?;
    Ok(())
}

// Plan as the queue thread does, but with a fixed number of helpers.
fn plan(desk: &Desk, helpers: usize) {
    desk.stem_scan();
    desk.stems.state.lock().limit = helpers;
}
fn claim(desk: &Desk, n: usize) -> Option<Task> {
    desk.stems.state.lock().claim(n)
}
fn save(desk: &Desk, n: usize, task: &Task) -> Result<()> {
    persist(&desk.root, &task.clip, task.page, &vec![0; BYTES])?;
    desk.stems.state.lock().finish(n, Ok(1.));
    Ok(())
}
fn board(desk: &Desk) -> Result<Board> {
    Ok(desk.mode.lock().session()?.live.lock().mix.board)
}
fn load(desk: &Desk, side: usize, clip: &Arc<Clip>, playing: bool) -> Result<()> {
    let mode = desk.mode.lock();
    let mut live = mode.session()?.live.lock();
    live.mix.clips[side] = Some(clip.clone());
    live.mix.board.decks[side] = Deck {
        id: clip.id,
        rev: live.mix.board.decks[side].rev + 1,
        length: clip.frames(),
        playing,
        fader: 1.,
        ..Default::default()
    };
    Ok(())
}
fn track(n: u8, sections: usize) -> Arc<Clip> {
    Arc::new(Clip::new(Id([n; 32]), vec![[0.25; 2]; CHUNK * sections]))
}

#[test]
fn a_session_pause_keeps_deck_choices_and_starts_nothing_from_the_queue() -> Result<()> {
    let (_dir, desk, _clip, d) = paused_fixture()?;
    let settings = desk.preferences.request(&json!({}))?;
    let toggle = |action| {
        desk.dispatch(json!({"cmd":"stems","action":action,"side":0,"id":d.id,"rev":d.rev}))
    };
    let board = board(&desk)?;
    assert!(
        desk.dispatch(json!({"cmd":"stems","action":"pause_work","paused":1}))
            .is_err()
    );
    assert_eq!(desk.stems.view(&board)["paused"], false);
    // Paused after the plan was made.
    plan(&desk, 4);
    pause_work(&desk, true)?;
    assert!(claim(&desk, 0).is_none());
    let status = desk.stems.view(&board);
    assert_eq!(status["paused"], true);
    assert_eq!(status["decks"][0]["preparing"], true);
    assert_eq!(status["decks"][0]["active"], json!([]));
    assert_eq!(Jobs::new(&desk.app_dir).view(&board)["paused"], false);
    toggle("pause")?;
    pause_work(&desk, false)?;
    plan(&desk, 4);
    assert!(claim(&desk, 0).is_none(), "preserve a per-deck pause");
    toggle("prepare")?;
    plan(&desk, 4);
    assert_eq!(claim(&desk, 0).context("missing manual section")?.page, 0);
    assert_eq!(desk.preferences.request(&json!({}))?, settings);
    Ok(())
}

#[test]
fn pausing_allows_the_current_section_to_finish_and_keeps_cached_audio_playing() -> Result<()> {
    let (_dir, desk, clip, _) = paused_fixture()?;
    persist(&desk.root, &job(), 1, &vec![0; BYTES])?;
    plan(&desk, 1);
    let task = claim(&desk, 0).context("missing first estimate")?;
    assert_eq!(task.page, 0);
    let live = desk.mode.lock().session()?.live.clone();
    let board = live.lock().mix.board;
    pause_work(&desk, true)?;
    desk.check_workers();
    assert_eq!(desk.stems.view(&board)["activity"]["workers"], 1);
    desk.stem_scan();
    assert!(
        clip.detail_ready(1),
        "cached audio was restored during pause"
    );
    save(&desk, 0, &task)?;
    let status = desk.stems.view(&board);
    assert!(status["activity"].is_null());
    assert_eq!(status["decks"][0]["ready"], json!([{"from":0,"until":2}]));
    let mut out = [Output::default(); BLOCK];
    live.lock().render(&mut out);
    assert!(out.iter().any(|f| f.master != [0.; 2]));
    assert!(live.lock().mix.board.decks[0].playing);
    plan(&desk, 1);
    assert!(claim(&desk, 0).is_none());
    pause_work(&desk, false)?;
    plan(&desk, 1);
    let resumed = claim(&desk, 0).context("missing automatic estimate")?;
    assert_eq!(resumed.page, 2);
    restore(&desk.root, &job(), 0)?;
    Ok(())
}

#[test]
fn one_queue_serves_the_playhead_first_and_never_a_section_twice() -> Result<()> {
    let (_dir, desk, playing, _) = paused_fixture()?;
    // The same recording on a second deck, with its own copy, and another.
    let twin = job();
    load(&desk, 1, &twin, false)?;
    let other = track(5, 6);
    load(&desk, 2, &other, false)?;
    plan(&desk, 4);
    let tasks: Vec<_> = (0..4).filter_map(|n| claim(&desk, n)).collect();
    assert_eq!(tasks.len(), 4);
    // The playing deck, then what it plays next, before a parked deck's rest.
    assert_eq!((tasks[0].clip.id, tasks[0].page), (playing.id, 0));
    let head = tasks.iter().position(|t| t.clip.id == other.id);
    assert_eq!(tasks[head.context("the parked deck got nothing")?].page, 0);
    for (n, a) in tasks.iter().enumerate() {
        assert!(tasks[..n].iter().all(|b| !a.same(b)), "section taken twice");
    }
    // One result serves both decks.
    let done = tasks[0].clone();
    save(&desk, 0, &done)?;
    for _ in 0..3 {
        plan(&desk, 4);
    }
    assert!(playing.detail_ready(0) && twin.detail_ready(0));
    Ok(())
}

#[test]
fn a_jump_puts_the_new_place_first_and_leaves_running_sections_alone() -> Result<()> {
    let (_dir, desk, _, _) = paused_fixture()?;
    let long = track(7, 30);
    load(&desk, 0, &long, true)?;
    plan(&desk, 2);
    assert_eq!(claim(&desk, 0).context("no first section")?.page, 0);
    desk.mode.lock().session()?.live.lock().mix.board.decks[0].pos = 20.5 * CHUNK as f64;
    desk.check_workers();
    plan(&desk, 2);
    assert_eq!(
        claim(&desk, 1).context("no section after the jump")?.page,
        20
    );
    let state = desk.stems.state.lock();
    assert!(state.running.iter().flatten().all(|r| !r.cancelled));
    Ok(())
}

#[test]
fn a_new_track_cancels_only_what_no_deck_needs() -> Result<()> {
    let (_dir, desk, _, _) = paused_fixture()?;
    let (gone, shared) = (track(8, 6), track(9, 6));
    load(&desk, 0, &gone, true)?;
    load(&desk, 1, &shared, false)?;
    load(&desk, 2, &shared, false)?;
    plan(&desk, 4);
    let tasks: Vec<_> = (0..4).filter_map(|n| claim(&desk, n)).collect();
    assert!(tasks.iter().any(|t| t.clip.id == gone.id));
    assert!(tasks.iter().any(|t| t.clip.id == shared.id));
    // The deck with the first track and one of the two others change.
    load(&desk, 0, &track(10, 6), true)?;
    load(&desk, 1, &track(11, 6), false)?;
    plan(&desk, 4);
    desk.check_workers();
    let state = desk.stems.state.lock();
    for run in state.running.iter().flatten() {
        assert_eq!(run.cancelled, run.task.clip.id == gone.id);
    }
    Ok(())
}

#[test]
fn a_helper_that_dies_is_replaced_and_only_a_row_of_failures_stops_the_deck() -> Result<()> {
    let (_dir, desk, _, _) = paused_fixture()?;
    let fail = |n: usize| -> Result<usize> {
        plan(&desk, 4);
        let page = claim(&desk, n).context("nothing to retry")?.page;
        let died = Err(anyhow::anyhow!("failed to fill whole buffer"));
        desk.stems.state.lock().finish(n, died);
        Ok(page)
    };
    let deck = || Ok::<_, anyhow::Error>(desk.stems.view(&board(&desk)?)["decks"][0].clone());
    // The same section again, and the DJ sees nothing of it.
    assert_eq!((fail(0)?, fail(1)?), (0, 0));
    assert_eq!(deck()?["preparing"], true);
    assert!(deck()?["error"].is_null());
    plan(&desk, 4);
    let task = claim(&desk, 0).context("no retry")?;
    save(&desk, 0, &task)?;
    for _ in 0..pool::POOL {
        fail(0)?;
        assert!(deck()?["error"].is_null());
    }
    fail(0)?;
    assert_eq!(deck()?["preparing"], false);
    assert!(deck()?["error"].as_str().unwrap().contains("stopped"));
    Ok(())
}

#[test]
fn nothing_flips_back_during_a_whole_preparation() -> Result<()> {
    for helpers in [1, 2, 4] {
        let (_dir, desk, _, _) = paused_fixture()?;
        let clip = track(20 + helpers as u8, 11);
        load(&desk, 0, &clip, true)?;
        let board = board(&desk)?;
        plan(&desk, helpers);
        let mut tasks: Vec<_> = (0..helpers).map(|n| claim(&desk, n)).collect();
        let mut seen = std::collections::HashSet::new();
        let mut finished = false;
        let mut look = || {
            let v = desk.stems.view(&board);
            let deck = &v["decks"][0];
            for flag in ["waiting", "paused", "waiting_audio"] {
                assert_eq!(deck[flag], false, "{flag} with {helpers}");
            }
            assert!(deck["error"].is_null());
            let ready: Vec<Span> = serde_json::from_value(deck["ready"].clone()).unwrap();
            let active: Vec<usize> = serde_json::from_value(deck["active"].clone()).unwrap();
            // A section that was in the works stays there or is ready.
            seen.extend(active.iter().copied());
            for page in &seen {
                assert!(active.contains(page) || ready.iter().any(|s| s.has(*page)));
            }
            // Work shows until the track is done, and never again after.
            let preparing = deck["preparing"] == true;
            assert!(!(finished && preparing));
            assert_eq!(preparing, !active.is_empty());
            assert_eq!(preparing, v["activity"].is_object());
            finished = !preparing;
        };
        look();
        while tasks.iter().any(Option::is_some) {
            for (n, slot) in tasks.iter_mut().enumerate() {
                let Some(t) = slot.take() else { continue };
                persist(&desk.root, &t.clip, t.page, &vec![0; BYTES])?;
                look();
                *slot = {
                    let mut state = desk.stems.state.lock();
                    state.finish(n, Ok(1.));
                    state.claim(n)
                };
                look();
                plan(&desk, helpers);
                look();
            }
        }
        assert_eq!(seen.len(), 11);
        assert!(finished);
    }
    Ok(())
}

#[test]
fn the_pool_fits_the_processor_the_moment_and_the_memory() {
    use pool::{fits, share};
    // Logical processors, sound load, and whether anything plays or streams.
    for (logical, load, live, helpers) in [
        (4, 10, false, 1),
        (8, 10, false, 1),
        (16, 10, false, 2),
        (32, 10, false, 4),
        (64, 10, false, 4),
        (16, 10, true, 2),
        (32, 10, true, 2),
        (32, 60, true, 1),
    ] {
        assert_eq!(share(logical, load, live), helpers);
    }
    let mib = |n: u64| Some(n << 20);
    assert_eq!(fits(mib(PREPARE_MIB - 1), 0), 0);
    assert_eq!(fits(mib(PREPARE_MIB), 0), 1);
    assert_eq!(fits(mib(PREPARE_MIB + 1536), 0), 2);
    // An open helper already has its memory, so opening one changes nothing.
    assert_eq!(fits(mib(PREPARE_MIB + 1536 - 1024), 1), 2);
    assert_eq!(fits(mib(PREPARE_MIB - 1024), 1), 1);
    assert_eq!(fits(None, 0), pool::POOL);
}

#[test]
#[ignore = "requires SELECTA_STEM_WORKER pointing at a packaged SelectaParts.exe"]
fn packaged_stems_match_across_independent_local_and_paged_workers() -> Result<()> {
    let exe = PathBuf::from(std::env::var_os("SELECTA_STEM_WORKER").context("Missing worker")?);
    ensure!(preload::headroom(PREPARE_MIB), "Insufficient free memory");
    let audio = (0..CHUNK + PAGE + 23)
        .map(|i| {
            let t = i as f32 * std::f32::consts::TAU / RATE as f32;
            let kick = if i % 24000 < 3600 {
                (80. * t).sin() * 0.5
            } else {
                0.
            };
            [kick + 0.2 * (440. * t).sin(), kick + 0.2 * (660. * t).sin()]
        })
        .collect();
    let local = Clip::new(Id([13; 32]), audio);
    let remote = Clip::paged(local.id, local.frames(), vec![])?;
    for i in (0..local.frames().div_ceil(PAGE)).rev() {
        remote.publish(i, local.page(i).unwrap().into())?;
    }
    let a = pool::Worker::open(&exe)?.run(&local, 0)?;
    let b = pool::Worker::open(&exe)?.run(&remote, 0)?;
    assert!(a.iter().any(|&v| v != 0));
    assert!(a == b, "Workers produced different estimates");
    local.detail_publish(0, &a)?;
    remote.detail_publish(0, &b)?;
    assert_eq!(local.detail_fingerprint(0), remote.detail_fingerprint(0));
    eprintln!(
        "Matched {} bytes, SHA256 {}",
        a.len(),
        local.detail_fingerprint(0).unwrap()
    );
    Ok(())
}
#[test]
fn preparing_stops_while_the_sound_is_strained_and_goes_on_afterwards() -> Result<()> {
    let (_root, desk) = crate::desk::agent::tests::desk("stems-give-way");
    let until = |what: &str, ok: &dyn Fn(&mut State) -> bool| {
        let start = std::time::Instant::now();
        while !ok(&mut desk.stems.state.lock()) {
            assert!(start.elapsed().as_secs() < 20, "{what}");
            thread::sleep(Duration::from_millis(20));
        }
    };
    let c = job();
    let d = Deck {
        id: c.id,
        length: c.frames(),
        ..Default::default()
    };
    {
        let live = desk.mode.lock().session()?.live.clone();
        let mut live = live.lock();
        live.mix.clips[0] = Some(c.clone());
        live.mix.board.decks[0] = d;
    }
    until("track seen", &|s| s.tracks[0].matches(d, &c));
    desk.health.strain(true);
    // Stands in for a section on its way.
    let child = Command::new("ping")
        .args(["-n", "60", "127.0.0.1"])
        .stdout(Stdio::null())
        .spawn()?;
    let child = Arc::new(Mutex::new(child));
    {
        let mut state = desk.stems.state.lock();
        state.tracks[0].progress.preparing = true;
        state.running[3] = Some(Running {
            task: Task {
                side: 0,
                clip: c.clone(),
                page: 0,
                rev: d.rev,
            },
            child: Arc::downgrade(&child),
            cancelled: false,
        });
    }
    until("section stopped", &|s| {
        s.running[3].as_ref().is_some_and(|r| r.cancelled)
    });
    child.lock().wait()?;
    until("shown", &|s| s.tracks[0].progress.paused);
    thread::sleep(Duration::from_millis(400));
    {
        let state = desk.stems.state.lock();
        let p = &state.tracks[0].progress;
        assert!(p.preparing && p.active.is_empty() && p.error.is_none());
    }
    // There is no engine here, so the next attempt ends in an error.
    desk.health.strain(false);
    until("goes on", &|s| s.tracks[0].progress.error.is_some());
    assert!(!desk.stems.state.lock().tracks[0].progress.paused);
    Ok(())
}
#[test]
fn queued_unload_keeps_room_readiness_on_the_playing_clip() -> Result<()> {
    let mut mix = Mixer::default();
    let c = job();
    mix.board.decks[0].id = c.id;
    mix.board.decks[0].length = c.frames();
    mix.clips[0] = Some(c.clone());
    mix.queue(Prepared {
        event: Event {
            at: 1000,
            seq: 1,
            who: Actor::Solo,
            change: Change::new(0, Op::Unload, 0.),
            board: Board::default(),
        },
        clips: Default::default(),
    })?;
    let (board, clips) = deck_sources(&mix, false);
    assert_eq!(board.decks[0].id, c.id);
    assert!(Arc::ptr_eq(clips[0].as_ref().unwrap(), &c));
    assert!(deck_sources(&mix, true).1[0].is_none());
    Ok(())
}
#[test]
fn prediction_protects_live_stems_then_visits_requested_sections_before_filling() {
    let d = Deck {
        pos: 2. * CHUNK as f64,
        length: CHUNK * 12,
        playing: true,
        ..Deck::default()
    };
    let mut hints = [None; 8];
    hints[0] = Some(CHUNK * 9);
    let order = stem_order(d, hints);
    assert_eq!(&order[..3], &[2, 3, 9]);
    assert!(order.contains(&8) && order.contains(&10));
    assert!(!order.iter().any(|&p| p >= 12));
}
#[test]
fn room_preparation_waits_for_context_and_skips_gaps_without_playback_misses() -> Result<()> {
    let clip = Clip::paged(Id([8; 32]), CHUNK * 3, vec![])?;
    assert_eq!(next(&clip, 0, &[0, 1], &[]), None);
    let start = (CHUNK - detail::CONTEXT) / PAGE;
    let end = (2 * CHUNK + detail::CONTEXT).div_ceil(PAGE);
    for i in start..end - 1 {
        clip.publish(i, vec![[0.; 2]; PAGE].into())?;
    }
    assert_eq!(next(&clip, 0, &[0, 1], &[]), None);
    clip.publish(end - 1, vec![[0.; 2]; PAGE].into())?;
    assert_eq!(next(&clip, 0, &[0, 1], &[]), Some(1));
    assert_eq!(clip.misses(), 0);
    Ok(())
}
#[test]
fn peer_supplied_ids_neither_read_nor_replace_local_stems() -> Result<()> {
    let root = tempfile::tempdir()?;
    let local = job();
    let remote = Clip::paged(local.id, local.frames(), vec![])?;
    let original = vec![1; BYTES];
    persist(root.path(), &local, 0, &original)?;
    assert!(files(root.path(), &remote).is_empty());
    persist(root.path(), &remote, 0, &vec![2; BYTES])?;
    assert!(remote.detail_ready(0));
    assert_eq!(&fs::read(slot(root.path(), local.id, 0))?[32..], &original);
    Ok(())
}
#[test]
fn room_consent_survives_scans_but_resets_on_replacement() {
    let c = job();
    let mut d = Deck {
        id: c.id,
        rev: 1,
        ..Default::default()
    };
    let mut job = Track::default();
    job.update(d, &c, false, false);
    assert!(!job.progress.enabled);
    job.progress.enabled = true;
    job.update(d, &c, false, false);
    assert!(job.progress.enabled);
    d.rev += 1;
    job.update(d, &c, false, false);
    assert!(!job.progress.enabled);
}
#[test]
fn old_pages_are_replay_only_and_cannot_stand_in_for_bass() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let clip = job();
    let path = slot(dir.path(), clip.id, 0).with_extension("bin");
    fs::create_dir_all(path.parent().unwrap())?;
    let data = vec![0; detail::LEGACY_BYTES];
    let mut bytes = signature(clip.id, 0, &data).to_vec();
    bytes.extend_from_slice(&data);
    fs::write(path, bytes)?;
    assert!(files(dir.path(), &clip).is_empty());
    restore(dir.path(), &clip, 0)?;
    let span = Span { from: 0, until: 1 };
    assert!(span.available_for(&clip, 4, 7));
    assert!(!span.available_for(&clip, 8, 7));
    assert!(!span.available_for(&clip, 7, 16));
    Ok(())
}
#[test]
fn seek_changes_priority_and_corrupt_or_wrong_page_never_becomes_ready() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let c = job();
    let a = slot(dir.path(), c.id, 3);
    let b = slot(dir.path(), c.id, 2);
    assert_eq!(next(&c, 3, &[3, 4], &[]), Some(3));
    persist(
        dir.path(),
        &c,
        3,
        &[0, 2, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0].repeat(SAMPLES),
    )?;
    assert_eq!(next(&c, 3, &[3, 4], &[]), Some(4));
    assert_eq!(next(&c, 1, &[1, 2], &[]), Some(1));
    fs::copy(&a, &b)?;
    let second = job();
    assert!(restore(dir.path(), &second, 2).is_err());
    assert!(!second.detail_ready(2));
    restore(dir.path(), &second, 3)?;
    assert_eq!(second.detail_ranges(), vec![Span { from: 3, until: 4 }]);
    fs::write(&a, "truncated")?;
    assert!(restore(dir.path(), &job(), 3).is_err());
    Ok(())
}
#[test]
fn cache_removes_least_recently_used_sections_but_keeps_loaded_tracks() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let at = |s: u64| UNIX_EPOCH + Duration::from_secs(1_000_000 + s);
    // (track, page, last used). Track "a" is on a deck and is the oldest.
    for (track, page, used) in [("a", 0, 1), ("b", 0, 2), ("c", 0, 3), ("b", 1, 4)] {
        let file = dir.path().join(track).join(format!("{page:04}.bin"));
        fs::create_dir_all(file.parent().unwrap())?;
        fs::write(&file, [0; 100])?;
        fs::File::options()
            .write(true)
            .open(&file)?
            .set_modified(at(used))?;
    }
    let keep = ["a".to_string()].into();
    assert_eq!(trim(dir.path(), None, &keep), 400);
    assert_eq!(trim(dir.path(), Some(250), &keep), 200);
    assert!(dir.path().join("a/0000.bin").exists());
    assert!(!dir.path().join("b/0000.bin").exists());
    assert!(!dir.path().join("c").exists());
    assert!(dir.path().join("b/0001.bin").exists());
    assert_eq!(trim(dir.path(), Some(0), &keep), 100);
    assert!(dir.path().join("a/0000.bin").exists());
    Ok(())
}
#[test]
fn same_title_or_later_revision_does_not_inherit_a_queued_job() {
    let mut t = Track::default();
    let source = job();
    let mut d = Deck {
        id: source.id,
        rev: 1,
        ..Default::default()
    };
    t.update(d, &source, false, true);
    t.progress.preparing = true;
    d.rev += 1;
    assert!(!t.matches(d, &source));
    t.update(d, &source, false, true);
    assert!(!t.progress.preparing);
    // Studio is the default: a new track starts preparing by itself.
    d.rev += 1;
    t.update(d, &source, true, true);
    assert!(t.progress.preparing && t.progress.enabled);
    assert!(!t.matches(d, &job()));
}

/// Run with SELECTA_STEM_WORKER, and as SELECTA_STEM_RUN the number of helpers,
/// tracks and sections: 2,4,8. The first helper dies once in the middle.
#[test]
#[ignore = "times the packaged helper through the whole queue"]
fn real_helpers_prepare_loaded_tracks_and_survive_a_crash() -> Result<()> {
    let exe = PathBuf::from(std::env::var_os("SELECTA_STEM_WORKER").context("Missing worker")?);
    let run = std::env::var("SELECTA_STEM_RUN")?;
    let run: Vec<usize> = run.split(',').map(str::parse).collect::<Result<_, _>>()?;
    let [helpers, tracks, sections] = run[..] else {
        bail!("helpers,tracks,sections")
    };
    let crash = std::env::var_os("SELECTA_STEM_CRASH").is_some();
    let (_dir, desk, _, _) = paused_fixture()?;
    let mut desk = Arc::into_inner(desk).context("The desk is in use")?;
    desk.stems.exe = exe;
    let desk = Arc::new(desk);
    let clips: Vec<_> = (0..tracks)
        .map(|k| {
            let audio = (0..CHUNK * sections).map(|i| {
                let t = i as f32 / RATE as f32;
                let tone = std::f32::consts::TAU * t;
                let kick = (tone * 55.).sin() * (-9. * (t % 0.5)).exp() * 0.5;
                let voice = (tone * (220. + 40. * k as f32) + 3. * (tone * 5.).sin()).sin() * 0.2;
                [kick + voice, kick + voice * 0.8]
            });
            Arc::new(Clip::new(Id([40 + k as u8; 32]), audio.collect()))
        })
        .collect();
    for (side, clip) in clips.iter().enumerate() {
        load(&desk, side, clip, false)?;
    }
    let start = std::time::Instant::now();
    let threads: Vec<_> = (0..helpers)
        .map(|n| {
            let target = Arc::downgrade(&desk);
            thread::spawn(move || pool::work(&target, n))
        })
        .collect();
    let mut first = vec![None; tracks];
    let mut all = vec![None; tracks];
    let mut killed = !crash;
    while all.iter().any(Option::is_none) {
        assert!(start.elapsed().as_secs() < 300, "too slow");
        plan(&desk, helpers);
        for t in &threads {
            t.thread().unpark();
        }
        let now = start.elapsed().as_secs_f32();
        for (k, clip) in clips.iter().enumerate() {
            if first[k].is_none() && clip.detail_ready(0) {
                first[k] = Some(now);
            }
            if all[k].is_none() && (0..sections).all(|i| clip.detail_ready(i)) {
                all[k] = Some(now);
            }
        }
        if !killed && clips[0].detail_ready(0) {
            let state = desk.stems.state.lock();
            if let Some(child) = state.running[0].as_ref().and_then(|r| r.child.upgrade()) {
                killed = child.lock().kill().is_ok();
            }
        }
        thread::sleep(Duration::from_millis(50));
    }
    assert!(killed);
    let state = desk.stems.state.lock();
    assert!(state.tracks.iter().all(|t| t.progress.error.is_none()));
    eprintln!(
        "{helpers} helpers, {tracks} tracks of {sections} sections: first {first:.1?} s, all {all:.1?} s, {:.1?} s a section",
        state.pace
    );
    drop(state);
    drop(desk);
    for t in threads {
        let _ = t.join();
    }
    Ok(())
}
