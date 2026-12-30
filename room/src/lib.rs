//! Both local practice and shared rooms submit changes through the same host rules.
mod library;
mod link;
#[cfg(not(target_arch = "wasm32"))]
pub mod logs;
pub mod playlists;
#[cfg(not(target_arch = "wasm32"))]
pub mod profiles;
pub mod scheduler;
mod session;
pub mod stage;
pub mod version;
use anyhow::{Context, Result, anyhow, bail, ensure};
use crossbeam_channel::{Receiver, Sender, bounded};
pub use library::Library;
use library::{Interest, LoadJob};
use link::{Incoming, Pipe, Wire};
use parking_lot::Mutex;
pub use scheduler::LiveMutex;
use selecta_engine::{take::Live, *};
use serde::Serialize;
use stage::{Seat, Wait, Waiting};
use std::{
    net::Ipv4Addr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

/// The app's log, for one line per room event. Never a code, key or token.
pub static LOG: std::sync::OnceLock<fn(&str)> = std::sync::OnceLock::new();
fn log(text: String) {
    if let Some(line) = LOG.get() {
        match text.strip_prefix("room:") {
            Some(rest) if CLOCK.get() > 0 => line(&format!("{}:{rest}", clock_tag())),
            _ => line(&text),
        }
    }
}
// Clocks of several rooms can write to the same log, and each numbers its
// people from 1. Its threads begin their lines with "room process.clock:".
thread_local!(static CLOCK: std::cell::Cell<u32> = const { std::cell::Cell::new(0) });
/// This thread works for a new clock, unless it already works for one.
pub fn tag_clock() {
    static CLOCKS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);
    if CLOCK.get() == 0 {
        CLOCK.set(CLOCKS.fetch_add(1, Ordering::Relaxed));
    }
}
pub fn clock_tag() -> String {
    format!("room {}.{}", std::process::id(), CLOCK.get())
}
/// A thread that works for the same clock as this one.
fn tagged<T>(job: impl FnOnce() -> T) -> impl FnOnce() -> T {
    let clock = CLOCK.get();
    move || {
        CLOCK.set(clock);
        job()
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Faults {
    pub delay: Duration,
    pub slow: Option<Id>,
    pub scripted: bool,
    /// In loopback rehearsals, close one proposed listener before peers dial it.
    pub unreachable_first_clock: bool,
    /// The room rehearsal can omit timing reports without discarding actions.
    pub omit_pulse: Option<fn(u64) -> bool>,
}

#[derive(Default, Clone, Debug, Serialize)]
pub struct Status {
    #[serde(skip)]
    pub studio: [Option<stage::StudioReport>; DECKS],
    pub role: Actor,
    pub online: bool,
    pub invite: String,
    pub message: String,
    pub notice: u64,
    /// The last notice that can name a person. The app must not log it: the
    /// clock did, by role.
    pub named: u64,
    pub reconnects: u32,
    pub deltas: u64,
    pub blocked: u64,
    pub stale: u64,
    pub offset: i64,
    pub control_scheduled: bool,
    pub socket_scheduled: bool,
    pub rtt_ms: f64,
    pub lead_ms: f64,
    pub missed: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<stage::View>,
    pub loading_error: [Option<(Id, u64, String)>; DECKS],
    /// Tracks that play here while they arrive, outside a room.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub arriving: Vec<Option<stage::Loading>>,
}
#[derive(Clone)]
struct Request {
    m: Change,
    // Additional Play presses at the same local render frame.
    also_play: Box<[Change]>,
    at: Option<u64>,
    retry: bool,
    // Local only. Release on commit, rejection or a full input queue.
    _sample: Option<Arc<()>>,
}
impl Status {
    /// Another DJ shares this mix. Listeners never count. Before the first
    /// roster arrives, assume so.
    pub fn with_djs(&self) -> bool {
        self.group.as_ref().map_or(self.role != Actor::Solo, |g| {
            g.people
                .iter()
                .any(|p| p.role != self.role && p.access != stage::Access::Listener)
        })
    }
    /// See `stage::View::stalled_ms`.
    pub fn stalled(&self) -> Duration {
        let ms = self.group.as_ref().map_or(0, |g| g.stalled_ms);
        Duration::from_millis(ms)
    }
    pub fn shared_control(&self) -> bool {
        self.group.as_ref().is_some_and(|g| {
            g.settings.controls_all(self.role)
                && g.people.iter().any(|p| {
                    p.role == self.role
                        && p.live
                        && p.connected
                        && p.access != stage::Access::Listener
                })
        })
    }
}
pub struct Session {
    library_mail: Arc<Mutex<stage::LibraryMail>>,
    library_generation: u64,
    pub live: Arc<LiveMutex>,
    pub status: Arc<Mutex<Status>>,
    tx: Sender<Request>,
    stop: Arc<AtomicBool>,
    cut: Arc<AtomicBool>,
    group: Option<Sender<stage::Local>>,
    polled: Option<Box<Mutex<Polled>>>,
    room: Option<Box<Mutex<stage::PolledRoom>>>,
}
/// The coordinator and its loader queue, run by `pump` on the caller's thread.
/// A load waits until its clip is in the library's cache: the browser
/// decodes off the audio thread and hands the clip over (`wanted`, `refuse`).
struct Polled {
    worker: Coordinator,
    work: Receiver<(usize, Deck, LoadJob)>,
    waiting: Vec<(usize, Deck, LoadJob)>,
    refused: Vec<(Id, String)>,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release)
    }
}
impl Session {
    pub fn timed_solo(lib: Library) -> Self {
        Self::start(
            lib,
            Live::default(),
            None,
            Actor::Solo,
            Faults {
                scripted: true,
                ..Default::default()
            },
        )
    }
    pub fn solo(lib: Library, live: Live) -> Self {
        Self::start(lib, live, None, Actor::Solo, Faults::default())
    }
    /// Offline practice without threads, for the browser: nothing happens
    /// until `pump`, which commits queued requests and finishes loads whose
    /// clips have arrived.
    pub fn polled(lib: Library, live: Live, faults: Faults) -> Self {
        Self::begin(lib, live, None, Actor::Solo, faults, false)
    }
    /// Commit everything requested so far. Only for a `polled` session.
    pub fn pump(&self) {
        if let Some(mut room) = self.net() {
            let now = room.now();
            return room.tick(now);
        }
        if let Some(polled) = &self.polled {
            polled.lock().pump();
        }
    }
    /// Edits a polled session is waiting for, once each.
    pub fn wanted(&self) -> Vec<Id> {
        if let Some(room) = self.net() {
            return room.wanted();
        }
        let Some(polled) = &self.polled else {
            return vec![];
        };
        let mut ids: Vec<Id> = Vec::new();
        for (_, d, job) in &polled.lock().waiting {
            if job.current() && !ids.contains(&d.id) {
                ids.push(d.id);
            }
        }
        ids
    }
    /// The clip for `id` cannot be supplied: its waiting loads fail with `why`
    /// at the next `pump`.
    pub fn refuse(&self, id: Id, why: String) {
        if let Some(mut room) = self.net() {
            return room.refuse(id, why);
        }
        if let Some(polled) = &self.polled {
            polled.lock().refused.push((id, why));
        }
    }
    pub fn host(lib: Library, ip: Ipv4Addr, port: u16, faults: Faults) -> Result<Self> {
        Ok(Self::start(
            lib,
            Live::default(),
            Some(Pipe::host(ip, port, faults)?),
            Actor::Host,
            faults,
        ))
    }
    pub fn join(lib: Library, invite: &str, faults: Faults) -> Result<Self> {
        Ok(Self::start(
            lib,
            Live::default(),
            Some(Pipe::join(invite, faults)?),
            Actor::Friend,
            faults,
        ))
    }
    fn start(lib: Library, live: Live, pipe: Option<Pipe>, role: Actor, faults: Faults) -> Self {
        Self::begin(lib, live, pipe, role, faults, true)
    }
    fn begin(
        lib: Library,
        live: Live,
        pipe: Option<Pipe>,
        role: Actor,
        faults: Faults,
        threads: bool,
    ) -> Self {
        let (tx, rx) = bounded(1024);
        let live = Arc::new(LiveMutex::new(live));
        let status = Arc::new(Mutex::new(Status {
            role,
            online: role == Actor::Solo,
            invite: pipe.as_ref().map(|p| p.invite.clone()).unwrap_or_default(),
            ..Default::default()
        }));
        let stop = Arc::new(AtomicBool::new(false));
        let cut = pipe.as_ref().map(|p| p.cut.clone()).unwrap_or_default();
        let (jobs, work) = bounded::<(usize, Deck, LoadJob)>(8);
        let (done, results) = bounded(8);
        for _ in 0..if threads { 2 } else { 0 } {
            let lib = lib.clone();
            let work = work.clone();
            let done = done.clone();
            thread::spawn(move || {
                while let Ok((side, d, job)) = work.recv() {
                    if job.current() && faults.slow == Some(d.id) {
                        thread::sleep(Duration::from_millis(850))
                    }
                    if job.current() && faults.slow.is_some() && d.rev == 3 {
                        thread::sleep(Duration::from_millis(380))
                    }
                    let result = job.prepare(&lib);
                    if done.send((side, d, job, result)).is_err() {
                        break;
                    }
                }
            });
        }
        let mut worker = Coordinator {
            live: live.clone(),
            lib,
            pipe,
            role,
            status: status.clone(),
            rx,
            stop: stop.clone(),
            ticket: 0,
            issued: [0; DECKS],
            peer_len: [None; DECKS],
            local: std::array::from_fn(|_| None),
            faults,
            interest: Default::default(),
            jobs,
            results,
            online: role == Actor::Solo,
            ever: false,
            lead: 8640,
            window: LeadWindow::default(),
            offset: 0,
            waits: vec![],
            followed: 0,
            streaming: false,
        };
        let polled = if threads {
            thread::Builder::new()
                .name("deck-coordinator".into())
                .spawn(move || worker.run())
                .expect("coordinator thread");
            None
        } else {
            drop(done);
            Some(Box::new(Mutex::new(Polled {
                worker,
                work,
                waiting: Vec::new(),
                refused: Vec::new(),
            })))
        };
        Self {
            tx,
            live,
            status,
            stop,
            cut,
            library_mail: Default::default(),
            library_generation: 0,
            group: None,
            polled,
            room: None,
        }
    }
    /// Optional prefetch hints never block a transport command.
    pub fn buffer_hints(&self, side: usize, id: Id, rev: u64, positions: &[usize]) {
        self.buffer_regions(side, id, rev, positions, stage::BufferRegions::default());
    }
    pub fn buffer_regions(
        &self,
        side: usize,
        id: Id,
        rev: u64,
        positions: &[usize],
        regions: stage::BufferRegions,
    ) {
        if side < DECKS
            && let Some(group) = &self.group
        {
            let hints = std::array::from_fn(|i| positions.get(i).copied());
            let _ = group.try_send(stage::Local::BufferHints(side, id, rev, hints, regions));
        }
    }
    pub fn request(&self, m: Change) -> Result<()> {
        self.submit(m, None, false)
    }
    /// A desk gesture. The room clock still authorizes each deck separately.
    /// Locally all the ready decks start on the same frame, even if the
    /// audio callback runs between consecutive requests.
    pub fn play_all(&self, starts: &[Change]) -> Result<()> {
        ensure!(
            starts.len() <= DECKS
                && starts.iter().all(|m| m.side < DECKS
                    && m.op == Op::Play
                    && m.partner.is_none()
                    && !m.next_beat
                    && !m.solo_fader),
            "Invalid Play all"
        );
        let Some((&m, rest)) = starts.split_first() else {
            return Ok(());
        };
        if rest.is_empty() || self.group.is_some() || self.status.lock().role != Actor::Solo {
            return starts.iter().try_for_each(|&m| self.request(m));
        }
        self.tx
            .try_send(Request {
                m,
                also_play: rest.into(),
                at: None,
                retry: false,
                _sample: None,
            })
            .map_err(|_| anyhow!("Input queue full"))
    }
    /// Share a single approved load without advertising the library label.
    pub fn select_without_title(&self, m: Change) -> Result<()> {
        ensure!(m.op == Op::Select, "Choose a track");
        self.deliver(m, None, stage::Delivery::HideTitle)
    }
    pub fn submit(&self, m: Change, at: Option<u64>, retry: bool) -> Result<()> {
        let delivery = if retry {
            stage::Delivery::Retry
        } else {
            stage::Delivery::Once
        };
        self.deliver(m, at, delivery)
    }
    fn deliver(&self, m: Change, at: Option<u64>, delivery: stage::Delivery) -> Result<()> {
        ensure!(
            !matches!(m.op, Op::Ready | Op::Resume | Op::Retry),
            "Reserved operation"
        );
        ensure!(m.side < DECKS, "Invalid deck");
        if let Some(group) = &self.group {
            ensure!(at.is_none(), "Scripted input is unavailable in a room");
            let status = self.status.lock();
            ensure!(
                status.online,
                "Waiting for the room to catch up. Press again when live"
            );
            return group
                .try_send(stage::Local::Change(Box::new(m), delivery))
                .map_err(|_| anyhow!("Room input queue full"));
        }
        let sample = m
            .cut
            .and_then(|cut| self.live.lock().mix.retain_sample(&cut));
        self.tx
            .try_send(Request {
                m,
                also_play: Box::default(),
                at,
                retry: delivery == stage::Delivery::Retry,
                _sample: sample,
            })
            .map_err(|_| anyhow!("Input queue full"))
    }
    pub fn interrupt(&self) {
        self.cut.store(true, Ordering::Release)
    }
    /// Pause only this rehearsal client's ordered message processing. The
    /// room, sockets, device and recorder all continue in real time.
    pub fn delay_receiver(&self, delay: Duration) -> Result<()> {
        self.group
            .as_ref()
            .context("No shared room")?
            .try_send(stage::Local::DelayReceiver(
                delay.min(Duration::from_millis(250)),
            ))
            .map_err(|_| anyhow!("Room input queue full"))
    }
    pub fn planned(&self) -> Board {
        self.live.lock().mix.forecast().2
    }
    pub fn change(&self, i: usize, op: Op, value: f64) -> Change {
        Change::new(i, op, value).on(&self.planned().decks[i])
    }
}

