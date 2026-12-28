use super::*;
use selecta_engine::detail::{CHUNK, SAMPLES};
fn job() -> Arc<Clip> {
    Arc::new(Clip::new(Id([123; 32]), vec![[0.25; 2]; CHUNK * 6]))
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
    let a = Worker::open(&exe, true)?.run(&local, 0)?;
    let b = Worker::open(&exe, false)?.run(&remote, 0)?;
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
        state.running = Some(Running {
            side: 0,
            id: d.id,
            rev: d.rev,
            child: Arc::downgrade(&child),
            cancelled: false,
        });
    }
    until("section stopped", &|s| {
        s.running.as_ref().is_some_and(|r| r.cancelled)
    });
    child.lock().wait()?;
    until("shown", &|s| s.tracks[0].progress.paused);
    thread::sleep(Duration::from_millis(400));
    {
        let state = desk.stems.state.lock();
        let p = &state.tracks[0].progress;
        assert!(p.preparing && p.active.is_none() && p.error.is_none());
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
    assert_eq!(next(&clip, 0, &[0, 1]), None);
    let start = (CHUNK - detail::CONTEXT) / PAGE;
    let end = (2 * CHUNK + detail::CONTEXT).div_ceil(PAGE);
    for i in start..end - 1 {
        clip.publish(i, vec![[0.; 2]; PAGE].into())?;
    }
    assert_eq!(next(&clip, 0, &[0, 1]), None);
    clip.publish(end - 1, vec![[0.; 2]; PAGE].into())?;
    assert_eq!(next(&clip, 0, &[0, 1]), Some(1));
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
    assert_eq!(next(&c, 3, &[3, 4]), Some(3));
    persist(
        dir.path(),
        &c,
        3,
        &[0, 2, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0].repeat(SAMPLES),
    )?;
    assert_eq!(next(&c, 3, &[3, 4]), Some(4));
    assert_eq!(next(&c, 1, &[1, 2]), Some(1));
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
fn a_slow_estimate_never_blocks_an_already_saved_section() {
    // No new inference until the running one finishes. An exact cache
    // hit at a new position wins immediately, then the closest section.
    assert_eq!(choose_page(&[2, 7, 8], Some(7), 7, false), Some((7, false)));
    assert_eq!(choose_page(&[2, 7, 8], Some(5), 5, false), Some((7, false)));
    assert_eq!(choose_page(&[2, 7, 8], Some(5), 5, true), Some((5, true)));
    assert_eq!(choose_page(&[], Some(5), 5, false), None);
    assert_eq!(choose_page(&[7], Some(8), 7, true), Some((7, false)));
    assert_eq!(choose_page(&[7], None, 7, true), Some((7, false)));
    assert_eq!(choose_page(&[], None, 7, true), None);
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
