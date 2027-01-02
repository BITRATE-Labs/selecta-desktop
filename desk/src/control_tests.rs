//! Exercise the public desk commands against an in-memory, manually pumped session.
use super::*;
use std::{
    cell::RefCell,
    time::{Duration, Instant},
};

struct Memory;
impl preferences::Store for Memory {
    fn changed(&self, _: &preferences::Saved) {}
}

#[derive(Default)]
struct Host {
    noted: RefCell<Vec<Change>>,
    private: Option<Arc<Mutex<Status>>>,
    fader: Option<usize>,
    line: Option<usize>,
}
impl Platform for Host {
    fn has_channel_fader(&self, side: usize) -> bool {
        self.fader == Some(side)
    }
    fn line(&self, side: usize) -> bool {
        self.line == Some(side)
    }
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
fn waveform_uses_full_room_detail_without_replacing_the_playing_clip() -> Result<()> {
    let core = ready();
    let id = Id([3; 32]);
    let n = 480;
    let partial = Arc::new(Clip::paged(id, n, vec![[1; 4]])?);
    let full = Arc::new(Clip::paged(id, n, vec![[1; 4]])?);
    {
        let mode = core.mode.lock();
        let session = mode.session()?;
        session.live.lock().mix.clips[0] = Some(partial.clone());
        let mut status = session.status.lock();
        let group = status.group.get_or_insert_default();
        group.clips.insert(id, full.clone());
    }
    assert_eq!(core.waveform(id)?, partial.wave());
    full.publish(0, vec![[0.25, -0.1]; n].into())?;
    full.measure(0);
    assert!(full.picture().whole);
    assert_eq!(core.waveform(id)?, full.wave());
    assert!(Arc::ptr_eq(&core.clip(id).unwrap(), &partial));
    Ok(())
}

#[test]
fn a_room_copy_can_extend_a_partial_picture_without_losing_playhead_audio() -> Result<()> {
    let core = ready();
    let id = Id([3; 32]);
    let clip = || Clip::paged(id, 5 * PAGE, vec![[1; 4]]).map(Arc::new);
    let playing = clip()?;
    let other = clip()?;
    {
        let mode = core.mode.lock();
        let mut live = mode.session()?.live.lock();
        live.mix.clips[0] = Some(playing.clone());
        live.mix.clips[1] = Some(other.clone());
    }
    for page in [0, 1, 2] {
        other.publish(page, vec![[0.25, -0.1]; PAGE].into())?;
        other.measure(page);
    }
    assert!(!other.picture().whole);
    assert!(core.waveform(id)? == other.wave());
    for page in [3, 4] {
        playing.publish(page, vec![[0.25, -0.1]; PAGE].into())?;
        playing.measure(page);
    }
    assert!(core.waveform(id)? == playing.wave());
    Ok(())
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
fn a_practice_start_cannot_survive_a_mode_or_preference_change() -> Result<()> {
    let core = ready();
    let host = Host::default();
    let mut play = Change::new(0, Op::Play, 0.).on(&core.prepared(0)?);
    play.play_if_idle = true;
    assert!(!core.preferences.practice_start(), "off until chosen");
    core.preferences
        .change(preferences::Choice::SmartLoad, true);
    core.preferences
        .request(&json!({"set":{"load.practicePlay":true}}))?;
    assert!(core.preferences.practice_start());
    core.preferences
        .request(&json!({"set":{"record.performance":true}}))?;
    core.control(&host, play)?;
    assert!(host.noted.borrow().is_empty());
    core.preferences
        .request(&json!({"set":{"record.performance":false,"load.practicePlay":false}}))?;
    core.control(&host, play)?;
    assert!(host.noted.borrow().is_empty());
    core.preferences
        .request(&json!({"set":{"load.practicePlay":true}}))?;
    core.control(&host, play)?;
    assert_eq!(host.noted.borrow().len(), 1);
    // Alone in a room it works too. Until the first roster, another DJ may be here.
    {
        let mode = core.mode.lock();
        let s = mode.session()?;
        s.status.lock().role = Actor::Dj(1);
        s.live.lock().mix.board.decks[0].owner = Some(Actor::Dj(1));
    }
    core.control(&host, play)?;
    assert_eq!(host.noted.borrow().len(), 1);
    core.mode.lock().session()?.status.lock().group = Some(Default::default());
    core.control(&host, play)?;
    assert_eq!(host.noted.borrow().len(), 2);
    core.preferences
        .request(&json!({"set":{"record.performance":true}}))?;
    core.control(&host, play)?;
    assert_eq!(host.noted.borrow().len(), 2);
    Ok(())
}

/// The desk decides, whatever asks for the load or the start.
#[test]
fn raise_fader_follows_the_setting_the_controller_and_the_headphones_of_its_own_deck() -> Result<()>
{
    type Case = (&'static str, bool, fn(&Core, &mut Host));
    let cases: [Case; 9] = [
        ("on", true, |_, _| ()),
        ("off", false, |core, _| {
            core.preferences
                .change(preferences::Choice::SoloFader, false)
        }),
        ("fader of this deck on a controller", false, |_, h| {
            h.fader = Some(0)
        }),
        ("fader of another deck on a controller", true, |_, h| {
            h.fader = Some(1)
        }),
        ("a line input", false, |_, h| h.line = Some(2)),
        ("this deck in the headphones", false, |core, _| cue(core, 0)),
        ("another deck in the headphones", true, |core, _| {
            cue(core, 1)
        }),
        ("own deck in a room", true, |core, _| {
            in_room(core, Actor::Dj(1))
        }),
        ("another DJ's deck in a room", false, |core, _| {
            in_room(core, Actor::Dj(2))
        }),
    ];
    fn cue(core: &Core, side: usize) {
        core.mode
            .lock()
            .session()
            .unwrap()
            .live
            .lock()
            .mix
            .phones
            .cue[side] = true;
    }
    fn in_room(core: &Core, owner: Actor) {
        let mode = core.mode.lock();
        let s = mode.session().unwrap();
        s.status.lock().role = Actor::Dj(1);
        s.live.lock().mix.board.decks[0].owner = Some(owner);
    }
    let hot = |m: Change| Change { hot_cue: true, ..m };
    for (name, allowed, prepare) in cases {
        let core = ready();
        assert!(!core.preferences.get().solo_fader, "off until chosen");
        core.preferences
            .change(preferences::Choice::SoloFader, true);
        let mut host = Host::default();
        prepare(&core, &mut host);
        let d = core.mode.lock().session()?.live.lock().mix.board.decks[0];
        let play = Change::new(0, Op::Play, 0.).on(&d);
        let seek = Change::new(0, Op::Seek, 0.).on(&d);
        for source in [
            InputSource::Mouse,
            InputSource::Keyboard,
            InputSource::Midi,
            InputSource::Unknown,
        ] {
            for (m, lifts) in [(play, true), (hot(seek), true), (seek, false)] {
                host.noted.borrow_mut().clear();
                // What the caller asked for doesn't matter.
                let m = Change {
                    solo_fader: !allowed,
                    ..m
                };
                input::from(source, || core.control(&host, m))?;
                assert_eq!(
                    host.noted.borrow()[0].solo_fader,
                    allowed && lifts,
                    "{name} {source:?} {:?}",
                    m.op
                );
            }
        }
    }
    Ok(())
}

#[test]
fn a_load_opens_only_the_first_track_of_a_solo_desk() -> Result<()> {
    let host = Host::default();
    let load = Change::select(1, Id([4; 32]), Marks::default(), 1);
    for (name, role, other, allowed) in [
        ("empty decks", Actor::Solo, None, true),
        ("a closed track", Actor::Solo, Some(0.), true),
        ("an open track", Actor::Solo, Some(0.4), false),
        ("a room", Actor::Dj(1), None, false),
    ] {
        let core = ready();
        core.preferences
            .change(preferences::Choice::SoloFader, true);
        let mode = core.mode.lock();
        let s = mode.session()?;
        s.status.lock().role = role;
        let loaded = s.planned().decks[0];
        s.live.lock().mix.board.decks[0] =
            other.map_or_else(Deck::default, |fader| Deck { fader, ..loaded });
        assert_eq!(core.allow_fader_lift(&host, s, &load), allowed, "{name}");
        let replace = Change {
            replace_before: Some(0),
            ..load
        };
        assert!(!core.allow_fader_lift(&host, s, &replace), "{name}");
    }
    Ok(())
}

#[test]
fn an_eject_skips_the_question_until_another_dj_is_here() -> Result<()> {
    use selecta_room::stage::{Access, Person};
    let me = Actor::Dj(1);
    let person = |role, access| Person {
        role,
        access,
        ..Person::default()
    };
    let alone = vec![person(me, Access::Owner)];
    let with = |role, access| [alone.clone(), vec![person(role, access)]].concat();
    // Who is here, whether that is another DJ, whether it is anybody.
    for (people, djs, anybody) in [
        (vec![], false, true),
        (alone.clone(), false, false),
        (with(Actor::Dj(2), Access::Listener), false, true),
        (with(Actor::Dj(2), Access::Member), true, true),
    ] {
        let core = ready();
        let host = Host::default();
        {
            let mode = core.mode.lock();
            let s = mode.session()?;
            {
                let deck = &mut s.live.lock().mix.board.decks[0];
                deck.playing = true;
                deck.owner = Some(me);
            }
            let mut status = s.status.lock();
            status.role = me;
            status.group.get_or_insert_default().people = people;
            assert_eq!((status.with_djs(), status.with_people()), (djs, anybody));
        }
        let eject = Change::new(0, Op::Unload, 1.).on(&core.prepared(0)?);
        let refused = |core: &Core| {
            core.control(&host, eject)
                .err()
                .is_some_and(|e| e.to_string().contains("Pause this deck"))
        };
        assert!(refused(&core), "the DJ did not choose this");
        core.preferences
            .change(preferences::Choice::LiveEject, true);
        assert_eq!(refused(&core), djs);
    }
    Ok(())
}

#[test]
fn play_all_only_submits_paused_edits_owned_by_the_dj() -> Result<()> {
    let core = ready();
    let host = Host::default();
    let d = core.prepared(0)?;
    {
        let mode = core.mode.lock();
        let s = mode.session()?;
        let mut live = s.live.lock();
        let b = &mut live.mix.board;
        b.decks[1] = Deck {
            owner: Some(Actor::Dj(1)),
            ..d
        };
        b.decks[2] = Deck { playing: true, ..d };
        b.decks[3] = Deck { offered: true, ..d };
        b.decks[4] = Deck {
            rev: d.rev + 1,
            ..d
        };
        b.decks[5] = Deck { length: 0, ..d };
        b.decks[6] = Deck { owner: None, ..d };
    }
    let keys: Vec<_> = (0..DECKS).map(|i| (i, d.id, d.rev)).collect();
    input::from(InputSource::Keyboard, || {
        core.play_all(&host, &json!({"decks":keys}))
    })?;
    let notes = host.noted.borrow();
    assert_eq!(notes.len(), 1);
    assert_eq!(
        (notes[0].side, notes[0].op, notes[0].input),
        (0, Op::Play, InputSource::Keyboard)
    );
    assert!(!notes[0].solo_fader);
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
fn separate_pads_leave_controller_bank_and_held_effects_alone() -> Result<()> {
    let core = ready();
    let host = Host::default();
    let d = core.prepared(0)?;
    core.bank(0, Bank::Fx2, 1)?;
    core.pad(&host, 0, 2, None, true, false)?;
    let mut tap = json!({"side":0,"id":d.id,"rev":d.rev,"bank":"jump","page":1,"slot":7});
    assert!(core.pad_gesture(&host, &tap).is_err());
    tap["shortcut"] = json!(true);
    core.pad_gesture(&host, &tap)?;
    for (key, value) in [
        ("slot", json!(8)),
        ("side", json!(DECKS)),
        ("rev", json!(d.rev + 1)),
        ("bank", json!("fx")),
        ("page", json!(2)),
        ("down", json!(false)),
    ] {
        let mut bad = tap.clone();
        bad[key] = value;
        assert!(core.pad_gesture(&host, &bad).is_err(), "{key}");
    }
    core.pad(&host, 0, 2, None, false, false)?;
    let p = core.pads.lock();
    assert_eq!((p.banks[0], p.pages[0], p.flash[0]), (Bank::Fx2, 1, 19));
    let notes = host.noted.borrow();
    assert_eq!(notes.len(), 3);
    assert_eq!((notes[0].op, notes[0].value), (Op::PadFx, 27.));
    assert_eq!((notes[1].op, notes[1].value), (Op::BeatJump, 128.));
    assert_eq!((notes[2].op, notes[2].value), (Op::PadFx, -27.));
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
    let approve = |invite, id| {
        Some(ShareOnce {
            invite,
            id,
            show_title: false,
        })
    };
    assert!(core.submit_control(&host, s, m, None).is_err());
    assert!(
        core.submit_control(&host, s, m, approve("", Id::default()))
            .is_err()
    );
    assert!(
        core.submit_control(&host, s, m, approve("stale", id))
            .is_err()
    );
    assert!(host.noted.borrow().is_empty());
    core.submit_control(&host, s, m, approve("", id))?;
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

#[test]
fn the_display_hears_of_a_planned_stop_before_it_happens() -> Result<()> {
    let core = ready();
    {
        let mode = core.mode.lock();
        let clip = Clip::new(Id([3; 32]), vec![[0.1; 2]; 480_000]);
        mode.session()?.live.lock().mix.clips[0] = Some(Arc::new(clip));
    }
    let stops = || {
        let head = json!(core.motion().unwrap())["decks"][0].clone();
        (head["speed"] != 0., head["stops"].as_u64())
    };
    let render = |blocks: usize| {
        let mode = core.mode.lock();
        for _ in 0..blocks {
            mode.session().unwrap().pump();
            let mut out = [Output::default(); 480];
            mode.session().unwrap().live.lock().render(&mut out);
        }
    };
    let press = |op, next_beat| {
        let mode = core.mode.lock();
        let s = mode.session()?;
        let mut m = s.change(0, op, 0.);
        m.next_beat = next_beat;
        s.request(m)?;
        s.pump();
        anyhow::Ok(())
    };
    press(Op::Play, false)?;
    render(3);
    assert_eq!(stops(), (true, None));
    // The next beat at 120 BPM, seen from the third block.
    press(Op::Pause, true)?;
    assert_eq!(stops(), (true, Some(24_000 - 3 * 480)));
    render(4);
    assert_eq!(stops(), (true, Some(24_000 - 7 * 480)));
    render(50);
    assert_eq!(stops(), (false, None));
    Ok(())
}

#[test]
fn the_display_outwaits_a_block_of_mixing_but_no_longer() {
    let core = ready();
    let mode = core.mode.lock();
    let live = mode.session().unwrap().live.clone();
    drop(mode);
    let mixing = live.lock();
    assert!(core.motion().is_none(), "Never waits for a stuck mixer");
    std::thread::scope(|scope| {
        let asked = scope.spawn(|| (0..1000).any(|_| core.motion().is_some()));
        std::thread::sleep(std::time::Duration::from_millis(5));
        drop(mixing);
        assert!(asked.join().unwrap());
    });
}

/// Mouse, menu, keys and controllers all take the smooth way back.
#[test]
fn every_tempo_reset_glides_and_a_released_lock_does_not() -> Result<()> {
    let core = ready();
    let host = Host::default();
    let deck = core.prepared(0)?;
    for (op, value, sent) in [
        (Op::ResetPitch, 0., TEMPO_RESET),
        (Op::TempoLock, 1., TEMPO_RESET),
        (Op::TempoLock, 0., 0.),
    ] {
        core.control(&host, Change::new(0, op, value).on(&deck))?;
        assert_eq!(host.noted.borrow().last().unwrap().value, sent);
    }
    Ok(())
}

/// Deck 1 plays at 128 BPM. Deck 2 is stopped at a cue on its first beat.
fn beside_a_playing_deck(sync: bool) -> Result<Core> {
    let core = ready();
    {
        let mode = core.mode.lock();
        let mut live = mode.session()?.live.lock();
        let b = &mut live.mix.board;
        let marks = |grid| Marks {
            bpm: 128.,
            grid,
            cue: grid,
            ..Default::default()
        };
        b.decks[0].marks = marks(0.);
        b.decks[0].has_grid = Some(true);
        b.decks[0].playing = true;
        b.decks[0].pos = 92_000.;
        b.tempo_master = Some(0);
        b.decks[1] = Deck {
            id: Id([4; 32]),
            rev: 2,
            marks: marks(50_000.),
            pos: 50_000.,
            has_grid: Some(true),
            sync,
            leader: 0,
            ..b.decks[0]
        };
        b.decks[1].playing = false;
        for i in 0..2 {
            let clip = Clip::new(live.mix.board.decks[i].id, vec![[0.1; 2]; 480_000]);
            live.mix.clips[i] = Some(Arc::new(clip));
        }
    }
    Ok(core)
}
/// The next beat of deck 2 against the one of deck 1, in frames.
fn apart(core: &Core) -> f64 {
    let b = core.mode.lock().session().unwrap().planned();
    assert!(b.decks[1].playing);
    let step = beat(128.);
    let x = (b.decks[1].pos - b.decks[1].marks.grid - b.decks[0].pos) / step;
    (x - x.round()) * step
}

#[test]
fn every_hand_start_meets_the_beat_unless_sync_and_quantize_are_off() -> Result<()> {
    for (sync, quantize) in [(false, true), (true, true), (true, false), (false, false)] {
        for hot in [false, true] {
            for source in [
                InputSource::Mouse,
                InputSource::Keyboard,
                InputSource::Midi,
                InputSource::Unknown,
            ] {
                let core = beside_a_playing_deck(sync)?;
                let host = Host::default();
                assert!(core.pads.lock().quant[1], "On until turned off");
                core.quantize(1, quantize);
                let mut m = Change::new(1, Op::Play, 0.).on(&core.prepared(1)?);
                if hot {
                    (m.op, m.value, m.hot_cue) = (Op::Seek, 50_000., true);
                }
                input::from(source, || core.control(&host, m))?;
                core.mode.lock().session()?.pump();
                // An assistant starts exactly where it says.
                let meets = sync || quantize && source != InputSource::Unknown;
                let off = if meets { 0. } else { -2_000. };
                assert!(
                    (apart(&core) - off).abs() < 1.,
                    "{sync} {quantize} {hot} {source:?}: {}",
                    apart(&core)
                );
                let b = core.mode.lock().session()?.planned();
                assert!(b.decks[1].sync == sync && !b.decks[1].loose);
                assert_eq!(host.noted.borrow().len(), 1);
            }
        }
    }
    Ok(())
}

/// With its fader down the other deck gives its clock to the one that starts.
#[test]
fn a_start_with_quantize_meets_the_beat_of_a_deck_nobody_hears() -> Result<()> {
    for sync in [false, true] {
        for hot in [false, true] {
            let core = beside_a_playing_deck(sync)?;
            {
                let mode = core.mode.lock();
                let b = &mut mode.session()?.live.lock().mix.board;
                b.decks[0].fader = 0.;
            }
            let (op, at) = if hot {
                (Op::Seek, 50_000.)
            } else {
                (Op::Play, 0.)
            };
            hand(&core, op, at, hot)?;
            step(&core, 5)?;
            assert!(apart(&core).abs() < 1., "{sync} {hot}: {}", apart(&core));
        }
    }
    Ok(())
}

/// Both decks play on their own, 2000 frames apart.
fn two_playing_decks() -> Result<Core> {
    let core = beside_a_playing_deck(false)?;
    {
        let mode = core.mode.lock();
        let b = &mut mode.session()?.live.lock().mix.board;
        b.decks[1].playing = true;
        b.decks[1].starts = 1;
    }
    Ok(core)
}

#[test]
fn a_hot_cue_on_a_playing_deck_keeps_its_beat_with_quantize() -> Result<()> {
    for (quantize, source) in [
        (true, InputSource::Mouse),
        (true, InputSource::Midi),
        (true, InputSource::Unknown),
        (false, InputSource::Mouse),
    ] {
        for end in [None, Some(194_000)] {
            let core = two_playing_decks()?;
            core.quantize(1, quantize);
            let mut m = Change::new(1, Op::Seek, 104_000.).on(&core.prepared(1)?);
            m.hot_cue = true;
            if end.is_some() {
                (m.op, m.loop_end) = (Op::CueLoop, end);
            }
            input::from(source, || core.control(&Host::default(), m))?;
            step(&core, 1)?;
            let d = core.mode.lock().session()?.live.lock().mix.board.decks[1];
            if quantize && source != InputSource::Unknown {
                // The loop waits for the beat it starts on.
                assert_eq!(d.loop_out, 0.);
                step(&core, 60)?;
                let d = core.mode.lock().session()?.live.lock().mix.board.decks[1];
                assert!((apart(&core) + 2000.).abs() < 1., "{}", apart(&core));
                assert!(d.starts == 1 && !d.sync && d.loop_out == end.unwrap_or(0) as f64);
            } else {
                assert_eq!(d.pos, 104_480.);
            }
        }
    }
    Ok(())
}

#[test]
fn a_fader_does_not_wait_for_the_beat_of_a_loop() -> Result<()> {
    let core = two_playing_decks()?;
    let mut m = Change::new(1, Op::CueLoop, 96_000.).on(&core.prepared(1)?);
    (m.hot_cue, m.loop_end) = (true, Some(141_000));
    input::from(InputSource::Mouse, || core.control(&Host::default(), m))?;
    step(&core, 1)?;
    hand(&core, Op::Fader, 0.25, false)?;
    hand(&core, Op::Low, 0.5, false)?;
    let board = || -> Result<Board> { Ok(core.mode.lock().session()?.live.lock().mix.board) };
    step(&core, 1)?;
    let d = board()?.decks[1];
    assert!(!d.looping(), "still waits");
    assert_eq!((d.fader, d.low), (0.25, 0.5));
    step(&core, 60)?;
    let d = board()?.decks[1];
    assert!(d.looping() && d.fader == 0.25, "the loop still comes");
    assert!((apart(&core) + 2000.).abs() < 1., "{}", apart(&core));
    Ok(())
}

/// Deck 2 plays and waits for the beat of a saved loop.
fn a_waiting_loop(sync: bool) -> Result<Core> {
    let core = two_playing_decks()?;
    {
        let mode = core.mode.lock();
        mode.session()?.live.lock().mix.board.decks[1].sync = sync;
    }
    press_loop(&core, 1, 96_000.)?;
    step(&core, 1)?;
    assert!(!sounding(&core)?.decks[1].looping(), "it waits");
    Ok(core)
}
fn press_loop(core: &Core, side: usize, at: f64) -> Result<()> {
    let mut m = Change::new(side, Op::CueLoop, at).on(&core.prepared(side)?);
    (m.hot_cue, m.loop_end) = (true, Some(at as u64 + 45_000));
    input::from(InputSource::Mouse, || core.control(&Host::default(), m))
}
fn sounding(core: &Core) -> Result<Board> {
    Ok(core.mode.lock().session()?.live.lock().mix.board)
}

#[test]
fn the_other_deck_does_not_wait_for_the_beat_of_a_loop() -> Result<()> {
    type Happened = fn(&Deck, &Deck) -> bool;
    let moves: [(Op, f64, bool, Happened); 9] = [
        (Op::Pause, 0., false, |_, d| !d.playing),
        (Op::CueOn, 0., false, |_, d| !d.playing && d.pos == 0.),
        (Op::Wheel, 200., false, |_, d| d.jog.frames > 0),
        (Op::Touch, 1., false, |_, d| d.jog.touch),
        (Op::Pitch, 3., false, |_, d| d.pitch == 3.),
        (Op::Seek, 200_000., true, |_, d| d.pos > 170_000.),
        (Op::Seek, 200_000., false, |_, d| d.pos == 200_480.),
        (Op::BeatJump, 4., false, |was, d| d.pos > was.pos + 80_000.),
        (Op::Parts, 1., false, |_, d| d.parts == 1),
    ];
    for (op, value, hot_cue, happened) in moves {
        let core = a_waiting_loop(false)?;
        let was = sounding(&core)?;
        let m = Change {
            hot_cue,
            ..Change::new(0, op, value).on(&core.prepared(0)?)
        };
        input::from(InputSource::Mouse, || core.control(&Host::default(), m))?;
        step(&core, 1)?;
        let b = sounding(&core)?;
        assert!(happened(&was.decks[0], &b.decks[0]), "{op:?} waited");
        assert!(!b.decks[1].looping(), "{op:?}");
        step(&core, 60)?;
        // The loop comes on its first frame, on the beat of its deck.
        let d = sounding(&core)?.decks[1];
        assert!(d.looping(), "{op:?}");
        let went = was.decks[1].pos + 61. * 480.;
        let beats = (d.pos - went) / beat(128.);
        assert!((beats - beats.round()).abs() < 1e-3, "{op:?} {beats}");
    }
    // A loop on the other deck keeps its own beat too.
    let core = a_waiting_loop(false)?;
    let was = sounding(&core)?;
    press_loop(&core, 0, 90_000.)?;
    step(&core, 60)?;
    let b = sounding(&core)?;
    for (d, was) in b.decks.iter().zip(was.decks).take(2) {
        let beats = (d.pos - was.pos - 60. * 480.) / beat(128.);
        assert!(d.looping() && (beats - beats.round()).abs() < 1e-3);
    }
    Ok(())
}

/// As the clock of a room does.
#[test]
fn a_deck_stopped_or_sent_elsewhere_gets_no_late_loop() -> Result<()> {
    for sync in [false, true] {
        for (op, value, hot) in [
            (Op::Pause, 0., false),
            (Op::CueOn, 0., false),
            (Op::ReturnCue, 0., false),
            (Op::Seek, 200_000., false),
            (Op::Seek, 200_000., true),
        ] {
            let core = a_waiting_loop(sync)?;
            hand(&core, op, value, hot)?;
            step(&core, 1)?;
            let d = sounding(&core)?.decks[1];
            assert_eq!(d.playing, op == Op::Seek, "{op:?} at once");
            assert!(op != Op::Seek || d.pos > 170_000.);
            step(&core, 60)?;
            let after = sounding(&core)?.decks[1];
            assert!(!after.looping() && after.playing == d.playing, "{op:?}");
        }
    }
    // An exit belongs to the loop that comes.
    let core = a_waiting_loop(false)?;
    hand(&core, Op::Loop, 0., false)?;
    step(&core, 61)?;
    let d = sounding(&core)?.decks[1];
    assert!(!d.looping() && d.pos > 96_000. && d.pos < 130_000.);
    // So does its length, and the last press counts.
    let core = a_waiting_loop(false)?;
    hand(&core, Op::Loop, 0., false)?;
    hand(&core, Op::Loop, 1., false)?;
    step(&core, 61)?;
    let d = sounding(&core)?.decks[1];
    assert_eq!(d.loop_out - d.loop_in, 4. * beat(128.));
    Ok(())
}

/// Deck 3 is stopped at its cue beside two that play.
fn a_third_deck(sync: bool) -> Result<Core> {
    let core = two_playing_decks()?;
    {
        let mode = core.mode.lock();
        let mut live = mode.session()?.live.lock();
        let b = &mut live.mix.board;
        b.decks[1].sync = sync;
        b.decks[2] = Deck {
            id: Id([5; 32]),
            playing: false,
            pos: 50_000.,
            sync: false,
            ..b.decks[1]
        };
        let clip = Clip::new(Id([5; 32]), vec![[0.1; 2]; 480_000]);
        live.mix.clips[2] = Some(Arc::new(clip));
    }
    Ok(core)
}
/// A loop that waits nearly a beat on deck 2.
fn a_long_wait(core: &Core) -> Result<()> {
    press_loop(core, 1, 94_000.)?;
    step(core, 1)?;
    assert!(!sounding(core)?.decks[1].looping(), "it waits");
    Ok(())
}
/// The press of a hand, and about 30 ms.
fn press(core: &Core, side: usize, op: Op, value: f64) -> Result<Deck> {
    let m = Change::new(side, op, value).on(&core.prepared(side)?);
    input::from(InputSource::Mouse, || core.control(&Host::default(), m))?;
    step(core, 3)?;
    Ok(sounding(core)?.decks[side])
}

/// As on the clock of a room. Something waits for its beat on deck 2.
#[test]
fn a_deck_stopped_with_cue_stays_at_its_cue() -> Result<()> {
    let low = |core: &Core| {
        let mut m = Change::new(1, Op::Low, 0.).on(&core.prepared(1)?);
        m.next_beat = true;
        input::from(InputSource::Mouse, || core.control(&Host::default(), m))
    };
    let cases: [(usize, bool, bool, Op, f64); 6] = [
        (1, false, true, Op::BeatJump, 4.),
        (1, false, true, Op::Loop, 4.),
        (1, false, true, Op::Loop, 0.),
        (0, true, true, Op::Seek, 200_000.),
        (0, true, true, Op::Loop, 4.),
        (0, false, false, Op::BeatJump, 4.),
    ];
    for (side, sync, pad, op, value) in cases {
        let core = a_third_deck(sync)?;
        if pad {
            a_long_wait(&core)?;
        } else {
            low(&core)?;
        }
        press(&core, side, op, value)?;
        let d = press(&core, side, Op::CueOn, 0.)?;
        let at = (d.marks.cue, false);
        assert_eq!((d.pos, d.playing), at, "{side} {op:?} at once");
        press(&core, side, Op::CueOff, 0.)?;
        // An exit that waited does not end the next loop.
        let next = value == 0.;
        if next {
            press(&core, side, Op::Loop, 4.)?;
        }
        step(&core, 60)?;
        let d = sounding(&core)?.decks[side];
        assert_eq!((d.pos, d.playing), at, "{side} {op:?}");
        assert!(d.looping() == next, "{side} {op:?}");
    }
    Ok(())
}

#[test]
fn a_third_deck_does_not_wait_for_a_loop_beside_it() -> Result<()> {
    for sync in [false, true] {
        // Play pressed while Cue is held goes on without a gap.
        let core = a_third_deck(sync)?;
        press(&core, 2, Op::CueOn, 0.)?;
        a_long_wait(&core)?;
        press(&core, 2, Op::Play, 0.)?;
        let mut was = press(&core, 2, Op::CueOff, 0.)?;
        for _ in 0..60 {
            step(&core, 1)?;
            let d = sounding(&core)?.decks[2];
            assert!(d.playing && d.pos > was.pos, "{sync}");
            was = d;
        }
        assert!(sounding(&core)?.decks[1].looping());

        // Sent elsewhere after Play, it plays from there.
        for (op, value) in [(Op::BeatJump, 4.), (Op::Seek, 200_000.)] {
            let core = a_third_deck(sync)?;
            a_long_wait(&core)?;
            press(&core, 2, Op::Play, 0.)?;
            press(&core, 2, op, value)?;
            step(&core, 60)?;
            let d = sounding(&core)?.decks[2];
            assert!(d.playing && d.pos > 130_000., "{sync} {op:?}");
        }

        // Stopped, it goes where it is sent at once.
        let core = a_third_deck(sync)?;
        a_long_wait(&core)?;
        let d = press(&core, 2, Op::Seek, 200_000.)?;
        assert_eq!((d.pos, d.playing), (200_000., false), "{sync}");

        // So does the deck of the loop, also after another press.
        press(&core, 1, Op::Pitch, 3.)?;
        let d = press(&core, 1, Op::Seek, 200_000.)?;
        assert!(d.pos > 170_000., "{sync}");
    }
    Ok(())
}

/// In a room the board on screen is one way behind.
#[test]
fn the_last_called_memory_cue_is_the_cue() -> Result<()> {
    let core = beside_a_playing_deck(false)?;
    let before = core.prepared(1)?;
    for at in [150_000., 50_000.] {
        let mut go = Change::new(1, Op::Seek, at).on(&before);
        go.marks = Some(Marks {
            cue: at,
            ..before.marks
        });
        // Both pressed before either reaches the board.
        input::from(InputSource::Mouse, || core.control(&Host::default(), go))?;
    }
    step(&core, 2)?;
    let d = sounding(&core)?.decks[1];
    assert_eq!((d.pos, d.marks.cue), (50_000., 50_000.));
    Ok(())
}

/// As in a room, where the jump and the new Cue are two moves.
#[test]
fn a_called_memory_cue_is_where_cue_returns_to() -> Result<()> {
    for playing in [false, true] {
        for end in [None, Some(200_000)] {
            let core = if playing {
                two_playing_decks()?
            } else {
                beside_a_playing_deck(false)?
            };
            let deck = || -> Result<Deck> {
                Ok(core.mode.lock().session()?.live.lock().mix.board.decks[1])
            };
            let before = deck()?;
            let point = catalog::Cue {
                key: "called".into(),
                at: 150_000,
                end,
                ..Default::default()
            };
            let local = catalog::Local::new();
            let go = catalog::cue_jump(&local, [&point].into_iter(), 1, &before, "called")?;
            input::from(InputSource::Mouse, || core.control(&Host::default(), go))?;
            step(&core, 2)?;
            let marks = Marks {
                cue: 150_000.,
                ..before.marks
            };
            let d = deck()?;
            assert_eq!((d.marks, d.playing), (marks, playing));
            assert!(d.pos >= 150_000. && d.has_grid == before.has_grid);
            if playing {
                hand(&core, Op::ReturnCue, 0., false)?;
            } else {
                hand(&core, Op::CueOn, 0., false)?;
                step(&core, 3)?;
                let d = deck()?;
                assert!(d.holding && d.pos > 150_000. && d.pos < 160_000.);
                hand(&core, Op::CueOff, 0., false)?;
            }
            step(&core, 1)?;
            assert_eq!(deck()?.pos, 150_000.);

            // A pad plays from its own place and leaves Cue alone.
            let pad = catalog::Cue {
                slot: Some(0),
                memory: true,
                at: 250_000,
                end: None,
                ..point
            };
            let d = deck()?;
            let hit = catalog::hot_pad(&mut Default::default(), &[pad], 1, &d, 0, false)?;
            input::from(InputSource::Mouse, || {
                core.control(&Host::default(), hit.unwrap())
            })?;
            step(&core, 2)?;
            assert_eq!(deck()?.marks, marks);
        }
    }
    Ok(())
}

fn hand(core: &Core, op: Op, value: f64, hot_cue: bool) -> Result<()> {
    let m = Change {
        hot_cue,
        ..Change::new(1, op, value).on(&core.prepared(1)?)
    };
    input::from(InputSource::Mouse, || core.control(&Host::default(), m))
}

/// Deck 2 has no room before the start of its file, so Play waits for a beat.
fn waiting_for_its_beat(sync: bool) -> Result<Core> {
    let core = beside_a_playing_deck(sync)?;
    {
        let mode = core.mode.lock();
        let b = &mut mode.session()?.live.lock().mix.board;
        b.decks[0].pos = 95_000.;
        (b.decks[1].pos, b.decks[1].marks.cue) = (0., 0.);
        b.decks[1].marks.grid = 5_000.;
    }
    hand(&core, Op::Play, 0., false)?;
    step(&core, 2)?;
    let sounds = core.mode.lock().session()?.live.lock().mix.board.decks[1].playing;
    assert!(!sounds && core.mode.lock().session()?.planned().decks[1].playing);
    Ok(core)
}

#[test]
fn a_hot_cue_while_the_deck_waits_for_its_beat_meets_one_too() -> Result<()> {
    for (sync, quantize) in [(false, true), (true, true), (true, false), (false, false)] {
        for at in [50_000., 47_000.] {
            let core = waiting_for_its_beat(sync)?;
            core.quantize(1, quantize);
            hand(&core, Op::Seek, at, true)?;
            step(&core, 5)?;
            let d = core.mode.lock().session()?.live.lock().mix.board.decks[1];
            assert!(d.playing && d.starts == 1, "{sync} {quantize} {at}");
            if sync || quantize {
                assert!(apart(&core).abs() < 1., "{at}: {}", apart(&core));
            } else {
                assert_eq!(d.pos, at + 5. * 480.);
            }
        }
    }
    Ok(())
}

#[test]
fn a_preview_ends_a_start_that_waits_for_its_beat() -> Result<()> {
    for sync in [false, true] {
        for (down, up, x) in [
            (Op::CueOn, Op::CueOff, 0.),
            (Op::Keyboard, Op::Keyboard, 5.),
        ] {
            let core = waiting_for_its_beat(sync)?;
            hand(&core, down, x, false)?;
            step(&core, 1)?;
            let deck = || -> Result<Deck> {
                Ok(core.mode.lock().session()?.live.lock().mix.board.decks[1])
            };
            assert!(deck()?.holding, "{down:?}");
            hand(&core, up, -x, false)?;
            step(&core, 60)?;
            let d = deck()?;
            assert!(!d.playing && d.pos == 0. && d.starts == 1, "{down:?}");
        }
    }
    Ok(())
}

/// 0.8.8 and 0.8.9 wait for the next beat at every start asked to meet one,
/// also where Sync places it at once.
#[test]
fn a_start_sync_places_asks_for_no_beat() -> Result<()> {
    // Without a beat from its leader, Quantize has to find one.
    for (sync, loose, leader_plays, asks) in [
        (true, false, true, false),
        (true, true, true, true),
        (true, false, false, true),
        (false, false, true, true),
    ] {
        for hot in [false, true] {
            let core = beside_a_playing_deck(sync)?;
            {
                let mode = core.mode.lock();
                let mut live = mode.session()?.live.lock();
                let b = &mut live.mix.board;
                b.decks[1].loose = loose;
                b.decks[0].playing = leader_plays;
            }
            let mut m = Change::new(1, Op::Play, 0.).on(&core.prepared(1)?);
            if hot {
                (m.op, m.value, m.hot_cue) = (Op::Seek, 50_000., true);
            }
            input::from(InputSource::Mouse, || core.control(&Host::default(), m))?;
            let mode = core.mode.lock();
            mode.session()?.pump();
            let live = mode.session()?.live.lock();
            let play = live.mix.pending().last().unwrap().change;
            assert_eq!(
                (play.op, play.next_beat),
                (Op::Play, asks),
                "{sync} {loose} {leader_plays} {hot}"
            );
        }
    }
    Ok(())
}

#[test]
fn another_display_choice_leaves_quantize_as_it_is() -> Result<()> {
    let core = ready();
    core.preferences
        .change(preferences::Choice::Remember, false);
    core.pad_view(&json!({"reset":false}))?;
    core.pad_view(&json!({"side":1,"quant":false}))?;
    let mut want = [true; DECKS];
    want[1] = false;
    core.pad_view(&json!({"reset":false,"classic":true}))?;
    assert_eq!(core.pads.lock().quant, want);
    Ok(())
}

#[test]
fn quantize_is_remembered_for_each_deck_and_off_without_its_button() -> Result<()> {
    let core = ready();
    core.pad_view(&json!({"side":1,"quant":false}))?;
    let mut want = [true; DECKS];
    want[1] = false;
    assert_eq!(core.pads.lock().quant, want);
    assert_eq!(
        core.preferences.get().pads().quant,
        want,
        "the next session"
    );
    core.pad_view(&json!({"reset":true}))?;
    assert_eq!(core.pads.lock().quant, [false; DECKS]);
    core.pad_view(&json!({"reset":false}))?;
    assert_eq!(core.pads.lock().quant, want);
    let lib = Library::default();
    core.enter(
        &mut core.mode.lock(),
        Session::polled(lib, Live::default(), Default::default()),
    );
    assert_eq!(core.pads.lock().quant, want, "a room or practice keeps it");
    Ok(())
}

#[test]
fn a_grid_found_after_the_load_gives_sync_back() -> Result<()> {
    for missing in [1, 0] {
        let core = beside_a_playing_deck(false)?;
        core.preferences.change(preferences::Choice::Sync, true);
        {
            let mode = core.mode.lock();
            let mut live = mode.session()?.live.lock();
            live.mix.board.decks[missing].has_grid = Some(false);
            live.mix.board.decks[0].playing = false;
            // As a load leaves a deck that wanted Sync and got none.
            live.mix.board.decks[1].leader = 1;
        }
        let d = core.prepared(missing)?;
        let marks = Marks {
            bpm: 126.,
            ..d.marks
        };
        core.regrid(&json!({"id":d.id,"side":missing,"rev":d.rev,"marks":marks,"gridSet":true}))?;
        core.mode.lock().session()?.pump();
        let b = core.mode.lock().session()?.planned();
        assert_eq!(b.decks[missing].has_grid, Some(true));
        assert!(b.decks[1].follows(1), "deck {missing} had no grid");
        // A DJ who had turned it off keeps it off.
        core.preferences.record(Change::new(1, Op::Sync, 0.));
        assert!(!core.preferences.get().load(1).sync);
    }
    Ok(())
}

#[test]
fn a_grid_found_for_one_deck_leaves_the_sync_of_others_alone() -> Result<()> {
    // Deck 2 has a grid of its own: turned off there, or the tempo locked.
    for (op, value) in [(Op::Sync, 0.), (Op::TempoLock, 1.)] {
        for gridless in [0, 2] {
            let core = beside_a_playing_deck(true)?;
            core.preferences.change(preferences::Choice::Sync, true);
            core.preferences
                .change(preferences::Choice::Remember, false);
            {
                let mode = core.mode.lock();
                let mut live = mode.session()?.live.lock();
                let b = &mut live.mix.board;
                b.decks[0].playing = false;
                b.decks[2] = Deck {
                    id: Id([5; 32]),
                    ..b.decks[0]
                };
                b.decks[gridless].has_grid = Some(false);
                let clip = Clip::new(Id([5; 32]), vec![[0.1; 2]; 480_000]);
                live.mix.clips[2] = Some(Arc::new(clip));
            }
            let press = Change::new(1, op, value).on(&core.prepared(1)?);
            core.control(&Host::default(), press)?;
            core.mode.lock().session()?.pump();
            let d = core.prepared(gridless)?;
            let marks = Marks {
                bpm: 126.,
                ..d.marks
            };
            let edit = json!({"id":d.id,"side":gridless,"rev":d.rev,"marks":marks,"gridSet":true});
            core.regrid(&edit)?;
            core.mode.lock().session()?.pump();
            let d = core.mode.lock().session()?.planned().decks[1];
            assert!(!d.sync, "{op:?} {gridless}");
            assert_eq!(d.tempo_lock, op == Op::TempoLock);
        }
    }
    Ok(())
}

#[test]
fn a_loading_deck_takes_presses_and_ignores_a_hand() -> Result<()> {
    let core = ready();
    let host = Host::default();
    let deck = core.prepared(0)?;
    let live = core.mode.lock().session()?.live.clone();
    live.lock().mix.board.decks[0].length = 0;
    for (op, sent) in [
        (Op::Play, true),
        (Op::Lock, true),
        (Op::Touch, false),
        (Op::Wheel, false),
    ] {
        host.noted.borrow_mut().clear();
        core.control(&host, Change::new(0, op, 1.).on(&deck))?;
        assert_eq!(!host.noted.borrow().is_empty(), sent, "{op:?}");
    }
    // Not on the track before it.
    let mut old = deck;
    old.rev -= 1;
    assert!(
        core.control(&host, Change::new(0, Op::Play, 0.).on(&old))
            .is_err()
    );
    Ok(())
}

/// Deck 1 with a chosen track whose audio comes with the returned step.
fn loading() -> Result<(Core, Deck, impl Fn(&Core) -> Result<Deck>)> {
    let core = ready();
    let id = Id([4; 32]);
    let entry = |n: u8| Entry {
        id: Id([n; 32]),
        path: format!("{n}.wav").into(),
        title: format!("Track {n}"),
        artist: String::new(),
        key: String::new(),
        marks: Marks::default(),
        tagged: true,
        has_grid: false,
        meta: Default::default(),
    };
    for n in [4, 5] {
        core.lib.entries.write().insert(Id([n; 32]), entry(n));
    }
    let deck = choose(&core, id)?;
    let arrive = |core: &Core| {
        for n in [4, 5] {
            let audio = vec![[0.1; 2]; 480_000];
            core.lib.remember(Arc::new(Clip::new(Id([n; 32]), audio)));
        }
        step(core, 30)
    };
    Ok((core, deck, arrive))
}
/// In a room this takes as long as the way to its clock.
#[test]
fn a_hot_cue_is_taken_between_the_arrival_of_a_track_and_its_first_block() -> Result<()> {
    let (core, d, _) = loading()?;
    let clip = Clip::new(d.id, vec![[0.1; 2]; 480_000]);
    core.lib.remember(Arc::new(clip));
    let end = Instant::now() + Duration::from_secs(10);
    while !core.mode.lock().session()?.planned().decks[0].ready() {
        assert!(Instant::now() < end);
        core.mode.lock().session()?.pump();
        std::thread::sleep(Duration::from_millis(1));
    }
    let sounds = core.mode.lock().session()?.live.lock().mix.board.decks[0];
    assert!(!sounds.ready());
    assert!(core.pad_deck(0, Bank::Hot, 0, None)?.ready());
    Ok(())
}
fn choose(core: &Core, id: Id) -> Result<Deck> {
    let m = json!({"op":"select","side":0,"id":id});
    core.control(&Host::default(), serde_json::from_value(m)?)?;
    let d = step(core, 1)?;
    assert!(d.id == id && !d.ready());
    Ok(d)
}
fn step(core: &Core, blocks: usize) -> Result<Deck> {
    let mode = core.mode.lock();
    let s = mode.session()?;
    for _ in 0..blocks {
        s.pump();
        s.live.lock().render(&mut [Output::default(); 480]);
    }
    s.pump();
    Ok(s.planned().decks[0])
}

#[test]
fn a_start_on_a_loading_deck_is_taken_back_for_good_by_all_but_a_loop() -> Result<()> {
    let page = |core: &Core, op: &str, d: &Deck| {
        let m = json!({"op":op,"side":0,"value":0,"id":d.id,"rev":d.rev,"next_beat":false});
        core.control(&Host::default(), serde_json::from_value(m)?)
    };
    let stop = |core: &Core, d: &Deck, unload: bool| {
        let v = json!({"decks":[[0, d.id, d.rev]],"sampler":false,"unload":unload});
        core.stop_all(&Host::default(), &v)
    };
    type Way<'a> = &'a dyn Fn(&Core, &Deck) -> Result<()>;
    let ways: [(&str, Way); 8] = [
        ("nothing", &|_, _| Ok(())),
        ("a loop", &|core, d| {
            let m = Change::new(0, Op::ToggleLoop, 4.).on(d);
            core.control(&Host::default(), m)
        }),
        ("a loop and back", &|core, d| {
            let m = Change::new(0, Op::ToggleLoop, 4.).on(d);
            core.control(&Host::default(), m)?;
            core.control(&Host::default(), m)
        }),
        ("second press", &|core, d| page(core, "pause", d)),
        ("stop all", &|core, d| stop(core, d, false)),
        ("unload", &|core, d| stop(core, d, true)),
        ("another track", &|core, _| {
            choose(core, Id([5; 32])).map(drop)
        }),
        ("a place", &|core, d| page(core, "seek", d)),
    ];
    for (name, way) in ways {
        let (core, d, arrive) = loading()?;
        page(&core, "play", &d)?;
        assert!(core.starting(0, &d), "{name}");
        step(&core, 1)?;
        way(&core, &d)?;
        let d = step(&core, 1)?;
        let starts = ["nothing", "a loop", "a loop and back"].contains(&name);
        assert_eq!(core.starting(0, &d), starts, "{name}");
        let d = arrive(&core)?;
        assert_eq!(d.ready(), name != "unload", "{name}");
        assert_eq!(d.playing, starts, "{name}");
        assert_eq!(d.looping(), name == "a loop", "{name}");
        assert_eq!(d.starts, u32::from(d.playing), "{name}");
    }
    Ok(())
}

#[test]
fn a_loop_after_a_hot_cue_on_a_loading_deck_is_a_new_one() -> Result<()> {
    for again in [false, true] {
        let (core, d, arrive) = loading()?;
        let toggle = Change::new(0, Op::ToggleLoop, 4.).on(&d);
        core.control(&Host::default(), toggle)?;
        step(&core, 1)?;
        let mut cue = Change::new(0, Op::Seek, 50_000.).on(&d);
        cue.hot_cue = true;
        core.control(&Host::default(), cue)?;
        step(&core, 1)?;
        if again {
            core.control(&Host::default(), toggle)?;
            step(&core, 1)?;
        }
        let d = arrive(&core)?;
        assert!(d.playing && d.looping() == again, "{again}");
    }
    Ok(())
}

#[test]
fn a_deck_whose_track_failed_says_why_and_keeps_no_press() -> Result<()> {
    let (core, d, _) = loading()?;
    core.mode
        .lock()
        .session()?
        .refuse(d.id, "No such file".into());
    step(&core, 1)?;
    for op in [Op::Play, Op::CueOn] {
        let refused = core
            .control(&Host::default(), Change::new(0, op, 0.).on(&d))
            .unwrap_err();
        assert!(refused.to_string().contains("No such file"), "{refused}");
    }
    assert!(!core.starting(0, &d));
    Ok(())
}

/// Deck 2 plays at 128 BPM, and deck 1 loads a track of that tempo.
fn beside_a_load(core: &Core, pos: f64, grid: f64) -> Result<()> {
    let mode = core.mode.lock();
    let mut live = mode.session()?.live.lock();
    let marks = Marks {
        bpm: 128.,
        ..Default::default()
    };
    live.mix.board.decks[1] = Deck {
        id: Id([3; 32]),
        rev: 1,
        owner: Some(Actor::Solo),
        length: 480_000,
        playing: true,
        fader: 1.,
        pos,
        has_grid: Some(true),
        marks,
        ..Deck::default()
    };
    let clip = Clip::new(Id([3; 32]), vec![[0.1; 2]; 480_000]);
    live.mix.clips[1] = Some(Arc::new(clip));
    live.mix.board.tempo_master = Some(1);
    live.mix.board.decks[0].marks = Marks { grid, ..marks };
    live.mix.board.decks[0].has_grid = Some(true);
    Ok(())
}

#[test]
fn a_hot_cue_during_a_load_starts_with_the_sync_pressed_before_it() -> Result<()> {
    for sync in [true, false] {
        let (core, d, arrive) = loading()?;
        beside_a_load(&core, 15_000., 5_000.)?;
        core.quantize(0, false);
        let press = |m: Change| {
            input::from(InputSource::Midi, || {
                core.control(&Host::default(), m.on(&d))
            })
        };
        if sync {
            press(Change::new(0, Op::Sync, 1.))?;
        }
        press(Change {
            hot_cue: true,
            ..Change::new(0, Op::Seek, 95_000.)
        })?;
        step(&core, 3)?;
        let d = arrive(&core)?;
        assert!(d.playing && d.sync == sync && d.starts == 1);
        let b = core.mode.lock().session()?.planned();
        let beats = (d.pos - 5_000. - b.decks[1].pos) / beat(128.);
        if sync {
            assert!((beats - beats.round()).abs() < 1e-3, "{beats}");
        } else {
            // Exactly from the cue.
            let since = d.pos - 95_000.;
            assert!(since >= 0. && since % 480. == 0., "{since}");
        }
    }
    Ok(())
}

/// Alone, the file starts at its cue: no room to lead in, so it waits for the
/// beat of the deck that plays, and never longer than any other early press.
#[test]
fn a_start_during_a_load_never_waits_for_a_beat_after_its_time() -> Result<()> {
    let (mut came, mut dropped) = (0, 0);
    for late in 150..199 {
        let (core, d, arrive) = loading()?;
        // A beat comes just after the two seconds.
        beside_a_load(&core, 15_000., 0.)?;
        let now = || core.mode.lock().session().map(|s| s.live.lock().mix.frame);
        let pressed = now()?;
        input::from(InputSource::Mouse, || {
            core.control(&Host::default(), Change::new(0, Op::Play, 0.).on(&d))
        })?;
        step(&core, late)?;
        arrive(&core)?;
        step(&core, 60)?;
        let mode = core.mode.lock();
        let b = mode.session()?.live.lock().mix.board;
        if !b.decks[0].playing {
            dropped += 1;
            continue;
        }
        came += 1;
        let after = pressed + 2 * u64::from(RATE);
        let started = mode.session()?.live.lock().mix.frame as f64 - b.decks[0].pos;
        // A quarter of a beat in at the most.
        assert!(started - beat(128.) / 4. < after as f64, "{late}");
        let beats = (b.decks[0].pos - b.decks[1].pos) / beat(128.);
        assert!((beats - beats.round()).abs() < 1e-3, "{late}: {beats}");
    }
    assert!(came > 10 && dropped > 3, "{came} {dropped}");
    Ok(())
}

/// With Dual control Play starts both layers. A pad acts on one of them.
#[test]
fn a_pad_on_one_layer_leaves_the_start_of_the_other() -> Result<()> {
    for (op, value, hot) in [
        (Op::Seek, 50_000., true),
        (Op::Seek, 50_000., false),
        (Op::Keyboard, 5., false),
        (Op::CueOn, 0., false),
    ] {
        let core = beside_a_playing_deck(false)?;
        {
            let mode = core.mode.lock();
            let mut live = mode.session()?.live.lock();
            live.mix.clips[3] = live.mix.clips[1].clone();
            let b = &mut live.mix.board;
            b.decks[0].pos = 95_000.;
            (b.decks[1].pos, b.decks[1].marks.cue) = (0., 0.);
            b.decks[1].marks.grid = 5_000.;
            b.decks[3] = b.decks[1];
            let mut pads = core.pads.lock();
            pads.dual[1] = true;
            for i in [1, 3] {
                pads.links[i] = (b.decks[i].id, b.decks[i].rev);
            }
        }
        let decks = || -> Result<[Deck; DECKS]> {
            Ok(core.mode.lock().session()?.live.lock().mix.board.decks)
        };
        hand(&core, Op::Play, 0., false)?;
        step(&core, 2)?;
        assert!(!decks()?[1].playing && !decks()?[3].playing);
        hand(&core, op, value, hot)?;
        step(&core, 60)?;
        if op == Op::Seek && !hot {
            assert!(!decks()?[1].playing && decks()?[3].playing);
            // Play for both brings in the one that stands still.
            hand(&core, Op::Play, 0., false)?;
            step(&core, 60)?;
        }
        let [_, d, _, other, ..] = decks()?;
        assert!(d.playing && d.holding == (op != Op::Seek), "{op:?}");
        // Cue is for both layers.
        assert!(
            other.playing && other.holding == (op == Op::CueOn),
            "{op:?}"
        );
        assert!(apart(&core).abs() < 1. || op != Op::Seek, "{op:?}");
    }
    Ok(())
}
