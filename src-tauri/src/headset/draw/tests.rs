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
