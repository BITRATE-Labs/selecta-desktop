//! Measure the real open command using media generated in an isolated desk.
use super::*;
use std::{path::Path, time::Instant};

const TRACKS: usize = 8;
const KEY: &str = "take-1000-aaaa";

fn source(path: &Path, n: usize) -> Result<Entry> {
    // Thirty seconds at 44.1 kHz. A distinct test tone gives each file
    // its own identity, with sample rate conversion on every cold load.
    let rate = 44_100u32;
    let bytes = 30 * rate * 2;
    let mut file = b"RIFF".to_vec();
    file.extend((36 + bytes).to_le_bytes());
    file.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    file.extend(rate.to_le_bytes());
    file.extend((2 * rate).to_le_bytes());
    file.extend(b"\x02\0\x10\0data");
    file.extend(bytes.to_le_bytes());
    let period = 200 + n as i16;
    for i in 0..bytes / 2 {
        let sample = (i % period as u32) as i16 - period / 2;
        file.extend((sample * 100).to_le_bytes());
    }
    fs::write(path, file)?;
    let mut entry = scan(path)?;
    entry.has_grid = true;
    entry.tagged = true;
    entry.key = "9A".into();
    Ok(entry)
}

fn record(desk: &Desk, key: &str, ids: &[Id], seconds: usize, wav: bool) -> Result<()> {
    let mut live = Live::default();
    fs::create_dir_all(desk.take_folder())?;
    let at = desk.take_dir(key)?;
    live.recorder = Some(Recorder::start(at, true, wav, Actor::Solo, &live.mix)?);
    let mut block = [Output::default(); BLOCK];
    for (n, &id) in ids.iter().enumerate() {
        let clip = decode(&desk.lib.lookup(id)?)?;
        live.mix.board.decks[0] = Deck {
            id,
            length: clip.frames(),
            rev: n as u64 + 1,
            playing: true,
            fader: 1.,
            ..Deck::default()
        };
        live.mix.clips[0] = Some(clip);
        let deck = live.mix.board.decks[0];
        live.mix.seq = deck.rev;
        live.recorder.as_mut().unwrap().event(Event {
            at: live.mix.frame,
            seq: live.mix.seq,
            who: Actor::Solo,
            change: Change::select(0, id, deck.marks, deck.rev),
            board: live.mix.board,
        });
        for i in 0..seconds * RATE as usize / BLOCK {
            live.render(&mut block);
            if i.is_multiple_of(5) {
                live.recorder.as_mut().unwrap().screen(Screen {
                    at: live.mix.frame,
                    sampled: live.mix.frame,
                    board: live.mix.board,
                    phones: live.mix.phones,
                    levels: live.mix.levels.take(),
                });
            }
        }
    }
    live.recorder.take().unwrap().close()?;
    Ok(())
}

#[test]
fn retry_loads_only_requested_exact_edits_without_displacing_live_audio() -> Result<()> {
    let (_root, desk) = agent::tests::desk("retry-sources");
    let entries = desk.lib.list();
    let (a, b) = (entries[0].id, entries[1].id);
    let active = desk.lib.load(a)?;
    let clips = desk.review_sources([a, b, a, Id([99; 32])]);
    assert_eq!(clips.len(), 2);
    assert!(Arc::ptr_eq(&clips[&a], &active));
    assert_eq!(clips[&b].id, b);
    assert!(desk.lib.cached(b).is_none());
    assert!(Arc::ptr_eq(&desk.lib.cached(a).unwrap(), &active));

    // A removed library row may still be in the live cache. A changed path
    // may point at a different file. Neither supplies this retry.
    {
        let mut rows = desk.lib.entries.write();
        rows.remove(&a);
        rows.get_mut(&b).unwrap().path = entries[0].path.clone();
    }
    assert!(desk.review_sources([a, b]).is_empty());
    Ok(())
}

fn ids(desk: &Desk) -> Vec<Id> {
    desk.lib.list().into_iter().map(|e| e.id).collect()
}

