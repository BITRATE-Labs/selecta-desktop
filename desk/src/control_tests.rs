//! Exercise the public desk commands against an in-memory, manually pumped session.
use super::*;
use std::cell::RefCell;

struct Memory;
impl preferences::Store for Memory {
    fn changed(&self, _: &preferences::Saved) {}
}

#[derive(Default)]
struct Host {
    noted: RefCell<Vec<Change>>,
    private: Option<Arc<Mutex<Status>>>,
}
impl Platform for Host {
    fn running(&self) -> bool {
        true
    }
    fn sample(&self, _: &Session, _: &mut Change) -> Result<()> {
        Ok(())
    }
    fn hot_cue(&self, _: usize, _: &Deck, _: usize, _: bool) -> Result<Option<Change>> {
        Ok(None)
    }
    fn jumps(&self) -> [[i16; 8]; 2] {
        JUMPS
    }
    fn private(&self, _: Id) -> bool {
        self.private.as_ref().is_some_and(|status| {
            assert!(
                status.try_lock().is_some(),
                "status held across a library check"
            );
            true
        })
    }
    fn noted(&self, change: &Change) {
        self.noted.borrow_mut().push(*change);
    }
}

fn ready() -> Core {
    let lib = Library::default();
    let mut live = Live::default();
    live.mix.board.decks[0] = Deck {
        id: Id([3; 32]),
        rev: 5,
        owner: Some(Actor::Solo),
        length: 480_000,
        ..Deck::default()
    };
    Core::new(
        lib.clone(),
        Session::polled(lib, live, Default::default()),
        Profile::new(Default::default(), Box::new(Memory)),
        vec![],
        vec![],
        String::new(),
    )
}

#[test]
fn only_the_current_owners_channel_gesture_follows_a_new_load() -> Result<()> {
    let core = ready();
    let host = Host::default();
    let deck = core.prepared(0)?;
    let old = Change::new(0, Op::Fader, 0.5);
    input::from(InputSource::Midi, || core.control(&host, old))?;
    core.control(
        &host,
        Change {
            next_beat: true,
            ..old
        },
    )?;
    assert!(core.control(&host, Change::new(0, Op::Play, 0.)).is_err());
    core.mode.lock().session()?.live.lock().mix.board.decks[0].owner = Some(Actor::Dj(1));
    core.control(&host, old)?;
    let notes = host.noted.borrow();
    assert_eq!(notes.len(), 3);
    assert_eq!(
        (notes[0].id, notes[0].rev, notes[0].input),
        (deck.id, deck.rev, InputSource::Midi)
    );
    assert_eq!((notes[1].rev, notes[2].rev), (old.rev, old.rev));
    Ok(())
}

#[test]
fn a_changed_dual_layer_releases_both_repeats_without_playing() -> Result<()> {
    let core = ready();
    let host = Host::default();
    let d = core.prepared(0)?;
    let change = Change::new(0, Op::Play, 0.).on(&d);
    let now = std::time::Instant::now();
    let repeat = Some(Repeat {
        change,
        next: now,
        until: now,
    });
    {
        let mut pads = core.pads.lock();
        pads.dual[0] = true;
        pads.links[0] = (d.id, d.rev);
        pads.repeats[0] = repeat;
        pads.repeats[2] = repeat;
    }
    assert!(core.control(&host, change).is_err());
    assert!(host.noted.borrow().is_empty());
    let pads = core.pads.lock();
    assert!(!pads.dual[0]);
    assert!(pads.repeats[0].is_none());
    assert!(pads.repeats[2].is_none());
    Ok(())
}

