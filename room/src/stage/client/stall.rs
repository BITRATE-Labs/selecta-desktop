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
    sent: Arc<socket::Outbox>,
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
        (0..RATE as usize * 60).map(|i| [at(i); 2]).collect(),
    ))
}
impl Room {
    fn new() -> Result<Self> {
        let mut r = Self::playing()?;
        r.join()?;
        r.run(1000, |_| true, |_| true)?;
        r.gaps.clear();
        r.step = 0.;
        Ok(r)
    }
    /// A deck plays. The guest has not joined yet.
    fn playing() -> Result<Self> {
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
            while let Ok(done) = self.c.results.try_recv() {
                self.c.complete(&self.link, done)?;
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

// A drop seen in a real room: about a second of short silences, a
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

// A computer that mixes slower than the room plays stays behind, second after
// second. One that only stalled is back within the next.
#[test]
fn the_status_says_how_far_a_slow_computer_is_behind() -> Result<()> {
    let mut r = Room::new()?;
    let behind = |r: &Room| r.c.status.lock().group.as_ref().unwrap().behind_ms;
    assert_eq!(behind(&r), 0);
    r.run(2000, |t| t >= 700, |_| true)?;
    r.run(2000, |_| true, |_| true)?;
    assert!(behind(&r) < 100, "the link stalled, then all is well");
    // Each step of catching up takes longer than the sound it mixes.
    r.c.live.lock().clock.as_mut().unwrap().through += 3 * 48_000;
    let mut seen = 0;
    for _ in 0..40 {
        r.ms += 125;
        r.c.given = r.ms as f64;
        r.c.last_pulse = r.c.given;
        let mut l = r.c.live.lock();
        l.clock.as_mut().unwrap().through += 125 * 48;
        drop(l);
        r.c.periodic()?;
        seen += u32::from(behind(&r) > 2000);
    }
    assert!(seen > 24, "{seen} of 40 readings");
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

// A PC that kept dropping out of a room was left with 26 recordings of 0.13
// seconds or less.
#[test]
fn twenty_six_quick_drops_leave_one_recording_on_the_rooms_clock() -> Result<()> {
    use selecta_engine::take::{History, Recorder};
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("take");
    let mut r = Room::new()?;
    let start = {
        let mut l = r.c.live.lock();
        l.armed = Some(Recorder::prepare_session(
            root.clone(),
            true,
            true,
            Actor::Dj(2),
            true,
        )?);
        l.mix.frame
    };
    r.run(200, |_| true, |_| true)?;
    assert!(r.c.live.lock().recorder.is_some());
    // What was heard, by room frame: from a rejoin until the next drop.
    let mut heard = vec![(start, 0)];
    for i in 0..26 {
        heard.last_mut().unwrap().1 = r.c.live.lock().mix.frame;
        // Two failed attempts before each rejoin say nothing more.
        let notice = r.c.status.lock().notice;
        for _ in 0..3 {
            r.c.closed(Err(anyhow::anyhow!("Connection lost")), &mut 1e9);
        }
        assert_eq!(r.c.status.lock().notice, notice + 1);
        assert_eq!(
            r.c.status.lock().message,
            "Room connection lost. Still recording."
        );
        assert!(r.c.live.lock().recorder.is_some(), "drop {i}");
        r.ms += 180 + i * 40;
        r.c.given = r.ms as f64;
        r.c.linked();
        r.join()?;
        heard.push((r.c.live.lock().mix.frame, 0));
        r.run(130, |_| true, |_| true)?;
    }
    let (rec, end) = {
        let mut l = r.c.live.lock();
        (l.recorder.take().unwrap(), l.mix.frame)
    };
    heard.last_mut().unwrap().1 = end;
    let info = rec.close()?;
    assert_eq!((info.room_frame, info.frames), (Some(start), end - start));
    let mut wav = hound::WavReader::open(root.join("master.wav"))?;
    let wav: Vec<f32> = wav.samples().collect::<Result<_, _>>()?;
    assert_eq!(wav.len() as u64, 2 * (end - start));
    let part = |a: u64, b: u64| &wav[(a - start) as usize * 2..(b - start) as usize * 2];
    let loud = |s: &[f32]| s.iter().fold(0f32, |p, x| p.max(x.abs()));
    for w in heard.windows(2) {
        assert!(loud(part(w[0].0, w[0].1)) > 0.05, "{w:?}");
        assert_eq!(loud(part(w[0].1, w[1].0)), 0., "{w:?}");
    }
    let history = History::open(&root)?;
    assert_eq!(history.info.frames, end - start);
    assert_eq!(history.entries.len(), 27);
    Ok(())
}

#[test]
fn a_room_that_ends_or_starts_over_saves_the_recording() -> Result<()> {
    use selecta_engine::take::Recorder;
    let dir = tempfile::tempdir()?;
    for ended in [true, false] {
        let root = dir.path().join(format!("take-{ended}"));
        let mut r = Room::new()?;
        {
            let mut l = r.c.live.lock();
            let rec = Recorder::start(root.clone(), true, true, Actor::Dj(2), &l.mix)?;
            l.recorder = Some(rec);
        }
        r.run(300, |_| true, |_| true)?;
        if ended {
            r.c.ended = Some(Exit::Expired);
        }
        r.c.closed(Err(anyhow::anyhow!("Connection lost")), &mut 1e9);
        if !ended {
            // The new clock is behind this one.
            r.c.live.lock().recorder.as_mut().unwrap().origin += 48_000 * 60;
            r.c.linked();
            r.join()?;
        }
        assert!(r.c.live.lock().recorder.is_none());
        for _ in 0..200 {
            if root.join("take.json").is_file() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert!(root.join("take.json").is_file(), "ended: {ended}");
    }
    Ok(())
}

/// Key lock at +2% and Auto gain: both work in steps counted from their own
/// start, so no length of settling finds them again.
fn stretched(r: &mut Room) {
    let at = r.host();
    r.advance(at);
    r.board.output = MasterBus::performance();
    r.board.decks[0].lock = true;
    r.board.decks[0].pitch = 2.;
    r.board.decks[0].fader = 0.3;
    r.commit(Change::new(0, Op::Lock, 1.), at);
}
impl Room {
    /// Run until the guest has the room's exact mix.
    fn settle(&mut self) -> Result<()> {
        for _ in 0..500 {
            if self.c.live.lock().exact.is_some() {
                return Ok(());
            }
            self.run(10, |_| true, |_| true)?;
            thread::sleep(Duration::from_millis(5));
        }
        bail!("never had the room's exact mix")
    }
}

// A room's DJs share one mix, also after one joins long into the set. The
// join goes live on the last 20 s, then takes over the exact mix.
#[test]
fn a_join_long_into_the_set_gets_the_hosts_exact_mix() -> Result<()> {
    let mut r = Room::playing()?;
    stretched(&mut r);
    r.ms = 25_000;
    r.c.given = 25_000.;
    r.join()?;
    assert!(r.c.live.lock().exact.is_none(), "live before it is exact");
    // The lead moves to another DJ's clock meanwhile.
    r.link.pair = 2;
    r.run(120, |_| true, |_| true)?;
    // Moves go on meanwhile.
    r.fader(0.35);
    r.step = 0.;
    r.settle()?;
    r.run(200, |_| true, |_| true)?;
    assert!(r.step < CLICK, "{}", r.step);
    r.matches()
}

// The mix of a DJ who drops out is exact up to there. Only the time away is
// mixed, from there on: also when the clock no longer has the moves before.
#[test]
fn a_rejoin_long_into_the_set_keeps_the_hosts_exact_mix() -> Result<()> {
    for away in [2_000, 24_000] {
        let mut r = Room::new()?;
        stretched(&mut r);
        r.run(22_000, |_| true, |_| true)?;
        // A move the guest has, but has not played yet.
        r.fader(0.4);
        r.run(45, |_| true, |_| true)?;
        assert_eq!(r.c.live.lock().mix.pending().count(), 1);
        r.c.closed(Err(anyhow::anyhow!("Connection lost")), &mut 0.);
        r.c.linked();
        r.ms += away;
        r.c.given = r.ms as f64;
        let first = r.history.remove(0);
        r.join()?;
        r.history.insert(0, first);
        assert_eq!(r.c.live.lock().exact.is_some(), away < 20_000);
        r.settle()?;
        r.run(200, |_| true, |_| true)?;
        r.matches()?;
    }
    Ok(())
}
