use super::*;

fn board() -> Board {
    let mut b = Board::default();
    for (i, d) in b.decks[..3].iter_mut().enumerate() {
        d.length = 24 * CHUNK;
        d.id = Id([i as u8 + 1; 32]);
        d.rev = 1;
        d.playing = i != 2;
        d.marks.bpm = 160.;
        d.pos = CHUNK as f64 * 1.8;
    }
    b
}

fn parts(d: Deck) -> PhraseLines {
    PhraseLines {
        id: d.id,
        rev: d.rev,
        lines: [0, 3, 7, 11, 15, 19, 23]
            .map(|p| (p * CHUNK) as u64)
            .to_vec(),
        sections: vec![0, (3 * CHUNK) as u64, (15 * CHUNK) as u64],
        drops: vec![[(3 * CHUNK) as u64, (15 * CHUNK) as u64]],
        ..Default::default()
    }
}

fn plan(b: &Board, side: usize) -> Plan {
    Plan::new(b, side, false, &parts(b.decks[side]), None)
}

#[test]
fn actual_phrase_lines_and_end_of_the_drop_are_exclusive() {
    let b = board();
    let p = plan(&b, 0);
    assert_eq!(p.due(1).0, Need::Immediate);
    assert_eq!(p.due(2), (Need::Immediate, 1200));
    assert_eq!(p.due(6).0, Need::Phrase);
    for page in 7..15 {
        assert_eq!(p.due(page).0, Need::Drop);
    }
    assert_eq!(p.due(15).0, Need::Fill);
    let mut d = b.decks[0];
    d.pos = (3 * CHUNK) as f64;
    assert_eq!(bounds(d, &parts(d)), (11 * CHUNK, 15 * CHUNK));
    d.pos = (15 * CHUNK) as f64;
    assert_eq!(bounds(d, &parts(d)), (23 * CHUNK, 23 * CHUNK));
}

#[test]
fn master_then_playing_then_ready_but_cover_new_playheads_before_distant_audio() {
    let mut b = board();
    let (master, cue, parked) = (plan(&b, 0), plan(&b, 1), plan(&b, 2));
    assert!(master.due(2) < cue.due(1));
    assert!(cue.due(1) < parked.due(1));
    assert!(parked.due(1) < master.due(5));
    assert!(master.due(5) < cue.due(5));
    assert!(cue.due(5) < parked.due(5));
    b.decks[1].fader = 1.;
    b.cross = 1.;
    assert!(plan(&b, 1).due(2) < plan(&b, 0).due(2));
    assert_eq!(route(&b, 1, true), Route::Ready);
    b.decks[1].parts = 0;
    assert_eq!(route(&b, 1, false), Route::Playing);
    b.master = 0.;
    assert_eq!(route(&b, 0, false), Route::Playing);
}

#[test]
fn two_live_decks_follow_arrival_time_then_alternate_equal_deadlines() {
    let mut b = board();
    b.decks[1].fader = 1.;
    let slow = plan(&b, 0);
    let other = plan(&b, 1);
    assert!(slow.rank(2, true, 0, 0) < other.rank(2, true, 1, 0));
    assert!(other.rank(2, true, 1, 1) < slow.rank(2, true, 0, 1));
    assert!(slow.rank(2, false, 0, 1) < other.rank(2, true, 1, 1));
    b.decks[1].pitch = 20.;
    let fast = plan(&b, 1);
    assert!(fast.rank(2, true, 1, 0) < slow.rank(2, true, 0, 0));
    b.decks[1].pos = CHUNK as f64 * 1.1;
    assert!(slow.due(2) < plan(&b, 1).due(2));
}

#[test]
fn seeks_loops_and_reverse_do_not_follow_the_old_forecast() {
    let mut b = board();
    let d = &mut b.decks[0];
    d.loop_in = CHUNK as f64 * 0.5;
    d.loop_out = CHUNK as f64 * 1.9;
    let hints = Hints {
        id: d.id,
        rev: d.rev,
        positions: [None; 8],
        pending: Some(20 * CHUNK),
    };
    let old = parts(*d);
    let p = Plan::new(&b, 0, false, &old, Some(hints));
    assert_eq!(p.due(0).0, Need::Immediate);
    assert_eq!(p.due(20).0, Need::Immediate);
    b.decks[0].rev += 1;
    b.decks[0].pos = 10.5 * CHUNK as f64;
    b.decks[0].jog.reverse = true;
    b.decks[0].loop_out = 0.;
    let p = Plan::new(&b, 0, false, &old, Some(hints));
    assert_eq!(p.due(9), (Need::Immediate, 3000));
    assert!(p.due(11).0 > Need::Phrase);
    assert_eq!(p.due(20).0, Need::Fill);
    assert_eq!(p.near, 18 * CHUNK + CHUNK / 2);
}

#[test]
fn a_resolved_map_without_a_drop_overrides_the_old_analysis() {
    let mut b = board();
    b.decks[0].marks.drop = (18 * CHUNK) as f64;
    let d = b.decks[0];
    let mut current = parts(d);
    current.drops.clear();
    assert_eq!(bounds(d, &current), (7 * CHUNK, 7 * CHUNK));
}

#[test]
fn short_live_coverage_gets_capacity_before_a_parked_deck_and_a_real_drop_wins_over_staging() {
    let b = board();
    let master = plan(&b, 0);
    let parked = plan(&b, 2);
    assert!(master.running_short(3));
    assert!(!master.running_short(4));
    assert!(!parked.running_short(1));
    assert!(!master.running_short(0));
    assert!(master.rank(7, true, 0, 0) < parked.rank(6, true, 2, 0));
    assert!(parked.rank(2, true, 2, 0) < master.rank(14, true, 0, 0));
}

#[test]
fn two_live_decks_reach_the_drop_end_without_a_gap_and_a_parked_deck_gets_its_first_page() {
    let mut b = board();
    b.decks[1].fader = 1.;
    // First three regions already available on the two running decks.
    // A new deck is staged at their current position. One worker completes
    // a six second region every 2.9 seconds, including dispatch overhead.
    let mut missing = [4, 4, 1];
    let mut turn = 0;
    for _ in 0..26 {
        let side = (0..3)
            .min_by_key(|&i| plan(&b, i).rank(missing[i], true, i, turn))
            .unwrap();
        for (i, d) in b.decks[..2].iter_mut().enumerate() {
            d.pos += 2.9 * RATE as f64;
            assert!(d.pos < (missing[i] * CHUNK) as f64);
        }
        missing[side] += 1;
        turn = (side + 1) % DECKS;
    }
    assert!(missing[0] >= 15 && missing[1] >= 15);
    assert!(missing[0].abs_diff(missing[1]) <= 1);
    assert!(missing[2] >= 2);
}

#[test]
fn real_missing_sections_win_over_an_unrelated_future_landmark() -> Result<()> {
    let mut b = board();
    b.decks[0].length = CHUNK * 10;
    b.decks[0].marks.drop = (8 * CHUNK) as f64;
    let d = b.decks[0];
    let c = Clip::new(d.id, vec![[0.; 2]; d.length]);
    let p = Plan::new(&b, 0, false, &PhraseLines::default(), None);
    let data = vec![0; BYTES];
    assert_eq!(p.through, d.length);
    for page in 1..10 {
        assert_eq!(p.target(&c), Some(page));
        c.detail_publish(page, &data)?;
    }
    assert_eq!(p.target(&c), Some(0));
    c.detail_publish(0, &data)?;
    assert_eq!(p.target(&c), None);
    Ok(())
}
