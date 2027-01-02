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
    spoken: VecDeque<Spoken>,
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
            spoken: VecDeque::new(),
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
        self.join_with(vec![])
    }
    fn join_with(&mut self, backfill: media::Backfill) -> Result<()> {
        self.wire.clear();
        self.c.welcomed = true;
        let t = self.host();
        self.c.message(&self.link, Msg::First(t))?;
        let before = |m: &Move| m.event.at + PAGE as u64 <= t;
        let from = self.history.iter().rposition(before).unwrap_or(0);
        let history = self.history[if self.c.polled { from } else { 0 }..].to_vec();
        self.c.message(&self.link, Msg::History(history))?;
        let since = if self.c.polled {
            t.saturating_sub(PAGE as u64)
        } else {
            0
        };
        let spoken = self
            .spoken
            .iter()
            .filter(|s| s.end() > since)
            .cloned()
            .collect();
        self.c.message(&self.link, Msg::Spoken(spoken))?;
        let finish = if backfill.is_empty() {
            Msg::CatchUp(t)
        } else {
            Msg::Settle(t, backfill)
        };
        self.c.message(&self.link, finish)?;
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
    fn track(&mut self, deck: usize, key: Key, hz: f32) {
        let at = self.host();
        self.advance(at);
        let clip = self.load(deck, key, hz);
        self.wire.push_back((
            self.ms,
            Wire::msg(Msg::Prepare(Spec {
                key,
                id: clip.id,
                frames: clip.frames(),
                peaks: media::overview(&clip),
                audio: None,
                grid: None,
                match_gain: None,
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
            self.deliver_messages(t, &link)?;
            while let Ok(done) = self.c.results.try_recv() {
                self.c.complete(&self.link, done)?;
            }
            self.c.periodic()?;
            // A page has an audio callback every 2.7 ms.
            if self.c.polled && self.ms.is_multiple_of(3) {
                self.c.replay_step(&self.link)?;
            }
            self.reply_to_replay_requests();
            if self.ms.is_multiple_of(5) && device(t) {
                let mut out = [Output::default(); 240];
                self.c.live.lock().render(&mut out);
                self.hear(&out);
            }
        }
        Ok(())
    }
    fn deliver_messages(&mut self, t: u64, link: &impl Fn(u64) -> bool) -> Result<()> {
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
        Ok(())
    }
    fn reply_to_replay_requests(&mut self) {
        // The simulated host reads the bulk lane too. Otherwise acknowledgments
        // can wait a real socket timeout while a long replay runs under load.
        self.link.bulk.outgoing().for_each(drop);
        for m in self.sent.try_iter() {
            let reply = match serde_json::from_slice(&m) {
                Ok(Msg::Older(seq)) => {
                    let end = self.history.partition_point(|m| m.event.seq < seq);
                    Msg::History(self.history[end.saturating_sub(8)..end].to_vec())
                }
                Ok(Msg::PastVoice { from, until }) => {
                    let voice = self
                        .spoken
                        .iter()
                        .filter(|s| s.end() > from && s.at < until);
                    Msg::Spoken(voice.take(48).cloned().collect())
                }
                _ => continue,
            };
            self.wire.push_back((self.ms, Wire::msg(reply)));
        }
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
        let usual = RTT * 24 + l.clock.as_ref().unwrap().target;
        assert!(
            behind < usual + RoomClock::LATE + 960,
            "{behind} frames behind the room"
        );
        assert_eq!(l.mix.seq, self.history.len() as u64, "every move applied");
        assert_eq!(l.mix.late, 0);
        let at = l.mix.frame;
        let mut host = rejoin::Warm::new(self.history.clone(), at);
        self.spoken.iter().for_each(|s| host.mix.hear(s.clone()));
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
        assert!(loud > 0.05, "reference too quiet (peak {loud})");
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
    r.track(1, 2, 97.);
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
        // These are heard now. A larger step in one move is a click itself.
        r.fader(if i % 2 == 0 { 0.98 } else { 1. });
        r.run(1000, |t| t >= 200, |_| true)?;
    }
    r.run(1500, |_| true, |_| true)?;
    // The first leaves the music a little later, which covers the others.
    assert_eq!(r.gaps.len(), 1, "{:?} ms", r.gaps);
    assert!(r.gaps[0] < 200 && r.step < CLICK);
    assert_eq!(r.c.live.lock().clock.as_ref().unwrap().recovered, 0);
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

// On a busy computer a device took no sound for 60 to 260 ms, and the music
// jumped ahead by as much. It goes on where it was, and is back in time later.
#[test]
fn a_short_stop_of_the_sound_device_leaves_no_music_out() -> Result<()> {
    for ms in [60, 140, 260] {
        let mut r = Room::new()?;
        let clock = |r: &Room| {
            let l = r.c.live.lock();
            let clock = l.clock.as_ref().unwrap();
            (clock.recovered, clock.gaps, l.mix.frame, clock.ratio())
        };
        let before = clock(&r);
        r.run(ms + 1500, |_| true, |t| t >= ms)?;
        let after = clock(&r);
        assert_eq!((after.0, after.1), (before.0, before.1), "{ms} ms");
        let missed = (ms + 1500) * 48 - (after.2 - before.2);
        assert!(missed.abs_diff(ms * 48) <= 480, "{missed} frames later");
        assert!(after.3 > 1.0001 || ms == 60, "{}", after.3);
        assert!(r.gaps.is_empty() && r.step < CLICK, "{}", r.step);
        r.matches()?;
    }
    Ok(())
}

// The clock no longer stops a deck for one late DJ. That DJ's own computer is
// silent where the sound is missing, and goes on with the room after it.
#[test]
fn sound_that_comes_too_late_is_a_gap_and_the_mix_goes_on() -> Result<()> {
    let mut r = Room::new()?;
    r.fader(0.);
    r.track(1, 2, 97.);
    let late = |w: &(u64, Wire)| match &w.1 {
        Wire::Page(b) => (8..12).contains(&media::inspect(b).unwrap().1),
        Wire::Msg(_) => false,
    };
    let (held, wire) = std::mem::take(&mut r.wire).into_iter().partition(late);
    r.wire = wire;
    r.run(2500, |_| true, |_| true)?;
    let held: VecDeque<_> = held;
    assert_eq!(held.len(), 4);
    r.wire.extend(held.into_iter().map(|w| (r.ms, w.1)));
    r.run(1500, |_| true, |_| true)?;
    // From the third second until the pages came, half a second later.
    assert_eq!(r.gaps.len(), 1, "{:?} ms", r.gaps);
    println!("gap {:?} ms, step {}", r.gaps, r.step);
    assert!(r.c.live.lock().mix.board.decks[1].playing);
    r.matches()
}

/// A desktop on another network.
fn far() -> Result<Room> {
    let mut r = Room::playing()?;
    r.c.far = true;
    r.join()?;
    r.run(1000, |_| true, |_| true)?;
    r.gaps.clear();
    r.step = 0.;
    Ok(r)
}

// Links that stop at random, a device that does too, and moves, scratches and
// a hand on the record in between. The mix is always the room's in the end.
#[test]
fn a_rough_evening_ends_with_the_rooms_mix() -> Result<()> {
    use selecta_engine::take::{History, Recorder};
    let (mut corrected, mut loud) = (0, 0f32);
    for seed in 1..=6u64 {
        let mut r = far()?;
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("take");
        {
            let mut l = r.c.live.lock();
            let rec = Recorder::start(root.clone(), true, true, Actor::Dj(2), &l.mix)?;
            l.recorder = Some(rec);
        }
        let mut x = seed * 7919;
        let mut dice = |n: u64| {
            x = x.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            (x >> 33) % n
        };
        for _ in 0..60 {
            let at = r.host();
            r.advance(at);
            let who = r.board.decks[0].owner.unwrap_or(Actor::Solo);
            let (op, v) = match dice(9) {
                0 => (Op::Touch, 1.),
                1 | 2 => (Op::Wheel, dice(900) as f64 - 450.5),
                3 => (Op::Touch, 0.),
                4 => (Op::LetGo, 0.),
                5 => (Op::Pitch, dice(5) as f64 - 2.),
                6 => (Op::Low, 0.5 + dice(10) as f64 / 20.),
                _ => (Op::Fader, 0.7 + dice(10) as f64 / 40.),
            };
            let mut m = Change::new(0, op, v).on(&r.board.decks[0]);
            m.jog_breaks_sync = (op == Op::Wheel).then_some(false);
            let mut board = r.board;
            if board.apply(who, m).is_ok() {
                r.board = board;
                r.commit(m, at);
            }
            let (dead, stopped) = (dice(3) * dice(400), dice(4) / 3 * dice(200));
            r.run(dead + 20 + dice(200), |t| t >= dead, |t| t >= stopped)?;
        }
        r.run(2500, |_| true, |_| true)?;
        let mut l = r.c.live.lock();
        assert_eq!(l.mix.seq, r.history.len() as u64, "seed {seed}");
        let (sure, board) = (l.mix.frame, l.mix.board);
        let rec = l.recorder.take().unwrap();
        drop(l);
        // The replay opens, has every move, and ends where the room did.
        rec.close()?;
        let take = History::open(&root)?;
        let mut player = Mixer::default();
        for event in take.events {
            let clips = std::array::from_fn(|i| (i == 0).then(|| r.c.clips[&1].clone()));
            ahead::advance(&mut player, event.at);
            player.install(Prepared { event, clips });
        }
        ahead::advance(&mut player, take.info.frames);
        let (last, room) = (player.board.decks[0], board.decks[0]);
        assert!(
            (last.pos - room.pos).abs() < 1e-6,
            "{seed}: {last:?} {room:?}"
        );
        assert_eq!((last.fader, last.low), (room.fader, room.low), "{seed}");
        let mut host = rejoin::Warm::new(r.history.clone(), sure);
        ensure!(host.step(u64::MAX, &r.c.clips)?);
        let mut l = r.c.live.lock();
        l.clock.as_mut().unwrap().through = sure + 9_600;
        let (mut a, mut b) = ([Output::default(); 96], [Output::default(); 96]);
        for _ in 0..40 {
            l.render(&mut a);
            host.mix.render(&mut b);
            for (x, y) in a.iter().zip(&b) {
                assert_eq!(x.master, y.master, "seed {seed}");
                loud = loud.max(x.master[0].abs());
            }
        }
        drop(l);
        corrected += r.c.ahead.corrected;
    }
    assert!(corrected > 50 && loud > 0.05, "{corrected} {loud}");
    Ok(())
}

// The room's messages stop for a while. Its decks play on here too, as they
// do in the room, and nothing is left out or played twice.
#[test]
fn a_far_desk_plays_on_through_a_stalled_link() -> Result<()> {
    for ms in [200, 500, 2500] {
        let mut r = far()?;
        r.run(ms + 1500, |t| t >= ms, |_| true)?;
        assert!(
            r.gaps.is_empty() && r.step < CLICK,
            "{:?} {}",
            r.gaps,
            r.step
        );
        assert_eq!(r.c.ahead.corrected, 0, "nobody moved anything");
        assert_eq!(r.c.live.lock().clock.as_ref().unwrap().recovered, 0);
        r.matches()?;
    }
    Ok(())
}

// Moves and a load come after their frame was played. The mix is the room's
// again, sample for sample, over one 5 ms fade.
#[test]
fn late_moves_are_mixed_where_they_belong() -> Result<()> {
    let mut r = far()?;
    for i in 0..10u64 {
        r.fader(0.9 - i as f32 / 100.);
        r.run(50, |_| false, |_| true)?;
    }
    r.track(1, 2, 97.);
    r.run(100, |_| false, |_| true)?;
    // More moves wait in the queue while it corrects.
    for i in 0..40u64 {
        r.fader(0.8 + i as f32 / 200.);
        r.run(5, |_| true, |_| true)?;
    }
    r.run(2000, |_| true, |_| true)?;
    assert!(
        r.gaps.is_empty() && r.step < CLICK,
        "{:?} {}",
        r.gaps,
        r.step
    );
    assert!(
        (1..=4).contains(&r.c.ahead.corrected),
        "{}",
        r.c.ahead.corrected
    );
    assert!(r.c.live.lock().mix.board.decks[1].playing);
    r.matches()
}

// Every message is late for good. The mix still follows.
#[test]
fn a_link_that_stays_late_ends_with_the_rooms_mix() -> Result<()> {
    let mut r = far()?;
    for i in 0..60u64 {
        r.fader(0.93 + (i % 14).abs_diff(7) as f32 / 100.);
        r.run(100, |t| t == 99, |_| true)?;
    }
    r.run(1500, |_| true, |_| true)?;
    assert!(
        r.gaps.is_empty() && r.step < CLICK,
        "{:?} {}",
        r.gaps,
        r.step
    );
    r.matches()
}

// A connection that ends after playing on takes up the room's mix again, not
// the guess.
#[test]
fn a_far_desk_rejoins_with_the_exact_mix() -> Result<()> {
    let mut r = far()?;
    r.run(300, |_| true, |_| true)?;
    r.fader(0.6);
    r.run(800, |_| false, |_| true)?;
    r.c.closed(Err(anyhow::anyhow!("Connection lost")), &mut 0.);
    r.c.linked();
    r.join()?;
    r.run(500, |_| true, |_| true)?;
    r.matches()
}

// Playing on is not for ever. A dead link still ends.
#[test]
fn a_far_desk_stops_with_a_dead_link() -> Result<()> {
    let mut r = far()?;
    let e = r.run(10_000, |_| false, |_| true).unwrap_err();
    let kind = e.downcast_ref::<InterruptionKind>();
    assert_eq!(kind, Some(&InterruptionKind::ClockPaused));
    assert!(r.c.closed(Err(e), &mut 0.).is_some(), "rejoins");
    assert!(r.c.ahead.frame().is_none());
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
        r.run(1000, |t| t >= 600, |_| true)?;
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
    check_recorded_mix(&r, &root, start, end)
}

// The WAV is the host's mix from the first frame to the last.
fn check_recorded_mix(r: &Room, root: &std::path::Path, start: u64, end: u64) -> Result<()> {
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
    // Exercise the history-dependent gain on quiet input even when new
    // profiles only cut. The reference must be audible before any lift.
    r.board.output = MasterBus {
        rider_max: 6.,
        ..MasterBus::performance()
    };
    r.board.decks[0].lock = true;
    r.board.decks[0].pitch = 2.;
    r.board.decks[0].fader = 0.4;
    r.commit(Change::new(0, Op::Lock, 1.), at);
}
impl Room {
    /// Run until the guest has the room's exact mix, however long this
    /// computer takes for each step of it.
    fn settle(&mut self) -> Result<()> {
        while self.c.live.lock().exact.is_none() {
            let on = self.c.replay.is_some() || self.c.older.is_some();
            ensure!(on, "gave up on the room's exact mix");
            if self.c.polled {
                self.run(10, |_| true, |_| true)?;
                continue;
            }
            let step = self.c.results.recv_timeout(Duration::from_secs(60))?;
            self.c.complete(&self.link, step)?;
            self.run(10, |_| true, |_| true)?;
        }
        Ok(())
    }
}

// A room's DJs share one mix, also after one joins long into the set. The
// join goes live on the last 20 s, then takes over the exact mix.
#[test]
fn a_join_long_into_the_set_gets_the_hosts_exact_mix() -> Result<()> {
    let mut r = Room::playing()?;
    // Keep the loader paused. Neither switch should have to free the
    // replaced mix before accepting the next pulse.
    let (retire, retired) = bounded(1);
    r.c.retired = Some(retire);
    stretched(&mut r);
    r.ms = 25_000;
    r.c.given = 25_000.;
    r.join()?;
    assert!(r.c.live.lock().exact.is_none(), "live before it is exact");
    assert_eq!(retired.try_recv()?.frame, 0);
    // The lead moves to another DJ's clock meanwhile.
    r.link.pair = 2;
    r.run(120, |_| true, |_| true)?;
    // Moves go on meanwhile.
    r.fader(0.35);
    r.step = 0.;
    r.settle()?;
    // The old mixer supplies the five millisecond fade over the new one.
    let switched = r.c.live.lock().exact.unwrap();
    assert_eq!(retired.try_recv()?.frame, switched + u64::from(RATE) / 200);
    r.run(200, |_| true, |_| true)?;
    assert!(r.step < CLICK, "{}", r.step);
    r.matches()
}

// A desktop can play on the preroll while older audio arrives out of order.
// Wait for the last gap in that audio, but not for the unused end of the file.
#[test]
fn a_desktop_plays_before_its_earlier_audio_arrives_and_then_matches_the_host() -> Result<()> {
    let mut r = Room::playing()?;
    stretched(&mut r);
    r.ms = 25_000;
    r.c.given = 25_000.;
    let full = r.c.clips[&1].clone();
    let part = Arc::new(Clip::paged(full.id, full.frames(), media::overview(&full))?);
    r.c.clips.insert(1, part.clone());
    let bring = |i: usize| part.publish(i, full.page(i).unwrap().into());
    (17..145).try_for_each(bring)?;
    r.join_with(vec![(1, vec![[0, 17]])])?;
    r.run(300, |_| true, |_| true)?;
    r.fader(0.35);
    (0..17).rev().filter(|&i| i != 4).try_for_each(bring)?;
    r.run(300, |_| true, |_| true)?;
    assert!(r.c.live.lock().exact.is_none());
    assert!(
        r.c.replay.as_ref().unwrap().first.is_some(),
        "awaits page 4"
    );
    assert_eq!(part.misses(), 0);
    r.gaps.clear();
    r.step = 0.;
    bring(4)?;
    r.run(150, |_| true, |_| true)?;
    r.settle()?;
    r.run(200, |_| true, |_| true)?;
    assert!(r.gaps.is_empty() && r.step < CLICK);
    assert_eq!(part.misses(), 0, "neither mixer read a missing page");
    assert!(part.page(145).is_none());
    r.c.clips.insert(1, full);
    r.matches()
}

// A web page joins with only the audio around the playhead. It takes over the
// room's exact mix once the rest is here, and goes on from it after a drop.
#[test]
fn a_page_gets_the_hosts_exact_mix_once_it_has_the_track() -> Result<()> {
    let mut r = Room::playing()?;
    stretched(&mut r);
    r.c.polled = true;
    r.ms = 25_000;
    r.c.given = 25_000.;
    let full = r.c.clips[&1].clone();
    let part = Arc::new(Clip::paged(full.id, full.frames(), media::overview(&full))?);
    r.c.clips.insert(1, part.clone());
    let here = 95..115;
    let bring = |i: usize| part.publish(i, full.page(i).unwrap().into());
    here.clone().try_for_each(bring)?;
    r.join()?;
    r.fader(0.35);
    r.run(500, |_| true, |_| true)?;
    r.gaps.clear();
    r.step = 0.;
    assert!(r.c.live.lock().exact.is_none(), "live before it is exact");
    let pages = full.frames().div_ceil(PAGE);
    (0..pages)
        .filter(|i| !here.contains(i))
        .try_for_each(bring)?;
    r.settle()?;
    r.run(200, |_| true, |_| true)?;
    assert!(
        r.step < CLICK && r.gaps.is_empty(),
        "{} {:?}",
        r.step,
        r.gaps
    );
    r.matches()?;

    r.c.closed(Err(anyhow::anyhow!("Connection lost")), &mut 0.);
    r.c.linked();
    r.ms += 4000;
    r.c.given = r.ms as f64;
    r.join()?;
    let since = r.ms;
    r.settle()?;
    assert!(r.ms - since < 4000, "it mixed the whole set again");
    r.run(200, |_| true, |_| true)?;
    r.matches()
}

// A browser goes live with only the voice around its playhead. Earlier
// talkover changed the host's Auto gain, so its replay needs that voice too.
#[test]
fn a_page_replays_the_audience_mic_from_before_it_joined() -> Result<()> {
    let mut r = Room::playing()?;
    stretched(&mut r);
    r.c.polled = true;
    r.ms = 500;
    let start = r.host();
    r.advance(start);
    r.board.mic = Some(OnAir {
        who: Actor::Dj(1),
        mode: 2,
    });
    r.commit(Change::new(0, Op::Mic, 2.), start);
    let mut coder = Coder::default();
    let voice = std::array::from_fn(|i| if i % 160 < 80 { 17000 } else { -17000 });
    for n in 0..125 {
        r.spoken
            .push_back(Spoken::new(start + n * SPOKEN as u64, &voice, &mut coder));
    }
    r.ms = 3_000;
    let end = r.host();
    r.advance(end);
    r.board.mic = None;
    r.commit(Change::new(0, Op::Mic, 0.), end);
    r.c.given = r.ms as f64;
    r.join()?;
    assert!(r.c.transfer.spoken.len() < r.spoken.len());
    r.settle()?;
    r.run(200, |_| true, |_| true)?;
    r.matches()
}

// A track can leave before the page has all of it. The exact mix then begins
// with the oldest track still here, as for a DJ who joins at that moment.
#[test]
fn a_page_gets_the_exact_mix_after_a_track_left_half_downloaded() -> Result<()> {
    track_left_during_join(true)
}

#[test]
fn a_desktop_gets_the_exact_mix_after_a_track_left_half_downloaded() -> Result<()> {
    track_left_during_join(false)
}

fn track_left_during_join(page: bool) -> Result<()> {
    let mut r = Room::playing()?;
    stretched(&mut r);
    r.c.polled = page;
    r.ms = 10_000;
    r.track(1, 2, 97.);
    r.c.clips.insert(2, tone(2, 97.));
    r.ms = if page { 15_000 } else { 25_000 };
    r.c.given = r.ms as f64;
    let full = r.c.clips[&1].clone();
    let part = Arc::new(Clip::paged(full.id, full.frames(), media::overview(&full))?);
    let mut here = if page { 55..85 } else { 17..145 };
    here.try_for_each(|i| part.publish(i, full.page(i).unwrap().into()))?;
    r.c.clips.insert(1, part);
    if page {
        r.join()?;
    } else {
        r.join_with(vec![(1, vec![[0, 17]])])?;
    }
    r.run(500, |_| true, |_| true)?;
    assert!(r.c.replay.is_some(), "waits for the track");
    // Distinct tones keep both decks audible. Two 97 Hz waves started
    // 15.5 seconds apart would cancel in the desktop case.
    r.track(0, 3, 71.);
    r.wire.push_back((r.ms, Wire::msg(Msg::Forget(1))));
    r.run(200, |_| true, |_| true)?;
    r.settle()?;
    // Auto gain has the other track's level out of its measure.
    r.run(20_000, |_| true, |_| true)?;
    r.c.clips.insert(1, full);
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