/// Use an uninterrupted running edit as a more precise time reference than a
/// ping. A change to a fader, EQ, or the other deck should land at the same
/// position on that edit on both machines. Never chase a clock by seeking it.
fn aligned_frame(base: u64, local: &Board, event: &Event) -> u64 {
    let changed = event.change.side;
    for i in (0..DECKS)
        .filter(|&i| i != changed)
        .chain(std::iter::once(changed))
    {
        // Do not use a follower that has just snapped to a scrubbed
        // source as an independent estimate of network time.
        if event.board.decks[i].follows(i)
            && event.board.decks[i].leader == changed
            && matches!(
                event.change.op,
                Op::Seek
                    | Op::EndScrub
                    | Op::Touch
                    | Op::LetGo
                    | Op::Nudge
                    | Op::Grid
                    | Op::CueLoop
                    | Op::TempoMaster
                    | Op::Sync
            )
        {
            continue;
        }
        if (i == changed || (event.change.partner.is_some() && i == event.change.partner_side()))
            && matches!(
                event.change.op,
                Op::Play
                    | Op::Select
                    | Op::Split
                    | Op::CopyDeck
                    | Op::Ready
                    | Op::Seek
                    | Op::Nudge
                    | Op::Keyboard
                    | Op::Wheel
                    | Op::Scrub
                    | Op::ScrubTo
                    | Op::EndScrub
                    | Op::Touch
                    | Op::LetGo
                    | Op::Reverse
                    | Op::LoopOut
                    | Op::ResizeLoop
                    | Op::Jump
                    | Op::BeatJump
                    | Op::CueLoop
                    | Op::CueOn
                    | Op::CueOff
                    | Op::ReturnCue
                    | Op::Sync
                    | Op::Loop
                    | Op::Resume
            )
        {
            continue;
        }
        let a = &local.decks[i];
        let b = &event.board.decks[i];
        if a.playing
            && (b.playing || (i == changed && event.change.op == Op::Pause))
            && a.jog.straight()
            && b.jog.straight()
            && !a.looping()
            && !b.looping()
            && a.id == b.id
            && a.rev == b.rev
            && a.starts == b.starts
        {
            let frames = ((b.pos - a.pos) / local.speed(i)).round() as i64;
            let at = base.saturating_add_signed(frames);
            if at.abs_diff(event.at) <= RATE as u64 {
                return at;
            }
        }
    }
    event.at
}