#[test]
fn master_opens_at_the_bookmark_without_decoding_the_whole_set() -> Result<()> {
    let (_root, desk) = agent::tests::desk("review-master");
    let ids = ids(&desk);
    record(&desk, KEY, &ids, 2, true)?;
    let focus = u64::from(RATE) + 23;
    desk.data.lock().favorites.insert(KEY.into(), focus);
    let result = desk.dispatch(json!({"cmd":"review", "key":KEY}))?;
    assert_eq!(result["streamed"], true);
    assert_eq!(result["missing_sources"], false);
    let player = desk.mode.lock().review()?.clone();
    let mut p = player.lock();
    assert_eq!(p.cursor, focus);
    assert!(ids.iter().all(|&id| p.source_clip(id).is_none()));
    let mut audio = vec![Output::default(); BLOCK];
    p.playing = true;
    p.render(&mut audio);
    assert_eq!(p.cursor, focus + BLOCK as u64);
    assert!(audio.iter().any(|s| s.master != [0.; 2]));
    let total = p.history.info.frames;
    drop(p);

    // A mark at the exclusive end remains visible but is not playable.
    desk.data.lock().favorites.insert(KEY.into(), total);
    desk.lib.entries.write().remove(&ids[0]);
    let again = desk.dispatch(json!({"cmd":"review","key":KEY}))?;
    assert_eq!(again["streamed"], true);
    assert_eq!(again["missing_sources"], true);
    assert_eq!(again["favorite"], total);
    assert_eq!(desk.mode.lock().review()?.lock().cursor, 0);
    Ok(())
}

#[test]
fn attaching_the_timeline_preserves_playback_and_allows_retry_from_that_position() -> Result<()> {
    let (_root, desk) = agent::tests::desk("listen-first");
    let ids = ids(&desk);
    record(&desk, KEY, &ids, 2, true)?;
    let open = desk.dispatch(json!({"cmd":"review", "key":KEY, "listen_first":true}))?;
    assert_eq!(open["timeline_loading"], true);
    assert_eq!(open["events"], json!([]));
    let player = desk.mode.lock().review()?.clone();
    {
        let mut p = player.lock();
        assert!(!p.history.inspect(0).sound.decks[0].ready());
        p.seek(1000);
        p.set_range = Some(900..100_000);
        p.playing = true;
        let mut out = vec![Output::default(); BLOCK];
        p.render(&mut out);
        assert!(out.iter().any(|s| s.master != [0.; 2]));
    }
    assert!(desk.dispatch(json!({"cmd":"retry","wav":false})).is_err());
    let details = desk.dispatch(json!({"cmd":"review","key":KEY,"action":"timeline"}))?;
    assert_eq!(details["timeline_loading"], false);
    assert!(!details["passages"].as_array().unwrap().is_empty());
    {
        let p = player.lock();
        assert!(p.playing);
        assert_eq!(p.seeks, 1);
        // The virtual device also renders while the command reads the log.
        assert!(p.cursor >= 1000 + BLOCK as u64);
        assert_eq!(p.set_range, Some(900..100_000));
        assert_eq!(p.history.inspect(p.cursor).sound.decks[0].id, ids[0]);
        assert!(ids.iter().all(|&id| p.source_clip(id).is_none()));
    }
    // Only the edit at the retry point should be needed.
    desk.lib.entries.write().remove(&ids[1]);
    desk.dispatch(json!({"cmd":"retry","wav":false}))?;
    {
        let mode = desk.mode.lock();
        let mut practice = mode.session()?.live.lock();
        assert_eq!(practice.mix.board.decks[0].id, ids[0]);
        practice.render(&mut [Output::default(); BLOCK]);
    }
    desk.finish()?;
    Ok(())
}

#[test]
fn attaching_the_timeline_does_not_change_the_next_stereo_sample() -> Result<()> {
    let (_root, desk) = agent::tests::desk("timeline-page");
    record(&desk, KEY, &ids(&desk), 2, true)?;
    let path = desk.take_dir(KEY)?;
    let mut p = Player::listen_first(&path, Some(1000))?;
    let mut reference = Player::listen_first(&path, Some(1000))?;
    p.playing = true;
    reference.playing = true;
    let mut actual = [Output::default(); BLOCK];
    let mut expected = [Output::default(); BLOCK];
    p.render(&mut actual);
    reference.render(&mut expected);
    p.attach_timeline(Arc::new(History::open_timeline(&path, &|| true)?))?;
    assert_eq!(p.cursor, 1000 + BLOCK as u64);
    assert!(p.playing && p.seeks == 0);
    p.render(&mut actual);
    reference.render(&mut expected);
    assert!(expected.iter().any(|s| s.master != [0.; 2]));
    assert!(
        actual
            .iter()
            .zip(expected)
            .all(|(a, b)| a.master == b.master)
    );
    Ok(())
}