#[test]
fn a_pad_release_tracks_the_pressed_bank_but_never_a_new_deck() -> Result<()> {
    let core = ready();
    let host = Host::default();
    let d = core.prepared(0)?;
    let expected = Some((d.id, d.rev, Bank::Fx2, 1));
    core.bank(0, Bank::Fx2, 1)?;
    core.pad(&host, 0, 2, expected, true, false)?;
    core.bank(0, Bank::Sampler, 0)?;
    assert!(core.pad(&host, 0, 2, expected, true, false).is_err());
    core.pad(&host, 0, 2, expected, false, false)?;
    core.pad(&host, 0, 2, None, true, false)?;
    core.mode.lock().session()?.live.lock().mix.board.decks[0].rev += 1;
    assert!(core.pad(&host, 0, 2, expected, false, false).is_err());
    let notes = host.noted.borrow();
    assert_eq!(notes.len(), 2, "an empty sampler pad makes no sound");
    assert_eq!((notes[0].op, notes[0].value), (Op::PadFx, 27.));
    assert_eq!((notes[1].op, notes[1].value), (Op::PadFx, -27.));
    assert_eq!(core.pads.lock().flash[0], 35);
    Ok(())
}

#[test]
fn pad_actions_keep_page_offsets_and_beat_units_with_shift() -> Result<()> {
    let core = ready();
    let host = Host::default();
    for (bank, page, shift, op, value) in [
        (Bank::Jump, 0, true, Op::BeatJump, -64.),
        (Bank::Jump, 1, false, Op::BeatJump, 128.),
        (Bank::Loop, 0, false, Op::Loop, 32.),
        (Bank::Loop, 1, false, Op::Loop, 2.),
        (Bank::Loop, 1, true, Op::Loop, 0.),
        (Bank::Key, 1, false, Op::Transpose, 12.),
        (Bank::Key, 1, true, Op::Transpose, 0.),
        (Bank::Keyboard, 1, false, Op::Keyboard, 16.),
        (Bank::Sampler, 1, true, Op::Sample, -16.),
    ] {
        core.bank(0, bank, page)?;
        core.pad(&host, 0, 7, None, true, shift)?;
        let m = host.noted.borrow_mut().pop().unwrap();
        assert_eq!((m.op, m.value), (op, value), "{bank:?} page {page}");
    }
    Ok(())
}

#[test]
fn private_selection_checks_the_room_and_track_before_queueing() -> Result<()> {
    let core = ready();
    let mode = core.mode.lock();
    let s = mode.session()?;
    s.status.lock().group = Some(Default::default());
    let host = Host {
        private: Some(s.status.clone()),
        ..Host::default()
    };
    let row = Entry {
        id: Id([8; 32]),
        marks: Marks {
            bpm: 138.,
            grid: 123.,
            ..Marks::default()
        },
        has_grid: true,
        tagged: true,
        path: "measured.wav".into(),
        title: "Measured".into(),
        artist: String::new(),
        key: String::new(),
        meta: Default::default(),
    };
    let (id, measured) = (row.id, row.marks);
    core.lib.entries.write().insert(id, row);
    let m = Change::select(
        1,
        id,
        Marks {
            cue: 321.,
            ..Marks::default()
        },
        0,
    );
    assert!(core.submit_control(&host, s, m, None).is_err());
    assert!(
        core.submit_control(&host, s, m, Some(("", Id::default())))
            .is_err()
    );
    assert!(
        core.submit_control(&host, s, m, Some(("stale", id)))
            .is_err()
    );
    assert!(host.noted.borrow().is_empty());
    core.submit_control(&host, s, m, Some(("", id)))?;
    let load = host.noted.borrow()[0];
    assert_eq!(
        load.marks,
        Some(Marks {
            cue: 321.,
            ..measured
        })
    );
    assert_eq!(load.has_grid, Some(true));
    assert!(!load.no_tempo);
    Ok(())
}

#[test]
fn a_phrase_edit_needs_the_current_revision_and_supplier() -> Result<()> {
    let core = ready();
    let d = core.prepared(0)?;
    let mut edit = json!({"cmd":"cues","side":0,"id":d.id,"phrases":[]});
    assert!(core.regrid(&edit).is_err());
    edit["rev"] = json!(d.rev);
    assert_eq!(core.regrid(&edit)?.marks, d.marks);
    let status = core.mode.lock().session()?.status.clone();
    status.lock().role = Actor::Dj(1);
    core.mode.lock().session()?.live.lock().mix.board.decks[0].owner = Some(Actor::Dj(1));
    assert_eq!(
        core.regrid(&edit).err().unwrap().to_string(),
        "Only the track supplier can edit phrase markers"
    );
    Ok(())
}
