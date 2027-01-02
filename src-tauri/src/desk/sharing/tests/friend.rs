//! A track from a friend's Vault in a room where that friend isn't.
use super::*;
use selecta_room::stage::Lead;

const SIDE: usize = 1;

fn until(what: &str, ok: impl Fn() -> bool) -> Result<()> {
    let start = Instant::now();
    while !ok() {
        ensure!(start.elapsed().as_secs() < 30, "Timed out at {what}");
        thread::sleep(Duration::from_millis(20));
    }
    Ok(())
}
fn deck(desk: &Desk) -> Deck {
    let mode = desk.mode.lock();
    mode.session().unwrap().live.lock().mix.board.decks[SIDE]
}
/// This desk has every page, and they sound like the file.
fn whole(desk: &Desk, id: Id) -> bool {
    let mode = desk.mode.lock();
    let live = mode.session().unwrap().live.lock();
    live.mix.clips[SIDE].as_ref().is_some_and(|clip| {
        clip.id == id
            && (0..clip.frames().div_ceil(PAGE))
                .all(|i| clip.page(i).is_some_and(|p| p[p.len() / 2] != [0.; 2]))
    })
}
fn online(desk: &Desk) -> bool {
    let mode = desk.mode.lock();
    mode.session().unwrap().status.lock().online
}
fn advances(desk: &Desk) -> Result<()> {
    let from = deck(desk).pos;
    until("sound that goes on", || {
        let d = deck(desk);
        d.playing && d.pos > from + 24_000.
    })
}

struct Room {
    root: tempfile::TempDir,
    host: Arc<Desk>,
    dj: Arc<Desk>,
    third: Arc<Desk>,
}
impl Room {
    fn open() -> Result<Self> {
        let root = tempfile::tempdir()?;
        let desk = |name: &str| -> Result<Arc<Desk>> {
            let home = root.path().join(name);
            fs::create_dir_all(&home)?;
            Desk::new(home, root.path().into(), "sharing".into())
        };
        let (host, dj, third) = (desk("host")?, desk("dj")?, desk("third")?);
        enter(&host, "Host", &relay()?)?;
        let invite = host.mode.lock().session()?.status.lock().invite.clone();
        enter(&dj, "DJ", &invite)?;
        enter(&third, "Third", &invite)?;
        Ok(Self {
            root,
            host,
            dj,
            third,
        })
    }
    /// What the desk does once the download is here.
    fn fetch(&self) -> Result<Id> {
        let path = self.root.path().join("friend.wav");
        let mut wav = b"RIFF".to_vec();
        let bytes = RATE * 8 * 4;
        wav.extend((36 + bytes).to_le_bytes());
        wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x02\0");
        wav.extend(RATE.to_le_bytes());
        wav.extend((RATE * 4).to_le_bytes());
        wav.extend(b"\x04\0\x10\0data");
        wav.extend(bytes.to_le_bytes());
        for i in 0..RATE * 8 {
            let v = 2000 + (i.wrapping_mul(2_654_435_761) >> 20) as i16;
            wav.extend(v.to_le_bytes().repeat(2));
        }
        fs::write(&path, wav)?;
        let row = self.dj.hold_borrowed(
            SIDE,
            &path,
            &json!({"title":"Row title","artist":"Row artist","args":{}}),
        )?;
        fs::remove_file(path)?;
        field(&row, "id")
    }
    fn load(&self) -> Result<Id> {
        let id = self.fetch()?;
        let marks = self.dj.lib.loadable(id)?.marks;
        let change = Change::select(SIDE, id, marks, 0);
        self.dj.dispatch(json!({"cmd":"control","change":change}))?;
        until("the load on every desk", || {
            [&self.host, &self.dj, &self.third]
                .iter()
                .all(|desk| deck(desk).ready() && whole(desk, id))
        })?;
        Ok(id)
    }
    fn play(&self) -> Result<()> {
        let mut play = Change::new(SIDE, Op::Loop, 4.).on(&deck(&self.dj));
        play.op = Op::Play;
        play.value = 0.;
        self.dj.dispatch(json!({"cmd":"control","change":play}))?;
        advances(&self.host)
    }
    fn rewind(&self) -> Result<()> {
        let seek = Change::new(SIDE, Op::Seek, 0.).on(&deck(&self.dj));
        self.dj.dispatch(json!({"cmd":"control","change":seek}))?;
        Ok(())
    }
}

