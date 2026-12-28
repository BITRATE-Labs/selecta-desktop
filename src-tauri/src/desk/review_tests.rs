use super::*;

#[test]
fn a_flag_survives_restart_and_never_overwrites_a_note_or_star() {
    let mut data = Data::default();
    data.annotate("mix", 48000, Some("bass"), None).unwrap();
    data.annotate("mix", 48000, None, Some(true)).unwrap();
    data.set_flag("mix", 48000, true);
    data.set_flag("mix", 48000, true);
    data.set_flag("mix", 0, true);
    let mut restored: Data = serde_json::from_slice(&serde_json::to_vec(&data).unwrap()).unwrap();
    assert_eq!(restored.flags("mix", 47999), vec![0]);
    assert_eq!(restored.flags("mix", 48000), vec![0, 48000]);
    assert!(restored.flags("other", 48000).is_empty());
    let points = restored.points("mix");
    assert_eq!(points.len(), 2);
    assert!(points.iter().all(|p| p.flagged));
    assert_eq!(points[0].at, 0);
    restored.set_flag("mix", 0, false);
    let a = restored.set_flag("mix", 48000, false);
    assert_eq!(a.len(), 1);
    assert!(a[0].favorite && !a[0].flagged);
    assert_eq!(a[0].note, "bass");
}

#[test]
fn annotations_preserve_old_favorites_and_remove_only_the_chosen_point() {
    let mut data = Data::default();
    data.favorites.insert("one".into(), 240);
    assert!(data.points("one")[0].favorite);
    data.annotate("one", 120, Some(" Bass here "), None)
        .unwrap();
    data.annotate("one", 120, None, Some(true)).unwrap();
    let mut data: Data = serde_json::from_slice(&serde_json::to_vec(&data).unwrap()).unwrap();
    assert_eq!(data.favorites["one"], 120);
    let a = data.points("one");
    assert_eq!(a.len(), 2);
    assert_eq!(a[0].note, "Bass here");
    assert!(a.iter().all(|m| m.favorite));
    assert!(
        data.annotate("one", 120, Some(&"y".repeat(401)), None)
            .is_err()
    );
    assert_eq!(data.points("one"), a);
    let b = data.annotate("one", 120, None, Some(false)).unwrap();
    assert_eq!(data.favorites["one"], 240);
    assert_eq!(b[0].note, "Bass here");
    assert!(!b[0].favorite);
    assert!(data.points("two").is_empty());
    let c = data.annotate("one", 120, Some(""), None).unwrap();
    assert_eq!(c.len(), 1);
    data.annotate("one", 240, None, Some(false)).unwrap();
    assert!(data.favorites.is_empty());
    assert!(data.points("one").is_empty());
}

#[test]
fn opening_a_recording_does_not_skip_to_the_last_half_second() -> Result<()> {
    let (root, desk) = agent::tests::desk("late-entry");
    let key = "take-1000-aaaa";
    fs::create_dir_all(desk.take_folder())?;
    let mut live = Live::default();
    for (i, file) in ["One.wav", "Two.wav"].into_iter().enumerate() {
        let id = scan(&root.path().join(file))?.id;
        let clip = desk.lib.load(id)?;
        live.mix.board.decks[i] = Deck {
            id,
            length: clip.frames(),
            playing: true,
            fader: if i == 0 { 1. } else { 0. },
            ..Deck::default()
        };
        live.mix.clips[i] = Some(clip);
    }
    live.recorder = Some(Recorder::start(
        desk.take_dir(key)?,
        true,
        false,
        Actor::Solo,
        &live.mix,
    )?);
    let at = 3 * u64::from(RATE) / 2;
    let change = Change::new(1, Op::Fader, 1.).on(&live.mix.board.decks[1]);
    let mut board = live.mix.board;
    board.advance(at);
    board.apply(Actor::Solo, change)?;
    live.mix.queue(Prepared {
        event: Event {
            at,
            seq: 1,
            who: Actor::Solo,
            change,
            board,
        },
        clips: live.mix.clips.clone(),
    })?;
    let mut audio = vec![Output::default(); 2 * RATE as usize];
    live.render(&mut audio);
    live.recorder.take().unwrap().close()?;
    let opened = desk.dispatch(json!({"cmd": "review", "key": key}))?;
    assert_eq!(opened["complete"], true);
    let player = desk.mode.lock().review()?.clone();
    let mut p = player.lock();
    assert!(
        p.history
            .entries
            .iter()
            .any(|e| e.side == 1 && e.start == at)
    );
    let initial = p.cursor;
    p.playing = true;
    let mut heard = vec![Output::default(); RATE as usize];
    p.render(&mut heard);
    assert!(p.playing, "started at {initial}, stopped at {}", p.cursor);
    assert_eq!(initial, 0);
    assert!(heard.iter().zip(&audio).all(|(a, b)| a.master == b.master));
    Ok(())
}

#[test]
fn a_review_waits_for_a_real_output_even_when_the_live_clock_continues() -> Result<()> {
    let (_root, desk) = agent::tests::desk("review-output");
    let key = "take-1000-aaaa";
    fs::create_dir_all(desk.take_folder())?;
    takes::tests::record(&desk, key, false)?;
    desk.finish()?;
    desk.dispatch(json!({"cmd": "review", "key": key}))?;
    let player = desk.mode.lock().review()?.clone();
    let listen = |playing| desk.dispatch(json!({"cmd": "listen", "key": key, "playing": playing}));
    {
        let mut output = desk.audio.status.lock();
        output.running = false;
        output.continuing = true;
    }
    assert!(listen(true).unwrap_err().to_string().contains("Audio"));
    listen(false)?;
    // Releasing a drag must still commit the seek if the device was lost.
    let seek = desk.dispatch(json!({"cmd":"seek","key":key,"at":10,"playing":true}));
    assert!(seek.unwrap_err().to_string().contains("Audio"));
    assert_eq!(player.lock().cursor, 10);
    assert!(!player.lock().playing);
    {
        let mut output = desk.audio.status.lock();
        output.running = true;
        output.continuing = false;
        output.error = "Phones disconnected".into();
    }
    listen(true)?;
    Ok(())
}