// Reserve enough time for both outputs to render the same command. A single
// fast echo after a spike does not imply that the following command is safe.
// Keep the last four round trips (about 2.4 seconds). Nothing here drives
// offline playback, chooses a start, or snaps a gesture to a beat.
#[derive(Default)]
struct LeadWindow {
    samples: [u64; 4],
    cursor: usize,
}
impl LeadWindow {
    fn observe(&mut self, round_trip: u64, previous: u64) -> u64 {
        self.samples[self.cursor] = round_trip.min(14400);
        self.cursor = (self.cursor + 1) % self.samples.len();
        let high = *self.samples.iter().max().unwrap();
        let target = (high * 5 / 4 + 576).clamp(768, 14400);
        // Decrease the delay by at most 12 ms per ping once the initial
        // estimate has converged. A stable local link settles at 16 ms.
        let step = if self.samples.contains(&0) { 1920 } else { 576 };
        target.max(previous.saturating_sub(step))
    }
}

// A local selection with revision zero is a new gesture. Number it once, before
// the first send, even when the display or the host has not caught up yet.
// Numbered requests and late network packets must keep their original revision.
fn number_selection(m: &mut Change, issued: &mut [u64; DECKS], board: &Board) -> Result<()> {
    let last = &mut issued[m.side];
    if m.rev == 0 {
        m.rev = board.decks[m.side]
            .rev
            .max(*last)
            .checked_add(1)
            .context("Selection counter exhausted")?;
    }
    *last = (*last).max(m.rev);
    Ok(())
}

