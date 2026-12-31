use super::*;
use selecta_room::{
    Status,
    stage::{Exit, Loading, Person},
};

fn live() -> (Board, View) {
    let mut board = Board::default();
    let mut room = View::default();
    room.people.push(Person {
        role: Actor::Dj(3),
        live: true,
        connected: true,
        ..Default::default()
    });
    for i in 0..2 {
        let deck = &mut board.decks[i];
        deck.length = 48000;
        deck.id = Id([i as u8 + 1; 32]);
        deck.playing = true;
        deck.owner = Some(Actor::Dj(3));
        let mut row = Loading {
            source: Actor::Dj(3),
            ..Default::default()
        };
        row.card.id = deck.id;
        room.decks[i] = Some(row);
    }
    (board, room)
}

#[test]
fn only_current_directory_listings_can_publish() {
    let mut s = Status {
        online: true,
        group: Some(View::default()),
        ..Default::default()
    };
    let group = s.group.as_mut().unwrap();
    group.settings.listing = Some("Test room".to_owned());
    for state in [
        "",
        "Listener code active",
        "Starting listener code",
        "Offline",
    ] {
        s.group.as_mut().unwrap().settings.listed = state.into();
        assert!(listed_room(&s).is_none());
    }
    s.group.as_mut().unwrap().settings.listed = "Listed".into();
    assert!(listed_room(&s).is_some());
    s.online = false;
    assert!(listed_room(&s).is_none());
    s.online = true;
    s.group.as_mut().unwrap().ended = Some(Exit::Removed);
    assert!(listed_room(&s).is_none());
    s.group.as_mut().unwrap().ended = None;
    for listing in [None, Some(" ".into())] {
        s.group.as_mut().unwrap().settings.listing = listing;
        assert!(listed_room(&s).is_none());
    }
}

#[test]
fn presence_requires_own_audible_deck_and_dj_role() {
    let (mut board, mut room) = live();
    let me = Actor::Dj(3);
    assert_eq!(heard(&board, &room, me), Some(0));
    board.decks[0].fader = 0.;
    assert_eq!(heard(&board, &room, me), None);
    board.decks[1].fader = 1.;
    assert_eq!(heard(&board, &room, me), Some(1));
    board.cross = -1.;
    assert!(heard(&board, &room, me).is_none());
    board.cross = 0.;
    board.decks[1].playing = false;
    assert!(heard(&board, &room, me).is_none());
    board.decks[1].playing = true;
    room.people[0].access = Access::Listener;
    assert!(heard(&board, &room, me).is_none());
    room.people[0].access = Access::Moderator;
    assert_eq!(heard(&board, &room, me), Some(1));
    room.people[0].connected = false;
    assert!(heard(&board, &room, me).is_none());
    room.people[0].connected = true;
    board.decks[1].owner = Some(Actor::Dj(4));
    assert!(heard(&board, &room, me).is_none());
    board.decks[1].owner = None;
    let row = room.decks[1].as_mut().unwrap();
    row.source = Actor::Dj(4);
    assert!(heard(&board, &room, me).is_none());
    room.decks[1].as_mut().unwrap().source = me;
    board.decks[1].id = Id([9; 32]);
    assert!(heard(&board, &room, me).is_none());
}

#[test]
fn tracks_are_off_until_chosen_and_never_a_filename() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let p = Presence::open(dir.path(), "laboratory");
    assert!(p.app.is_none());
    let prefs = p.control.lock().prefs;
    assert!(prefs.enabled && !prefs.tracks);
    assert!(p.control.lock().wake.is_none());
    assert!(valid_id("123456789012345678"));
    for id in ["", "0", "1234", "1234567890123456x", "99999999999999999999"] {
        assert!(!valid_id(id));
    }
    assert!(track_line("a\\song.flac", "").is_none());
    assert!(track_line("/music/song.flac", "").is_none());
    assert!(track_line(" ", "artist").is_none());
    assert_eq!(track_line("  Tune  ", "Duo").as_deref(), Some("Duo · Tune"));
    Ok(())
}
