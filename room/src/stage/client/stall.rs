//! A guest on a simulated link and sound device: what a stalled link or a
//! stopped device does to its connection, its sound and its mix.
use super::*;
use std::f32::consts::TAU;

const RTT: u64 = 80;
/// The longest step between samples that is not a click: the test tone's
/// own slope is under 0.005.
const CLICK: f32 = 0.02;

enum Wire {
    Msg(Box<Msg>),
    Page(socket::Bytes),
}
impl Wire {
    fn msg(m: Msg) -> Self {
        Self::Msg(Box::new(m))
    }
}
struct Room {
    c: Client,
    link: SessionLink,
    sent: Receiver<socket::Bytes>,
    ms: u64,
    base: u64,
    history: Vec<Move>,
    board: Board,
    slots: [Option<Key>; DECKS],
    wire: VecDeque<(u64, Wire)>,
    /// Lengths of silence the sound device played while a deck was playing.
    gaps: Vec<u64>,
    quiet: u64,
    last: f32,
    step: f32,
}
fn tone(id: u8, hz: f32) -> Arc<Clip> {
    let at = |i: usize| (i as f32 * hz * TAU / RATE as f32).cos() * 0.3;
    Arc::new(Clip::new(
        Id([id; 32]),
        (0..RATE as usize * 30).map(|i| [at(i); 2]).collect(),
    ))
}
impl Room {
    fn new() -> Result<Self> {
        let (c, link, sent) = tests::guest()?;
        let mut r = Room {
            c,
            link,
            sent,
            ms: 0,
            base: 48_000,
            history: vec![],
            board: Board::default(),
            slots: [None; DECKS],
            wire: VecDeque::new(),
            gaps: vec![],
            quiet: 0,
            last: 0.,
            step: 0.,
        };
        r.c.playout = Playout::Internet;
        r.c.welcomed = true;
        r.load(0, 1, 60.);
        r.play(0, r.base);
        r.c.clips.insert(1, tone(1, 60.));
        r.join()?;
        r.run(1000, |_| true, |_| true)?;
        r.gaps.clear();
        r.step = 0.;
        Ok(r)
    }
    fn join(&mut self) -> Result<()> {
        self.wire.clear();
        self.c.welcomed = true;
        let t = self.host();
        self.c.message(&self.link, Msg::First(t))?;
        let history = self.history.clone();
        self.c.message(&self.link, Msg::History(history))?;
        self.c.message(&self.link, Msg::CatchUp(t))?;
        for _ in 0..1000 {
            self.c.chase(&self.link)?;
        }
        ensure!(self.c.warm.is_none());
        // `complete` measured no handshake on this queued link.
        self.c.live.lock().clock.as_mut().unwrap().target =
            Playout::Internet.frames() - Playout::Internet.transit(RTT);
        Ok(())
    }
    fn commit(&mut self, change: Change, at: u64) {
        let m = Move {
            event: Event {
                at,
                seq: self.history.len() as u64 + 1,
                who: Actor::System,
                change,
                board: self.board,
            },
            slots: self.slots,
        };
        self.history.push(m.clone());
        self.wire
            .push_back((self.ms, Wire::msg(Msg::Commit(Box::new(m)))));
    }
    fn advance(&mut self, at: u64) {
        if let Some(m) = self.history.last() {
            self.board = m.event.board;
            self.board.advance(at - m.event.at);
        }
    }
    fn load(&mut self, deck: usize, key: Key, hz: f32) -> Arc<Clip> {
        let clip = tone(key as u8, hz);
        self.slots[deck] = Some(key);
        let d = &mut self.board.decks[deck];
        d.id = clip.id;
        d.length = clip.frames();
        d.marks.bpm = 174.;
        d.fader = 1.;
        clip
    }
    fn play(&mut self, deck: usize, at: u64) {
        self.board.decks[deck].playing = true;
        self.commit(Change::new(deck, Op::Play, 1.), at)
    }
    fn host(&self) -> u64 {
        self.base + self.ms * 48
    }
    fn fader(&mut self, v: f32) {
        let at = self.host();
        self.advance(at);
        self.board.decks[0].fader = v;
        self.commit(Change::new(0, Op::Fader, v.into()), at);
    }
    /// A whole track arrives: its description, then its audio pages.
    fn track(&mut self, deck: usize, key: Key) {
        let at = self.host();
        self.advance(at);
        let clip = self.load(deck, key, 97.);
        self.wire.push_back((
            self.ms,
            Wire::msg(Msg::Prepare(Spec {
                key,
                id: clip.id,
                frames: clip.frames(),
                peaks: media::overview(&clip),
                audio: None,
            })),
        ));
        for i in 0..clip.frames().div_ceil(PAGE) {
            let page = media::pack(key, i, clip.page(i).unwrap());
            self.wire.push_back((self.ms, Wire::Page(page)));
        }
        self.play(deck, at);
    }
    /// One millisecond at a time. `link` says whether messages arrive now,
    /// `device` whether the sound device asks for its 5 ms blocks.
    fn run(
        &mut self,
        ms: u64,
        link: impl Fn(u64) -> bool,
        device: impl Fn(u64) -> bool,
    ) -> Result<()> {
        for t in 0..ms {
            self.ms += 1;
            self.c.given = self.ms as f64;
            if self.ms.is_multiple_of(8) {
                self.wire
                    .push_back((self.ms, Wire::msg(Msg::Pulse(self.host()))));
            }
            // The desktop's loop reads one message per turn.
            loop {
                let due = |w: &(u64, Wire)| w.0 + RTT / 2 <= self.ms;
                if link(t) && self.wire.front().is_some_and(due) {
                    match self.wire.pop_front().unwrap().1 {
                        Wire::Msg(m) => self.c.message(&self.link, *m)?,
                        Wire::Page(b) => {
                            let digest = media::digest(&b);
                            self.c.receive_page(&self.link, b, digest)?
                        }
                    }
                    if self.wire.front().is_some_and(due) {
                        continue;
                    }
                }
                break;
            }
            self.c.periodic()?;
            self.sent.try_iter().for_each(drop);
            if self.ms.is_multiple_of(5) && device(t) {
                let mut out = [Output::default(); 240];
                self.c.live.lock().render(&mut out);
                self.hear(&out);
            }
        }
        Ok(())
    }
    fn hear(&mut self, out: &[Output]) {
        for s in out {
            let v = s.master[0];
            self.step = self.step.max((v - self.last).abs());
            self.last = v;
            if v == 0. && s.master[1] == 0. {
                self.quiet += 1;
            } else {
                if self.quiet > 48 {
                    self.gaps.push(self.quiet / 48);
                }
                self.quiet = 0;
            }
        }
    }
    /// Still connected, back at the room's time, and from here on the
    /// guest's mix is the host's, sample for sample.
    fn matches(&mut self) -> Result<()> {
        let mut l = self.c.live.lock();
        let behind = self.host() - l.mix.frame;
        assert!(behind < 9000, "{behind} frames behind the room");
        assert_eq!(l.mix.seq, self.history.len() as u64, "every move applied");
        assert_eq!(l.mix.late, 0);
        let at = l.mix.frame;
        let mut host = rejoin::Warm::new(self.history.clone(), at);
        ensure!(host.step(u64::MAX, &self.c.clips)?);
        l.clock.as_mut().unwrap().through = at + 48_000;
        let (mut a, mut b) = ([Output::default(); 96], [Output::default(); 96]);
        let mut loud = 0f32;
        for _ in 0..20 {
            l.render(&mut a);
            host.mix.render(&mut b);
            for (x, y) in a.iter().zip(&b) {
                assert_eq!(x.master, y.master);
                loud = loud.max(y.master[0].abs());
            }
        }
        assert!(loud > 0.05, "a silent reference proves nothing");
        Ok(())
    }
}