type Completed = (usize, Deck, LoadJob, Result<Arc<Clip>>);
struct Coordinator {
    live: Arc<LiveMutex>,
    lib: Library,
    pipe: Option<Pipe>,
    role: Actor,
    status: Arc<Mutex<Status>>,
    rx: Receiver<Request>,
    stop: Arc<AtomicBool>,
    ticket: u64,
    issued: [u64; DECKS],
    peer_len: [Option<usize>; DECKS],
    local: [Option<Arc<Clip>>; DECKS],
    faults: Faults,
    interest: [Interest; DECKS],
    jobs: Sender<(usize, Deck, LoadJob)>,
    results: Receiver<Completed>,
    online: bool,
    ever: bool,
    lead: u64,
    window: LeadWindow,
    offset: i64,
    waits: Vec<Wait>,
    /// Where the waiting places stand.
    followed: u64,
    streaming: bool,
}
#[cfg(test)]
mod timing_tests {
    use super::*;
    #[test]
    fn quick_loads_get_distinct_revisions_without_renumbering_old_messages() {
        let mut issued = [0; DECKS];
        let mut b = Board::default();
        b.decks[0].rev = 3;
        let mut first = Change::new(0, Op::Select, 0.);
        let mut second = first;
        number_selection(&mut first, &mut issued, &b).unwrap();
        number_selection(&mut second, &mut issued, &b).unwrap();
        assert_eq!((first.rev, second.rev), (4, 5));
        number_selection(&mut first, &mut issued, &b).unwrap();
        assert_eq!(first.rev, 4);
        assert_eq!(issued, [5, 0, 0, 0, 0, 0, 0, 0]);
        b.decks[0].rev = 10; // Deck returned after a handoff.
        let mut next = Change::new(0, Op::Select, 0.);
        number_selection(&mut next, &mut issued, &b).unwrap();
        assert_eq!(next.rev, 11);
        b.decks[0].rev = u64::MAX;
        let mut again = Change::new(0, Op::Select, 0.);
        assert!(number_selection(&mut again, &mut issued, &b).is_err());
    }
    #[test]
    fn isolated_delay_spike_is_held_then_releases_on_a_quiet_link() {
        let mut window = LeadWindow::default();
        let mut lead = 8640;
        for _ in 0..12 {
            lead = window.observe(120, lead)
        }
        assert_eq!(lead, 768);
        lead = window.observe(8200, lead);
        assert_eq!(lead, 10826);
        for _ in 0..3 {
            lead = window.observe(120, lead);
            assert_eq!(lead, 10826)
        }
        assert_eq!(window.observe(120, lead), 10250);
        for _ in 0..25 {
            lead = window.observe(120, lead)
        }
        assert_eq!(lead, 768);
        assert_eq!(window.observe(u64::MAX, lead), 14400);
    }
    #[test]
    fn playing_edit_ties_both_action_clocks_together() {
        let mut local = Board::default();
        local.decks[0] = Deck {
            id: Id([3; 32]),
            rev: 3,
            playing: true,
            pos: 25440.,
            starts: 1,
            pitch: 5.,
            length: 500000,
            ..Default::default()
        };
        let mut host = local;
        host.advance(4800);
        let mut event = Event {
            at: 65000,
            seq: 2,
            who: Actor::Friend,
            change: Change::new(1, Op::Play, 0.),
            board: host,
        };
        assert_eq!(aligned_frame(60000, &local, &event), 64800);
        event.at = 64600;
        assert_eq!(aligned_frame(60000, &local, &event), 64800);
        event.change = Change::new(0, Op::Pause, 0.);
        event.board.decks[0].playing = false;
        assert_eq!(aligned_frame(60000, &local, &event), 64800);
        event.board = host;
        for op in [Op::Seek, Op::BeatJump, Op::CueLoop] {
            event.change = Change::new(0, op, 1.);
            event.board.decks[0].pos = 40800.;
            assert_eq!(
                aligned_frame(60000, &local, &event),
                64600,
                "Discontinuity {op:?}"
            );
        }
        event.change = Change::new(1, Op::Select, 0.);
        event.board.decks[0].rev += 1;
        assert_eq!(aligned_frame(60000, &local, &event), 64600);
        event.board = host;
        local.decks[0].loop_out = 35000.;
        assert_eq!(aligned_frame(60000, &local, &event), 64600);
    }
}

