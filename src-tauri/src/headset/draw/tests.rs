use super::*;

fn playing() -> Deck {
    let mut deck = Deck {
        length: (16. * HZ) as usize,
        pos: 4. * HZ,
        playing: true,
        has_grid: Some(true),
        ..Default::default()
    };
    deck.marks.grid = 0.;
    deck.marks.bpm = 120.;
    deck.marks.cue = 3. * HZ;
    deck.marks.drop = 5. * HZ;
    deck
}

#[test]
fn the_grid_can_disappear_without_hiding_waveform_or_cue_markers() -> Result<()> {
    let mut canvas = Canvas::new()?;
    let mut deck = playing();
    let cfg = Options {
        beats: 8,
        ..Default::default()
    };
    let peaks = [[255, 255, 0, 0]; 16];
    // Start at three seconds. The next beat is one eighth of the way across.
    let tick = 100 * WIDTH + 305;
    canvas.wave(100, 100, &deck, &peaks, cfg);
    assert_eq!(canvas.pixels()[tick], DIM);
    deck.has_grid = Some(false);
    canvas.wave(100, 100, &deck, &peaks, cfg);
    let raw = canvas.pixels();
    assert_eq!(raw[tick], BG);
    assert_eq!(raw[100 * WIDTH + 136], MINT);
    assert_eq!(raw[100 * WIDTH + 810], GOLD);
    assert_eq!(raw[150 * WIDTH + 473], WHITE);
    assert_eq!(raw[150 * WIDTH + 1000], 0x408add);
    Ok(())
}

#[test]
fn row_labels_show_cue_only_when_isolated_and_no_position_without_a_grid() -> Result<()> {
    let mut canvas = Canvas::new()?;
    let mut frame = Frame::default();
    frame.board.decks[0] = playing();
    frame.phones.cue[0] = true;
    frame.separate = true;
    frame.songs[0] = ("Demo".into(), "Test".into());
    canvas.draw_row(&frame, 0, 88, 164, Options::default());
    let labels = |canvas: &Canvas| {
        canvas
            .text
            .iter()
            .map(|t| t.value.clone())
            .collect::<Vec<_>>()
    };
    let detailed = labels(&canvas);
    for label in ["Demo", "CUE", "120", "3.1"] {
        assert!(detailed.iter().any(|value| value == label), "{detailed:?}");
    }
    frame.board.decks[0].has_grid = Some(false);
    frame.separate = false;
    canvas.text.clear();
    canvas.draw_row(&frame, 0, 88, 338, Options::default());
    let simple = labels(&canvas);
    assert!(!simple.iter().any(|v| v == "CUE" || v == "3.1"));
    assert!(simple.iter().any(|v| v == "Test"));
    Ok(())
}

#[test]
fn headset_key_follows_the_pad_or_transposition_and_the_deck_notation() {
    assert_eq!(deck_key("A minor", 0, true), "8A");
    assert_eq!(deck_key("1m", 0, false), "Am");
    assert_eq!(deck_key("8A", 1, false), "B♭m");
    assert_eq!(deck_key("8A", -1, true), "1A");
    assert_eq!(deck_key("C", -1, false), "B");
    assert_eq!(deck_key("D♭", 12, true), "3B");
    assert_eq!(deck_key("", 4, true), "–");
}

#[test]
fn live_drops_immediately_after_a_mute_even_while_the_meter_decays() {
    let mut f = Frame::default();
    f.board.decks[0] = playing();
    assert!(on_air(&f, 0, 0.5));
    f.board.decks[0].fader = 0.;
    assert!(!on_air(&f, 0, 0.5));
    f.board.decks[0].fader = 1.;
    f.board.decks[0].assign = -1;
    f.board.cross = 1.;
    assert!(!on_air(&f, 0, 0.5));
    f.board.cross = 0.;
    f.board.decks[0].playing = false;
    assert!(!on_air(&f, 0, 0.5));
}

#[test]
fn drop_counts_the_last_beats_and_suppresses_an_unknown_grid() {
    let mut f = Frame::default();
    f.board.decks[0] = playing();
    assert_eq!(timing(&f, 0).drop, "2 beats");
    f.board.decks[0].pos = 4.75 * HZ;
    assert_eq!(timing(&f, 0).drop, "1 beat");
    f.board.decks[0].pos = 3. * HZ;
    assert_eq!(timing(&f, 0).drop, "1 bar");
    f.board.decks[0].has_grid = Some(false);
    assert!(timing(&f, 0).drop.is_empty());
    f.board.decks[0].loop_in = HZ;
    f.board.decks[0].loop_out = 6. * HZ;
    assert_eq!(timing(&f, 0).drop, "Loop");
}