/// The link stalls for `ms`, then everything arrives at once.
fn stall(ms: u64) -> Result<()> {
    let mut r = Room::new()?;
    r.run(ms + 800, |t| t >= ms, |_| true)?;
    // One silence, as long as the stall less the reserve, and no click.
    assert_eq!(r.gaps.len(), 1, "{:?} ms", r.gaps);
    assert!((ms - 65..ms).contains(&r.gaps[0]), "{:?} ms", r.gaps);
    assert!(r.step < CLICK, "{}", r.step);
    // One log line, written a second after it.
    let line = r.c.stall.line("recovered").context("no line")?;
    println!("{ms} ms: silent {:?} ms, {line}", r.gaps);
    r.run(500, |_| true, |_| true)?;
    assert_eq!(r.c.stall.line("recovered"), None);
    r.matches()
}

// Before this, 200 ms only skipped with a click, 500 ms ended the
// connection as "Output clock fell behind" and 2 s as "Room clock paused".
#[test]
fn a_stalled_link_is_caught_up_with() -> Result<()> {
    [200, 500, 2000].into_iter().try_for_each(stall)
}

// The guest's first drop on 2026-12-25: about a second of short silences, a
// long one, then "Output clock fell behind" 0.12 s later. Each short silence
// left the mix a little further behind, so the long one was too much.
#[test]
fn short_silences_before_a_long_one_do_not_end_the_connection() -> Result<()> {
    let mut r = Room::new()?;
    // Deliveries come later and later, then the link stalls.
    let link = |t| match t {
        0..1000 => t % 125 >= 65 + t / 100 * 3,
        1000..1230 => t == 1200,
        _ => true,
    };
    r.run(3000, link, |_| true)?;
    assert!(r.gaps.len() >= 3 && r.step < CLICK, "{:?} ms", r.gaps);
    r.matches()
}