/// The DJ calls a memory cue on the paused track, then the start it came with.
fn a_memory_cue_is_cue_for_everyone(room: &Room) -> Result<()> {
    let start = deck(&room.dj).marks.cue;
    let cues = |action: &str, forward: bool| {
        let d = deck(&room.dj);
        room.dj
            .dispatch(json!({"cmd":"cues","action":action,"side":SIDE,
            "id":d.id,"rev":d.rev,"forward":forward}))
    };
    let seek = |to: f64| -> Result<()> {
        let seek = Change::new(SIDE, Op::Seek, to).on(&deck(&room.dj));
        room.dj.dispatch(json!({"cmd":"control","change":seek}))?;
        until("the place", || deck(&room.dj).pos == to)
    };
    let called = |ok: &dyn Fn(f64) -> bool| {
        until("the same Cue on every desk", || {
            [&room.host, &room.dj, &room.third].iter().all(|desk| {
                let d = deck(desk);
                d.pos == d.marks.cue && ok(d.pos)
            })
        })
    };
    seek(4. * HZ)?;
    cues("memory", false)?;
    seek(7. * HZ)?;
    cues("adjacent", false)?;
    called(&|at| at != start && (at - 4. * HZ).abs() < HZ)?;
    seek(start + 2. * HZ)?;
    cues("adjacent", false)?;
    called(&|at| at == start)
}

#[test]
#[ignore = "real loopback room with paced output"]
fn a_friends_track_plays_for_everyone_and_nobody_can_keep_it() -> Result<()> {
    let room = Room::open()?;
    let id = room.load()?;
    // The room shows the names of the DJ's row, as for any track.
    {
        let mode = room.host.mode.lock();
        let status = mode.session()?.status.lock();
        let card = &status.group.as_ref().unwrap().decks[SIDE]
            .as_ref()
            .unwrap()
            .card;
        assert_eq!((&*card.title, &*card.artist), ("Row title", "Row artist"));
        assert!(!card.masked && card.frames == RATE as usize * 8);
    }
    room.play()?;
    // It is no track of anyone's, so there is nothing to list, download or keep.
    for desk in [&room.host, &room.dj, &room.third] {
        assert!(desk.lib.lookup(id).is_err() && desk.lib.list().is_empty());
        assert!(catalogue::entry(desk, id).is_none() && audio::read(desk, id, 0).is_err());
        assert!(!desk.collection().to_string().contains(&id.to_string()));
        assert!(!desk.root.join("Downloads").exists());
    }

    // Access that ends now stops the next load. This one plays on.
    room.dj.lib.discard_borrowed(id);
    room.rewind()?;
    advances(&room.third)?;

    // The DJ loses the room for a moment. The deck goes on, and so do loads.
    room.dj.mode.lock().session()?.interrupt();
    until("the lost link", || !online(&room.dj))?;
    until("the way back", || online(&room.dj))?;
    room.rewind()?;
    advances(&room.dj)?;
    advances(&room.host)?;
    let mut pause = Change::new(SIDE, Op::Pause, 0.).on(&deck(&room.dj));
    pause.value = 0.;
    room.dj.dispatch(json!({"cmd":"control","change":pause}))?;
    until("the pause", || !deck(&room.dj).playing)?;
    a_memory_cue_is_cue_for_everyone(&room)?;
    let next = room.load()?;
    assert_ne!(next, id);
    // Nothing holds the first one any more.
    until("the end of the first track", || {
        room.dj.lib.discard_borrowed(id);
        room.dj.lib.loadable(id).is_err()
    })
}

#[test]
#[ignore = "real loopback room with paced output"]
fn a_friends_track_outlives_the_clock_and_the_dj_who_brought_it() -> Result<()> {
    let room = Room::open()?;
    let id = room.load()?;
    room.play()?;
    // The clock moves to somebody who only heard the track.
    let role = room.third.mode.lock().session()?.status.lock().role;
    room.host
        .mode
        .lock()
        .session()?
        .lead(Lead::Offer { target: role })?;
    let proposal = |desk: &Desk| {
        let mode = desk.mode.lock();
        let status = mode.session().unwrap().status.lock();
        status.group.as_ref().and_then(|g| g.timing.proposal)
    };
    until("the offer", || proposal(&room.third).is_some())?;
    let offer = proposal(&room.third).unwrap().id;
    room.third
        .mode
        .lock()
        .session()?
        .lead(Lead::Accept { id: offer })?;
    until("the new clock", || {
        let mode = room.dj.mode.lock();
        let status = mode.session().unwrap().status.lock();
        status.group.as_ref().and_then(|g| g.timing.leader) == Some(role)
    })?;
    room.rewind()?;
    advances(&room.host)?;

    // The DJ who loaded it goes home while it plays.
    let away = Session::solo(room.dj.lib.clone(), Default::default());
    *room.dj.mode.lock() = Mode::Active(away);
    for desk in [&room.host, &room.third] {
        advances(desk)?;
        assert!(whole(desk, id));
    }
    // It is gone with them.
    room.dj.lib.discard_borrowed(id);
    assert!(room.dj.lib.loadable(id).is_err());
    Ok(())
}