#[test]
fn a_bad_timeline_cannot_interrupt_the_recorded_master() -> Result<()> {
    let (_root, desk) = agent::tests::desk("damaged-timeline");
    record(&desk, KEY, &ids(&desk), 2, true)?;
    let path = desk.take_dir(KEY)?;
    assert!(History::open_timeline(&path, &|| false).is_err());
    fs::write(path.join("levels.jsonl"), b"incomplete")?;
    desk.dispatch(json!({"cmd":"review","key":KEY,"listen_first":true}))?;
    assert!(
        desk.dispatch(json!({"cmd":"review","key":KEY,"action":"timeline"}))
            .is_err()
    );
    assert!(desk.dispatch(json!({"cmd":"export"})).is_err());
    let player = desk.mode.lock().review()?.clone();
    let mut p = player.lock();
    p.playing = true;
    p.render(&mut vec![Output::default(); BLOCK]);
    assert!(p.playing && p.cursor == BLOCK as u64 && p.playback_issue().is_none());
    Ok(())
}

#[test]
fn displaying_a_master_uses_only_visible_originals_and_keeps_the_deck_cache() -> Result<()> {
    let (_root, desk) = agent::tests::desk("review-visible");
    let ids = ids(&desk);
    record(&desk, KEY, &ids, 1, true)?;
    // Keep a deliberately coarse room overview for when the edit is absent.
    let previews = HashMap::from([(ids[0], vec![[0u8; 4]; 3])]);
    fs::write(
        desk.take_dir(KEY)?.join("overviews.json"),
        serde_json::to_vec(&previews)?,
    )?;
    desk.dispatch(json!({"cmd":"review", "key":KEY}))?;
    let player = desk.mode.lock().review()?.clone();
    desk.prepare_display_edit(ids[1]);
    assert!(player.lock().source_clip(ids[1]).is_none());
    desk.prepare_display_edit(ids[0]);
    let first = player.lock().source_clip(ids[0]).unwrap();
    assert!(first.wave().len() > 18);
    assert_eq!(desk.waveform(ids[0])?, first.wave());
    desk.prepare_display_edit(ids[0]);
    assert!(Arc::ptr_eq(
        &first,
        &player.lock().source_clip(ids[0]).unwrap()
    ));
    // The first screen of a new deck is captured after its first block.
    player.lock().seek(u64::from(RATE) + BLOCK as u64);
    assert_eq!(player.lock().displayed_edits()[0], Some(ids[1]));
    desk.prepare_display_edit(ids[1]);
    assert!(player.lock().source_clip(ids[1]).is_some());
    assert!(player.lock().source_clip(ids[0]).is_none());
    assert!(ids.iter().all(|&id| desk.lib.cached(id).is_none()));
    assert_eq!(desk.waveform(ids[0])?.len(), 18);
    Ok(())
}

#[test]
fn a_missing_or_unreadable_master_can_still_be_rebuilt_from_the_originals() -> Result<()> {
    let (_root, desk) = agent::tests::desk("replay-fallback");
    let ids = ids(&desk);
    record(&desk, KEY, &ids, 1, true)?;
    let wav = desk.take_dir(KEY)?.join("master.wav");
    fs::rename(&wav, wav.with_extension("unused"))?;
    for missing in [true, false] {
        if !missing {
            fs::write(&wav, b"invalid RIFF header")?;
        }
        let result = desk.dispatch(json!({"cmd":"review", "key":KEY, "listen_first":true}))?;
        assert_eq!(result["complete"], true);
        let player = desk.mode.lock().review()?.clone();
        let player = player.lock();
        assert!(!player.from_master());
        assert!(ids.iter().all(|&id| player.source_clip(id).is_some()));
    }
    Ok(())
}

#[test]
fn a_missing_edit_keeps_the_timeline_but_cannot_make_an_exact_replay() -> Result<()> {
    let (_root, desk) = agent::tests::desk("replay-missing");
    let ids = ids(&desk);
    record(&desk, KEY, &ids, 1, false)?;
    desk.lib.entries.write().remove(&ids[0]);
    let result = desk.dispatch(json!({"cmd":"review", "key":KEY}))?;
    assert_eq!(result["complete"], false);
    assert_eq!(result["events"].as_array().unwrap().len(), ids.len() + 1);
    let player = desk.mode.lock().review()?.clone();
    let player = player.lock();
    assert!(player.source_clip(ids[0]).is_none());
    assert!(player.source_clip(ids[1]).is_some());
    Ok(())
}