#[cfg(test)]
mod polled_tests {
    use super::*;
    #[test]
    fn missing_grid_refuses_auto_sync_without_blocking_a_polled_load() {
        let lib = Library::default();
        let id = Id([8; 32]);
        let marks = Marks {
            bpm: 109.,
            ..Default::default()
        };
        lib.entries.write().insert(
            id,
            Entry {
                id,
                path: "untimed.wav".into(),
                title: String::new(),
                artist: String::new(),
                key: String::new(),
                marks,
                tagged: true,
                has_grid: false,
                meta: Default::default(),
            },
        );
        let s = Session::polled(lib.clone(), Live::default(), Faults::default());
        let mut change = Change::select(0, id, marks, 0);
        change.has_grid = Some(false);
        change.load.sync = true;
        s.request(change).unwrap();
        s.pump();
        lib.remember(Arc::new(Clip::new(id, vec![[0.1; 2]; 48000])));
        s.pump();
        s.pump();
        let d = s.planned().decks[0];
        assert!(d.ready() && !d.sync);
        assert!(s.status.lock().message.contains("no beat grid"));
    }

    #[test]
    fn a_polled_load_waits_for_its_clip_or_its_refusal() {
        let lib = Library::default();
        let mut ids = vec![];
        for n in 0..2u8 {
            let id = Id([n + 1; 32]);
            lib.entries.write().insert(
                id,
                Entry {
                    id,
                    path: "only in the browser.wav".into(),
                    title: String::new(),
                    artist: String::new(),
                    key: String::new(),
                    marks: Marks::default(),
                    tagged: true,
                    has_grid: false,
                    meta: Default::default(),
                },
            );
            ids.push(id);
        }
        let s = Session::polled(lib.clone(), Live::default(), Faults::default());
        for (side, id) in ids.iter().enumerate() {
            s.request(Change::select(side, *id, Marks::default(), 0))
                .unwrap();
        }
        for _ in 0..3 {
            s.pump();
        }
        assert_eq!(s.wanted(), ids);
        assert!(s.planned().decks.iter().all(|d| !d.ready()));
        lib.remember(Arc::new(Clip::new(ids[0], vec![[0.1; 2]; 48000])));
        s.refuse(ids[1], "Reconnect your music folder".into());
        s.pump();
        s.pump();
        assert!(s.wanted().is_empty());
        let b = s.planned();
        assert!(b.decks[0].ready() && b.decks[0].length == 48000);
        assert!(!b.decks[1].ready());
        assert!(
            s.status
                .lock()
                .message
                .contains("Reconnect your music folder")
        );
        lib.release();
        assert!(lib.cached(ids[0]).is_some(), "a deck holds it");
    }
}
