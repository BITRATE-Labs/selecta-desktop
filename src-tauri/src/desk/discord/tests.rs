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
    assert_eq!(heard(&board, Some(&room), me), Some(0));
    board.decks[0].fader = 0.;
    assert_eq!(heard(&board, Some(&room), me), None);
    board.decks[1].fader = 1.;
    assert_eq!(heard(&board, Some(&room), me), Some(1));
    board.cross = -1.;
    assert!(heard(&board, Some(&room), me).is_none());
    board.cross = 0.;
    board.decks[1].playing = false;
    assert!(heard(&board, Some(&room), me).is_none());
    board.decks[1].playing = true;
    room.people[0].access = Access::Listener;
    assert!(heard(&board, Some(&room), me).is_none());
    room.people[0].access = Access::Moderator;
    assert_eq!(heard(&board, Some(&room), me), Some(1));
    room.people[0].connected = false;
    assert!(heard(&board, Some(&room), me).is_none());
    room.people[0].connected = true;
    board.decks[1].owner = Some(Actor::Dj(4));
    assert!(heard(&board, Some(&room), me).is_none());
    board.decks[1].owner = None;
    let row = room.decks[1].as_mut().unwrap();
    row.source = Actor::Dj(4);
    assert!(heard(&board, Some(&room), me).is_none());
    room.decks[1].as_mut().unwrap().source = me;
    board.decks[1].id = Id([9; 32]);
    assert!(heard(&board, Some(&room), me).is_none());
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

#[test]
fn alone_the_loudest_deck_on_master_counts_and_a_stopped_one_does_not() {
    let (mut board, _) = live();
    assert_eq!(heard(&board, None, Actor::Solo), Some(0));
    board.decks[0].playing = false;
    board.decks[1].fader = 1.;
    assert_eq!(heard(&board, None, Actor::Solo), Some(1));
    board.decks[1].playing = false;
    assert_eq!(heard(&board, None, Actor::Solo), None);
}

/// From the desk's own state to what Discord reads from the pipe.
#[cfg(windows)]
#[test]
fn discord_reads_the_track_everywhere_and_the_room_only_while_listed() -> Result<()> {
    use ipc::tests::{answer, fake_pipe, heard_by};
    let dir = tempfile::tempdir()?;
    let desk = Desk::open(
        dir.path().join("Data"),
        dir.path().into(),
        "auto-presence".into(),
        true,
    )?;
    let (board, room) = live();
    let id = board.decks[0].id;
    desk.lib.entries.write().insert(
        id,
        Entry {
            id,
            title: "Tune".into(),
            artist: "Duo".into(),
            key: String::new(),
            path: "tune.wav".into(),
            marks: Default::default(),
            has_grid: false,
            tagged: true,
            meta: Default::default(),
        },
    );
    let (mut server, mut client) = fake_pipe("rooms")?;
    let mut now = Instant::now();
    let mut before = None;
    let mut shows = |status: &Status, tracks| -> Result<Value> {
        let activity = desk.now_playing(&board, status, tracks).unwrap();
        now += Duration::from_secs(5);
        let (_, shown) = client.update("example", activity.clone(), now);
        assert_eq!(shown, before, "Settings waits for Discord's answer");
        before = Some(activity);
        let got = heard_by(&mut server)?.pop().unwrap();
        assert_eq!(got["cmd"], "SET_ACTIVITY");
        assert_eq!(got["args"]["pid"], std::process::id());
        answer(&mut server, &got)?;
        let mut activity = got["args"]["activity"].clone();
        let started = activity["timestamps"]["start"].take();
        assert!(
            started.as_u64().unwrap() > 1_700_000_000_000,
            "Milliseconds"
        );
        Ok(activity)
    };
    let start = json!({"start": null});
    let mut status = Status::default();
    assert_eq!(
        shows(&status, true)?,
        json!({"type": 0, "timestamps": start, "details": "Duo · Tune"})
    );
    assert_eq!(
        shows(&status, false)?,
        json!({"type": 0, "timestamps": start})
    );

    // A private room looks the same as being alone.
    let code = ["2222"; 5].join("-");
    status.role = Actor::Dj(3);
    status.online = true;
    status.invite = code.clone();
    status.group = Some(room);
    status.group.as_mut().unwrap().settings.listing = Some("Friends only".into());
    let private = shows(&status, true)?;
    assert_eq!(
        private,
        json!({"type": 0, "timestamps": start, "details": "Duo · Tune"})
    );

    status.group.as_mut().unwrap().settings.listed = "Listed".into();
    let listed = shows(&status, true)?;
    let public = selecta_room::stage::public_id(&code).unwrap();
    assert_eq!(
        listed,
        json!({
            "type": 0,
            "timestamps": start,
            "details": "DJing in Friends only",
            "state": "Duo · Tune",
            "buttons": [{
                "label": "Join room",
                "url": format!("https://selecta.basicbit.net/#listen={public}"),
            }],
        })
    );
    assert!(!listed.to_string().contains(&code));

    // A hidden title and a locked track stay hidden, also alone.
    let row = |s: &mut Status, masked| {
        s.group.as_mut().unwrap().decks[0]
            .as_mut()
            .unwrap()
            .card
            .masked = masked;
    };
    row(&mut status, true);
    assert_eq!(shows(&status, true)?.get("state"), None);
    row(&mut status, false);
    desk.dispatch(json!({"cmd": "privacy", "id": hex::encode(id.0), "private": true}))?;
    assert_eq!(desk.now_playing(&board, &status, true).unwrap().track, None);
    let alone = Status::default();
    assert_eq!(
        desk.now_playing(&board, &alone, true).unwrap(),
        Activity::default()
    );
    Ok(())
}