// A controller's wait for the board leaves this time out.
#[test]
fn the_status_counts_how_long_the_moves_were_held_up() -> Result<()> {
    let mut r = Room::new()?;
    let stalled = |r: &Room| r.c.status.lock().stalled().as_millis();
    assert_eq!(stalled(&r), 0);
    r.run(1000, |_| false, |_| true)?;
    assert!((850..=1010).contains(&stalled(&r)), "{}", stalled(&r));
    // It is all known by the time the first held move arrives.
    r.run(100, |_| true, |_| true)?;
    let after = stalled(&r);
    assert!((990..=1010).contains(&after), "{after}");
    r.run(1000, |_| true, |_| true)?;
    assert_eq!(stalled(&r), after);
    Ok(())
}

#[test]
fn moves_and_a_new_track_that_land_in_a_stall_play_at_their_frames() -> Result<()> {
    let mut r = Room::new()?;
    for i in 0..10u64 {
        r.fader(0.4 + i as f32 / 20.);
        r.run(50, |_| false, |_| true)?;
    }
    r.track(1, 2);
    r.run(100, |_| false, |_| true)?;
    r.run(2000, |_| true, |_| true)?;
    assert_eq!(r.gaps.len(), 1, "{:?} ms", r.gaps);
    assert!(r.step < CLICK, "{}", r.step);
    assert!(r.c.live.lock().mix.board.decks[1].playing);
    r.matches()
}

#[test]
fn a_stall_every_second_never_ends_the_connection() -> Result<()> {
    let mut r = Room::new()?;
    for i in 0..20 {
        r.fader(if i % 2 == 0 { 0.6 } else { 1. });
        r.run(1000, |t| t >= 200, |_| true)?;
    }
    r.run(1500, |_| true, |_| true)?;
    assert_eq!(r.gaps.len(), 20, "{:?} ms", r.gaps);
    assert!(r.gaps.iter().all(|ms| *ms < 200) && r.step < CLICK);
    r.matches()
}

// The sound device stops asking for audio while the room goes on.
#[test]
fn a_stopped_sound_device_is_caught_up_with() -> Result<()> {
    for ms in [300, 5000] {
        let mut r = Room::new()?;
        r.run(100, |_| true, |_| true)?;
        r.fader(0.7);
        r.run(ms + 1500, |_| true, |t| t >= ms)?;
        assert!(r.gaps.is_empty() && r.step < CLICK, "{}", r.step);
        r.matches()?;
    }
    Ok(())
}

// The clock counts silences for the whole session, a stall only its own.
#[test]
fn a_rejoin_after_a_stall_logs_no_new_one() -> Result<()> {
    let mut r = Room::new()?;
    r.run(2500, |t| t >= 500, |_| true)?;
    let silent = |r: &Room| r.c.live.lock().clock.as_ref().unwrap().held;
    let before = silent(&r);
    assert!(before > 0 && r.c.stall.seen.is_none());
    r.c.closed(Err(anyhow::anyhow!("Connection lost")), &mut 0.);
    r.c.linked();
    r.join()?;
    r.run(500, |_| true, |_| true)?;
    assert_eq!(silent(&r), before, "no silence after the rejoin");
    assert_eq!(r.c.stall.line("recovered"), None);
    r.matches()
}

