use super::*;

const SECOND: usize = RATE as usize;

fn loaded() -> Board {
    let mut board = Board::default();
    board.decks[0] = Deck {
        id: Id([1; 32]),
        rev: 3,
        length: 240 * SECOND,
        owner: Some(Actor::Dj(2)),
        pos: 90. * HZ,
        marks: Marks {
            bpm: 120.,
            ..Default::default()
        },
        ..Deck::default()
    };
    board
}

fn no_mark(_: &Deck, _: bool) -> Result<Change> {
    bail!("No marker")
}

#[test]
fn snap_then_marker_calls_then_visible_buttons_then_second_presses() {
    let board = loaded();
    let nav = Navigation {
        snap: Some(100 * SECOND),
        hover: None,
        jumps: vec![-16, 16, -64, 64],
    };
    let visit = |d: &Deck, forward: bool| {
        Ok(Change::new(0, Op::Seek, (if forward { 115. } else { 85. }) * HZ).on(d))
    };
    let marks = [140 * SECOND];
    let options = nav.windows(board, 0, &[], None, &marks, visit);
    assert_eq!(
        options,
        [100, 115, 85, 82, 98, 58, 122, 74].map(|s| s * SECOND)
    );
    let already = [[80 * SECOND, 120 * SECOND]];
    let next = nav.windows(board, 0, &already, None, &marks, visit);
    assert_eq!(next, [58, 122, 74, 26, 154, 140].map(|s| s * SECOND));
    assert_eq!(board.decks[0].pos, 90. * HZ);
}

#[test]
fn jumps_follow_a_waiting_seek_and_skip_missing_or_invalid_buttons() {
    let nav = Navigation {
        snap: None,
        hover: None,
        jumps: vec![0, 513, 8, 8, -512],
    };
    let mut board = loaded();
    let mut pending = PendingPosition {
        who: Actor::Dj(2),
        at: 130. * HZ,
        ready: false,
        automatic: false,
    };
    let choices = |b, p| nav.windows(b, 0, &[], Some(p), &[], no_mark);
    assert_eq!(choices(board, pending), [134 * SECOND, 0, 138 * SECOND]);
    board.decks[0].playing = true;
    assert_eq!(choices(board, pending), [94 * SECOND, 0, 98 * SECOND]);
    pending.automatic = true;
    assert_eq!(choices(board, pending), [134 * SECOND, 0, 138 * SECOND]);
    pending.at = 238. * HZ;
    assert_eq!(choices(board, pending), [0]);
}

#[test]
fn only_complete_windows_are_skipped_and_last_page_can_be_short() {
    let frames = 22 * PAGE + 7;
    let at = 10 * PAGE;
    assert!(!covered(
        &[[8 * PAGE, at], [11 * PAGE, 16 * PAGE]],
        frames,
        at
    ));
    assert!(!covered(&[[8 * PAGE, 15 * PAGE - 1]], frames, at));
    assert!(covered(&[[8 * PAGE, 15 * PAGE]], frames, at));
    assert!(covered(&[[20 * PAGE, frames]], frames, frames - 1));
    let mut b = loaded();
    b.decks[0].pos = 0.;
    let nav = Navigation {
        snap: Some(at),
        hover: None,
        jumps: vec![],
    };
    assert_eq!(
        nav.windows(b, 0, &[], None, &[0, 7 * PAGE, at + 1], no_mark),
        [7 * PAGE, at, 0]
    );
}

#[test]
fn relative_calls_keep_the_pending_beat_phase_until_the_wait_expires() {
    let mut board = loaded();
    board.decks[0].playing = true;
    let nav = Navigation {
        snap: None,
        hover: Some(116 * SECOND),
        jumps: vec![],
    };
    let mut pending = PendingPosition {
        who: Actor::Dj(2),
        at: 130.25 * HZ,
        ready: false,
        automatic: true,
    };
    let call = |d: &Deck, forward| {
        let beats = if forward { 64. } else { -64. };
        Ok(Change::new(0, Op::BeatJump, beats).on(d))
    };
    let windows = |p| nav.windows(board, 0, &[], Some(p), &[], call);
    assert_eq!(windows(pending), [162, 98].map(|s| s * SECOND + SECOND / 4));
    pending.automatic = false;
    assert_eq!(windows(pending), [122, 58].map(|s| s * SECOND));
    assert_eq!(board.decks[0].pos, 90. * HZ);
}
