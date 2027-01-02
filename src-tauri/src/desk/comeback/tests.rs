use super::*;
use crate::desk::fixtures;

fn desk(top: &Path) -> Arc<Desk> {
    Desk::new(top.join("Data"), top.to_owned(), "agent-decks".into()).unwrap()
}
#[track_caller]
fn wait(desk: &Desk, what: impl Fn(&Board) -> bool) -> Board {
    let until = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        let board = desk.mode.lock().session().unwrap().live.lock().mix.board;
        if what(&board) {
            return board;
        }
        assert!(
            std::time::Instant::now() < until,
            "{:?}",
            desk.audio.status.lock().detail
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn the_same_decks_come_back_after_a_crash() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let music = dir.path().join("Music");
    fs::create_dir(&music)?;
    for n in 0..2 {
        fixtures::wav(&music.join(format!("{n}.wav")), 200 + n * 20);
    }
    let left = {
        let desk = desk(dir.path());
        desk.add_folder(&json!({"path": music}))?;
        let tracks = desk.lib.list();
        for (i, e) in tracks.iter().enumerate() {
            let marks = Marks {
                bpm: 170. + i as f64,
                ..e.marks
            };
            desk.control(Change::select(i, e.id, marks, 0))?;
        }
        let ready = wait(&desk, |b| b.decks[..2].iter().all(Deck::ready));
        for (i, op, x) in [
            (0, Op::Pitch, 2.5),
            (0, Op::Fader, 0.7),
            (0, Op::Low, 0.25),
            (0, Op::Seek, 31_000.),
            (1, Op::Range, 16.),
            (1, Op::Lock, 1.),
            (1, Op::Transpose, 2.),
            (1, Op::Trim, 1.5),
            (1, Op::Seek, 52_000.),
            (0, Op::Cross, -0.5),
        ] {
            desk.control(Change::new(i, op, x).on(&ready.decks[i]))?;
        }
        let mut board = wait(&desk, |b| b.cross == -0.5);
        board.decks[0].playing = true;
        keep(&desk.root, &board)?;
        serde_json::from_slice::<Kept>(&fs::read(desk.root.join(FILE))?)?;
        desk.flush_library()?;
        board
    };
    let desk = desk(dir.path());
    let kept = take(&desk.root).context("nothing was kept")?;
    assert_eq!(kept, left);
    assert!(take(&desk.root).is_none(), "one try only");
    *desk.left_behind.lock() = Some(kept);
    desk.bring_back();
    let back = wait(&desk, |b| b.cross == -0.5);
    for i in 0..2 {
        let (was, now) = (&left.decks[i], &back.decks[i]);
        assert!(now.ready() && !now.playing, "deck {i}");
        assert_eq!(now.id, was.id);
        assert_eq!(now.marks, was.marks);
        assert_eq!(
            (now.pos, now.pitch, now.range),
            (was.pos, was.pitch, was.range)
        );
        assert_eq!(
            (
                now.lock,
                now.key_shift,
                now.fader,
                now.trim,
                now.low,
                now.assign
            ),
            (
                was.lock,
                was.key_shift,
                was.fader,
                was.trim,
                was.low,
                was.assign
            )
        );
    }
    assert_eq!(back.cross, -0.5);
    assert!(desk.left_behind.lock().is_none());
    Ok(())
}

#[test]
fn an_old_an_empty_or_a_broken_note_brings_nothing_back() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut board = Board::default();
    keep(dir.path(), &board)?;
    assert!(!dir.path().join(FILE).exists());
    board.decks[2].id = Id([7; 32]);
    keep(dir.path(), &board)?;
    // Taking every track off the decks is a choice too.
    keep(dir.path(), &Board::default())?;
    assert!(take(dir.path()).is_none());
    let old = Kept {
        at: now() - FRESH - 1,
        board,
    };
    for bytes in [serde_json::to_vec(&old)?, vec![0; 900]] {
        fs::write(dir.path().join(FILE), bytes)?;
        assert!(take(dir.path()).is_none());
    }
    Ok(())
}

#[test]
fn the_saved_decks_and_the_settings_are_two_files_whatever_the_case() -> Result<()> {
    let settings = crate::desk::preferences::FILE;
    assert!(!FILE.eq_ignore_ascii_case(settings));
    // A running desk makes its files first. None of them may have this name.
    let dir = tempfile::tempdir()?;
    let desk = desk(dir.path());
    desk.preferences.speakers(0.4);
    desk.flush_preferences();
    let names = || -> Result<Vec<String>> {
        let mut names = fs::read_dir(&desk.root)?
            .map(|f| Ok(f?.file_name().to_string_lossy().to_lowercase()))
            .collect::<Result<Vec<_>>>()?;
        names.sort();
        Ok(names)
    };
    let before = names()?;
    let saved = fs::read(desk.root.join(settings))?;
    assert!(before.contains(&settings.to_owned()) && !before.contains(&FILE.to_lowercase()));
    let mut board = Board::default();
    board.decks[1].id = Id([9; 32]);
    keep(&desk.root, &board)?;
    assert_eq!(names()?.len(), before.len() + 1);
    assert_eq!(take(&desk.root), Some(board));
    keep(&desk.root, &board)?;
    keep(&desk.root, &Board::default())?;
    assert_eq!(names()?, before);
    assert_eq!(fs::read(desk.root.join(settings))?, saved);
    Ok(())
}