#[test]
fn trouble_that_goes_on_is_logged_while_it_lasts_and_on_leaving() -> Result<()> {
    let mut r = Room::new()?;
    let mut lines = 0;
    for _ in 0..25 {
        let open = r.c.stall.before;
        r.run(1000, |t| t >= 200, |_| true)?;
        lines += u32::from(r.c.stall.before != open);
    }
    assert_eq!(lines, 2, "one line every ten seconds");
    assert!(r.c.stall.seen.is_some());
    // Leaving writes the rest.
    r.c.stop.store(true, Ordering::Release);
    r.c.run();
    assert!(r.c.stall.seen.is_none());
    Ok(())
}

#[test]
fn a_dead_link_still_ends_the_connection() -> Result<()> {
    let mut r = Room::new()?;
    let from = r.ms;
    let e = r.run(10_000, |_| false, |_| true).unwrap_err();
    let kind = e.downcast_ref::<InterruptionKind>();
    assert_eq!(kind, Some(&InterruptionKind::ClockPaused));
    assert!((2900..3200).contains(&(r.ms - from)), "{} ms", r.ms - from);
    assert!(r.c.closed(Err(e), &mut 0.).is_some(), "rejoins");
    Ok(())
}

// The recording holds the whole mix, on the room's time. The silence the
// speakers had, and the part nobody heard, are marked beside it.
#[test]
fn a_recording_across_a_stall_keeps_the_rooms_time_and_marks_the_gap() -> Result<()> {
    use selecta_engine::take::Recorder;
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("take");
    let mut r = Room::new()?;
    let start = {
        let mut l = r.c.live.lock();
        let rec = Recorder::start(root.clone(), true, true, Actor::Dj(2), &l.mix)?;
        l.recorder = Some(rec);
        l.mix.frame
    };
    r.run(500, |_| true, |_| true)?;
    r.fader(0.5);
    r.run(3000, |t| t >= 500, |_| true)?;
    let (rec, end) = {
        let mut l = r.c.live.lock();
        (l.recorder.take().unwrap(), l.mix.frame)
    };
    let info = rec.close()?;
    assert_eq!((info.room_frame, info.frames), (Some(start), end - start));
    let marks = |name: &str| -> Result<Vec<(u64, u64)>> {
        Ok(serde_json::from_slice(&std::fs::read(root.join(name))?)?)
    };
    let (holds, unheard) = (marks("output-holds.json")?, marks("output-recovery.json")?);
    assert_eq!(
        (holds.len(), unheard.len()),
        (1, 1),
        "{holds:?} {unheard:?}"
    );
    // The silence began where the unheard part does, and lasted as long.
    assert_eq!(holds[0].0, unheard[0].0);
    assert!(
        holds[0].1.abs_diff(unheard[0].1) < 1000,
        "{holds:?} {unheard:?}"
    );
    // The WAV is the host's mix from the first frame to the last.
    let mut host = rejoin::Warm::new(r.history.clone(), start);
    ensure!(host.step(u64::MAX, &r.c.clips)?);
    host.target = end;
    let mut wav = hound::WavReader::open(root.join("master.wav"))?;
    let mut wav = wav.samples::<f32>();
    while host.mix.frame < end {
        while let Some(m) = host.history.front()
            && m.event.at == host.mix.frame
        {
            let m = host.history.pop_front().unwrap();
            host.mix.install(rejoin::prepare(&m, &r.c.clips));
        }
        let next = host.history.front().map_or(end, |m| m.event.at.min(end));
        let mut out = [Output::default(); 96];
        let n = host.mix.slice_len((next - host.mix.frame).min(96) as usize);
        host.mix.render(&mut out[..n]);
        for x in out[..n].iter().flat_map(|x| x.master) {
            assert_eq!(wav.next().context("short recording")??, x);
        }
    }
    assert!(wav.next().is_none());
    Ok(())
}