#[test]
fn progress_shows_the_whole_track_and_clock_uses_the_active_grid() -> Result<()> {
    let mut c = Canvas::new()?;
    let mut f = Frame::default();
    f.board.decks[0] = playing();
    c.progress(&f.board.decks[0], 170, COLOR[0]);
    let strip = &c.pixels()[170 * WIDTH..171 * WIDTH];
    assert_eq!(strip[160], COLOR[0]);
    assert_eq!(strip[389], MINT);
    assert_eq!(strip[473], WHITE);
    assert_eq!(strip[557], GOLD);
    assert_ne!(strip[1200], COLOR[0]);
    c.clock(&f);
    assert_eq!(c.pixels()[40 * WIDTH + 662], WHITE);
    f.board.decks[0].has_grid = Some(false);
    c.pixels().fill(BG);
    c.clock(&f);
    assert_eq!(c.pixels()[40 * WIDTH + 662], BG);
    Ok(())
}

fn test_mix() -> Frame {
    let mut f = Frame {
        state: "In sync  ·  2 DJs".into(),
        separate: true,
        recording: Some(1474),
        ..Default::default()
    };
    f.board.tempo_master = Some(0);
    f.phones.cue[1] = true;
    f.levels.master = 0.63;
    f.levels.phones = 0.21;
    f.levels.a = 0.8;
    for i in 0..4 {
        let mut d = playing();
        d.pos = (4. + i as f64 * 2.) * HZ;
        d.length = (64. * HZ) as usize;
        d.playing = i < 3;
        d.sync = i == 1 || i == 2;
        d.loose = i == 2;
        d.marks.drop = (5. + i as f64 * 6.) * HZ;
        f.board.decks[i] = d;
        f.songs[i] = (format!("Test track {}", i + 1), format!("Artist {}", i + 1));
        f.keys[i] = ["8A", "C", "F#m", "10B"][i].into();
        let mut clip = selecta_engine::Clip::new(Default::default(), vec![[0., 0.]]);
        clip.peaks = (0..15360)
            .map(|n| [100 + (n * 17 % 155) as u8, 96, 64, (n % 49) as u8])
            .collect();
        f.clips[i] = Some(std::sync::Arc::new(clip));
    }
    f
}

#[test]
fn paired_view_keeps_hidden_live_and_headphone_channels_visible() -> Result<()> {
    let mut canvas = Canvas::new()?;
    let mut f = test_mix();
    canvas.other_decks(&f, &[2, 3]);
    assert_eq!(canvas.text[0].value, "1 LIVE");
    assert_eq!(canvas.text[1].value, "2 CUE");
    canvas.text.clear();
    canvas.other_decks(&f, &[0, 1]);
    assert!(canvas.text.is_empty());
    f.separate = false;
    f.board.decks[0].fader = 0.;
    canvas.other_decks(&f, &[2, 3]);
    assert!(canvas.text.is_empty());
    Ok(())
}

#[test]
fn native_monitor_draws_both_layouts_with_live_sync_and_key_readouts() -> Result<()> {
    let mut canvas = Canvas::new()?;
    let f = test_mix();
    for i in 0..4 {
        canvas.draw_row(&f, i, 88 + 174 * i as i32, 164, Options::default());
    }
    for label in [
        "LIVE", "PLAY", "IDLE", "CUE", "MASTER", "SYNC", "TEMPO", "8A", "8B",
    ] {
        assert!(
            canvas.text.iter().any(|item| item.value == label),
            "{label}"
        );
    }
    canvas.text.clear();
    let mut rgba = Vec::new();
    for (pair, large) in [(0, false), (1, true)] {
        canvas.render(
            &f,
            Options {
                pair,
                large,
                ..Default::default()
            },
            &mut rgba,
        );
        assert_eq!(rgba.len(), WIDTH * HEIGHT * 4);
        let (pixels, extra) = rgba.as_chunks::<4>();
        assert!(extra.is_empty());
        assert!(pixels.iter().all(|p| p[3] == 255));
        assert!(canvas.text.is_empty());
    }
    Ok(())
}