#[test]
fn reopening_a_replay_reuses_its_exact_clips_without_populating_the_deck_cache() -> Result<()> {
    let (_root, desk) = agent::tests::desk("replay-reuse");
    let ids = ids(&desk);
    record(&desk, KEY, &ids, 1, false)?;
    let open = || -> Result<_> {
        let result = desk.dispatch(json!({"cmd":"review", "key":KEY}))?;
        assert_eq!(result["complete"], true);
        let player = desk.mode.lock().review()?.clone();
        let player = player.lock();
        Ok(ids
            .iter()
            .map(|&id| player.source_clip(id).unwrap())
            .collect::<Vec<_>>())
    };
    let first = open()?;
    let second = open()?;
    for (i, &id) in ids.iter().enumerate() {
        assert!(desk.lib.cached(id).is_none());
        assert!(Arc::ptr_eq(&first[i], &second[i]));
    }
    Ok(())
}

#[test]
#[ignore = "Use a release build for recording startup timings"]
fn time_review_startup() -> Result<()> {
    for wav in [false, true] {
        let (root, desk) = agent::tests::desk("review-opening");
        let mut ids = Vec::new();
        for n in 0..TRACKS {
            let entry = source(&root.path().join(format!("signal-{n}.wav")), n)?;
            ids.push(entry.id);
            desk.lib.entries.write().insert(entry.id, entry);
        }
        record(&desk, KEY, &ids, 4, wav)?;
        measure(&desk, KEY, &ids, wav)?;
    }
    Ok(())
}

fn measure(desk: &Arc<Desk>, key: &str, ids: &[Id], wav: bool) -> Result<()> {
    let path = desk.take_dir(key)?;
    let start = Instant::now();
    let history = History::open(&path)?;
    let ms = start.elapsed().as_secs_f64() * 1000.;
    assert_eq!(history.info.frames, TRACKS as u64 * 4 * u64::from(RATE));
    assert_eq!(history.events.len(), TRACKS + 1);
    println!("history_ms {ms:.2}");
    let mut previous = HashMap::new();
    for case in ["cold", "reopen", "reopen-again"] {
        let start = Instant::now();
        let result = desk.dispatch(json!({"cmd":"review", "key":key}))?;
        let elapsed = start.elapsed();
        assert_eq!(result["complete"], true);
        let player = desk.mode.lock().review()?.clone();
        let player = player.lock();
        let mut reused = 0;
        let mut held = 0;
        for &id in ids {
            if let Some(clip) = player.source_clip(id) {
                if let Some(old) = previous.insert(id, Arc::downgrade(&clip))
                    && old.ptr_eq(&Arc::downgrade(&clip))
                {
                    reused += 1;
                }
                held += clip.frames() * size_of::<Stereo>();
            }
        }
        println!(
            "review_start {}",
            json!({"case":case, "wav":wav, "ms":elapsed.as_secs_f64() * 1000.,
                "master":player.from_master(), "reused":reused, "held_pcm_bytes":held})
        );
    }
    Ok(())
}

#[test]
fn a_review_keeps_quantize_and_the_pad_pages() -> Result<()> {
    let (_root, desk) = agent::tests::desk("review-pads");
    record(&desk, KEY, &ids(&desk), 2, true)?;
    for hidden in [false, true] {
        desk.pad_view(&json!({"reset":hidden, "palette":vec![[9, 8, 7]; DECKS]}))?;
        if !hidden {
            desk.quantize(1, false);
        }
        desk.bank(0, Bank::Loop, 1)?;
        desk.pads.lock().shift[0] = true;
        let chosen = |desk: &Desk| {
            let p = desk.pads.lock();
            (p.quant, p.quant_hidden, p.banks[0], p.pages[0], p.palette)
        };
        let before = chosen(&desk);
        assert_eq!(before.0[0], !hidden);
        desk.dispatch(json!({"cmd":"review", "key":KEY}))?;
        assert!(chosen(&desk) == before && !desk.pads.lock().shift[0]);
        desk.dispatch(json!({"cmd":"offline"}))?;
        assert!(chosen(&desk) == before, "back at the decks");
    }
    Ok(())
}
