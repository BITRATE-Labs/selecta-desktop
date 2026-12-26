//! Both local practice and shared rooms submit changes through the same host rules.
mod library;
mod link;
#[cfg(not(target_arch = "wasm32"))]
pub mod logs;
pub mod playlists;
pub mod scheduler;
pub mod stage;
pub mod version;
use anyhow::{Context, Result, anyhow, bail, ensure};
use crossbeam_channel::{Receiver, Sender, bounded};
pub use library::Library;
use library::{Interest, LoadJob};
use link::{Incoming, Pipe, Wire};
use parking_lot::Mutex;
use selecta_engine::{take::Live, *};
use serde::Serialize;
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
}
#[derive(Clone)]
struct Request {
    m: Change,
    at: Option<u64>,
    retry: bool,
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
    pub live: Arc<Mutex<Live>>,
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
        let Some(polled) = &self.polled else { return };
        let Polled {
            worker,
            work,
            waiting,
            refused,
        } = &mut *polled.lock();
        while let Ok(job) = work.try_recv() {
            waiting.push(job);
        }
        let mut i = 0;
        while i < waiting.len() {
            let (_, d, job) = &waiting[i];
            let refusal = refused.iter().find(|(id, _)| *id == d.id);
            if job.current() && refusal.is_none() && worker.lib.cached(d.id).is_none() {
                i += 1;
                continue;
            }
            let (side, d, job) = waiting.swap_remove(i);
            let result = match refusal {
                Some((_, why)) if job.current() => Err(anyhow!("{why}")),
                _ => job.prepare(&worker.lib),
            };
            if let Err(e) = worker.complete((side, d, job, result)) {
                worker.notice(e.to_string());
            }
        }
        refused.clear();
        loop {
            let result = if let Ok(r) = worker.rx.try_recv() {
                worker.request(r)
            } else if let Ok((side, d, job)) = work.try_recv() {
                waiting.push((side, d, job));
                continue;
            } else {
                break;
            };
            if let Err(e) = result {
                worker.notice(e.to_string());
            }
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
        let live = Arc::new(Mutex::new(live));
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
        if side < DECKS
            && let Some(group) = &self.group
        {
            let hints = std::array::from_fn(|i| positions.get(i).copied());
            let _ = group.try_send(stage::Local::BufferHints(side, id, rev, hints));
        }
    }
    pub fn request(&self, m: Change) -> Result<()> {
        self.submit(m, None, false)
    }
    pub fn submit(&self, m: Change, at: Option<u64>, retry: bool) -> Result<()> {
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
            if matches!(
                m.op,
                Op::Play | Op::CueOn | Op::Keyboard | Op::Scrub | Op::ScrubTo
            ) && status
                .group
                .as_ref()
                .is_some_and(|g| g.decks[m.side].as_ref().is_some_and(|d| d.waiting))
            {
                bail!("Preparing the selected beat. Press again once ready")
            }
            return group
                .try_send(stage::Local::Change(Box::new(m), retry))
                .map_err(|_| anyhow!("Room input queue full"));
        }
        self.tx
            .try_send(Request { m, at, retry })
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
    live: Arc<Mutex<Live>>,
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
}
impl Coordinator {
    fn run(&mut self) {
        self.status.lock().control_scheduled = scheduler::playback();
        let mut ping = Instant::now();
        let inbox = self
            .pipe
            .as_ref()
            .map(|p| p.inbox.clone())
            .unwrap_or_else(crossbeam_channel::never);
        while !self.stop.load(Ordering::Acquire) {
            let result = crossbeam_channel::select! {
                recv(self.rx)->x=>match x{Ok(r)=>self.request(r),Err(_)=>break},
                recv(inbox)->x=>match x{Ok(msg)=>self.incoming(msg),Err(_)=>break},
                recv(self.results)->x=>match x{Ok(outcome)=>self.complete(outcome),Err(_)=>break},
                default(Duration::from_millis(20))=>Ok(())
            };
            if let Err(e) = result {
                self.notice(e.to_string());
            }
            if self.role != Actor::Solo
                && self.online
                && ping.elapsed() >= Duration::from_millis(600)
            {
                let frame = self.live.lock().mix.frame;
                let _ = self.send(Wire::Clock(frame));
                ping = Instant::now();
            }
        }
    }
    fn notice(&self, text: String) {
        if self.faults.scripted {
            eprintln!(
                "notice {:?} frame {}: {text}",
                self.role,
                self.live.lock().mix.frame
            );
        }
        let mut s = self.status.lock();
        s.notice += 1;
        s.message = text;
        s.blocked += 1;
    }
    fn send(&self, w: Wire) -> Result<()> {
        self.pipe
            .as_ref()
            .context("Offline")?
            .out
            .try_send(w)
            .map_err(|_| anyhow!("Connection queue full"))
    }
    fn planned(&self) -> Board {
        self.live.lock().mix.forecast().2
    }
    fn request(&mut self, mut r: Request) -> Result<()> {
        ensure!(
            self.online,
            "Waiting for your friend to reconnect. Press again after reconnecting"
        );
        if r.m.op == Op::Select {
            let board = self.planned();
            number_selection(&mut r.m, &mut self.issued, &board)?;
        }
        if self.role == Actor::Friend {
            self.ticket += 1;
            self.send(Wire::Request {
                ticket: self.ticket,
                change: r.m,
                at: r.at,
            })?;
            if r.retry {
                self.send(Wire::Request {
                    ticket: self.ticket,
                    change: r.m,
                    at: r.at,
                })?;
            }
            Ok(())
        } else {
            self.commit(self.role, r.m, r.at)
        }
    }
    fn commit(&mut self, who: Actor, m: Change, target: Option<u64>) -> Result<()> {
        ensure!(
            m.side < DECKS
                && (!matches!(m.op, Op::Ready | Op::Retry | Op::Resume) || who == Actor::System),
            "Invalid control"
        );
        ensure!(
            self.faults.scripted || target.is_none(),
            "Scheduling disabled"
        );
        let mut live = self.live.lock();
        let mix = &mut live.mix;
        let (base, seq, mut board, mut clips) = mix.forecast();
        let m = m.resolve(&board);
        let lead = if self.role == Actor::Solo || self.faults.scripted {
            0
        } else {
            // A quantized tap already waits for a grid line. Reserve about
            // one outbound leg for the commit instead of another full RTT.
            if m.next_beat && board.decks.iter().any(|d| d.playing) {
                (self.lead / 2 + 240).min(self.lead)
            } else {
                self.lead
            }
        };
        let mut at = target.unwrap_or((mix.frame + lead).max(base));
        ensure!(
            at >= base,
            "Missed the scheduled beat by {} frames",
            base.saturating_sub(at)
        );
        board.advance(at - base);
        if m.next_beat {
            ensure!(
                target.is_none() && matches!(m.op, Op::Play | Op::Pause | Op::Fader | Op::Low),
                "Only transport and mixer buttons can snap to the beat"
            );
            let wait = board.button_delay()?;
            at += wait;
            board.advance(wait);
        }
        let previous = board;
        board.apply(who, m)?;
        let side = m.side;
        if matches!(m.op, Op::Select | Op::Unload) {
            clips[side] = None;
        }
        if m.op == Op::Ready {
            clips[side] = self.local[side].clone();
        }
        if m.replaces_partner() {
            clips[m.partner_side()] = clips[side].clone();
        }
        let event = Event {
            at,
            seq: seq + 1,
            who,
            change: m,
            board,
        };
        mix.queue(Prepared { event, clips })?;
        drop(live);
        self.notify_sync(&previous, &board);
        if m.replaces_partner() {
            let dest = m.partner_side();
            self.interest[dest] = Interest::default();
            self.local[dest] = self.local[side].clone();
            self.peer_len[dest] = Some(board.decks[side].length);
            self.status.lock().loading_error[dest] = None;
        }
        if self.role == Actor::Host && self.online {
            self.send(Wire::Commit(event))?;
        }
        if matches!(m.op, Op::Select | Op::Unload) {
            self.peer_len[side] = None;
            self.local[side] = None;
            self.begin(side, board.decks[side])?;
        }
        Ok(())
    }
    fn notify_sync(&self, before: &Board, after: &Board) {
        for (i, deck) in after.decks.iter().enumerate() {
            if deck.owner == Some(self.role)
                && let Some(text) = after.sync_notice(before, i)
            {
                self.notice(text);
            }
        }
    }
    fn load_error(&self, i: usize, d: Deck, message: String) {
        self.status.lock().loading_error[i] = Some((d.id, d.rev, message.clone()));
        self.notice(message);
    }
    fn begin(&mut self, i: usize, d: Deck) -> Result<()> {
        self.interest[i] = Interest::default();
        self.status.lock().loading_error[i] = None;
        if d.id == Id::default() {
            return Ok(());
        }
        if self.lib.lookup(d.id).is_err() {
            if self.role != Actor::Solo {
                self.send(Wire::Ready {
                    side: i,
                    id: d.id,
                    rev: d.rev,
                    len: 0,
                })?;
            }
            // Ready(len=0) already told the other side that this copy is missing.
            // Keep the local explanation here even when a friend selected the edit.
            self.load_error(i,d,format!(
                "Deck {} needs the exact edit {} on this computer. Match the file, then load again",
                NAMES[i],
                &d.id.to_string()[..10]
            ));
            return Ok(());
        }
        if let Some(c) = self.lib.cached(d.id) {
            return self.completed_side(i, d, Ok(c));
        }
        self.jobs
            .try_send((i, d, self.interest[i].job(d.id)))
            .map_err(|_| anyhow!("Loading queue full. Select again"))
    }
    fn complete(&mut self, (i, d, job, res): Completed) -> Result<()> {
        // Two decks can have the same edit and revision. A cancelled worker
        // belongs only to the deck which requested it.
        let current = self.planned().decks[i];
        if job.current() && d.id == current.id && d.rev == current.rev && !current.ready() {
            return self.completed_side(i, d, res);
        }
        self.status.lock().stale += 1;
        Ok(())
    }
    fn completed_side(&mut self, i: usize, d: Deck, res: Result<Arc<Clip>>) -> Result<()> {
        let len = res.as_ref().map_or(0, |c| c.data.len());
        if self.role == Actor::Friend || (self.role == Actor::Host && len == 0) {
            self.send(Wire::Ready {
                side: i,
                id: d.id,
                rev: d.rev,
                len,
            })?;
        }
        match res {
            Ok(clip) => self.local[i] = Some(clip),
            Err(error) => {
                self.load_error(i, d, format!("Could not prepare this edit. {error}"));
                return Ok(());
            }
        }
        self.ready(i)
    }
    fn ready(&mut self, i: usize) -> Result<()> {
        if self.role == Actor::Friend || !self.online {
            return Ok(());
        }
        let d = self.planned().decks[i];
        if d.ready() {
            return Ok(());
        }
        if let Some(c) = &self.local[i]
            && d.id == c.id
        {
            let len = c.data.len();
            if self.role == Actor::Host {
                let Some(other) = self.peer_len[i] else {
                    return Ok(());
                };
                if other != len {
                    self.load_error(
                        i,
                        d,
                        "Playable ranges differ. Both DJs need the same edit".into(),
                    );
                    self.send(Wire::Ready {
                        side: i,
                        id: d.id,
                        rev: d.rev,
                        len: 0,
                    })?;
                    return Ok(());
                }
            }
            let mut ready = Change::new(i, Op::Ready, len as f64).on(&d);
            // Only an untouched local edit gets a first grid automatically.
            // A room uses the one grid explicitly sent with the selected edit.
            if self.role == Actor::Solo {
                ready.marks = self.lib.draft_for(d);
            }
            self.commit(Actor::System, ready, None)?;
        }
        Ok(())
    }
    fn online(&mut self) {
        self.online = true;
        let mut s = self.status.lock();
        s.online = true;
        if self.ever {
            s.reconnects += 1
        }
        self.ever = true;
    }
    fn incoming(&mut self, input: Incoming) -> Result<()> {
        let host = self.role == Actor::Host;
        match input {
            Incoming::Connected(class) if host => {
                self.status.lock().socket_scheduled = class;
                let (now, pending) = {
                    let m = &self.live.lock().mix;
                    (
                        Event {
                            at: m.frame,
                            seq: m.seq,
                            who: Actor::System,
                            change: Change::new(0, Op::Resume, 0.),
                            board: m.board,
                        },
                        m.pending().collect(),
                    )
                };
                self.send(Wire::State {
                    now,
                    pending,
                    ticket: self.ticket,
                })?;
                self.online();
                self.peer_len = [None; DECKS];
            }
            Incoming::Connected(class) => self.status.lock().socket_scheduled = class,
            Incoming::Lost => {
                self.online = false;
                self.status.lock().online = false;
            }
            Incoming::Fault(e) => bail!("Link interrupted. Retrying automatically ({e})"),
            Incoming::Packet(w) => match *w {
                Wire::State {
                    now,
                    pending,
                    ticket,
                } if !host => {
                    self.ticket = self.ticket.max(ticket);
                    let local = self.live.lock().mix.frame;
                    self.offset = if self.faults.scripted {
                        0
                    } else {
                        local as i64 - now.at as i64
                    };
                    let (_, seq, _, _) = self.live.lock().mix.forecast();
                    if now.seq > seq {
                        self.receive(now)?;
                    }
                    for e in pending {
                        if e.seq > seq {
                            self.receive(e)?;
                        }
                    }
                    self.online();
                    for (i, d) in self.planned().decks.into_iter().enumerate() {
                        if d.id != Id::default() && !d.ready() {
                            self.begin(i, d)?
                        }
                    }
                    self.send(Wire::Clock(local))?;
                }
                Wire::Request { ticket, change, at } if host => {
                    if ticket <= self.ticket {
                        self.status.lock().stale += 1;
                        return Ok(());
                    }
                    self.ticket = ticket;
                    if let Err(e) = self.commit(Actor::Friend, change, at) {
                        self.send(Wire::Error(e.to_string()))?;
                    }
                }
                Wire::Commit(e) if !host => self.receive(e)?,
                Wire::Ready { side, id, rev, len } => {
                    ensure!(side < DECKS, "Invalid deck");
                    let d = self.planned().decks[side];
                    if d.rev != rev || d.id != id || d.ready() {
                        self.status.lock().stale += 1;
                        return Ok(());
                    }
                    if len == 0 {
                        self.load_error(side,d,format!(
                            "Deck {} blocked. The other computer needs the exact edit {} in its crate",
                            NAMES[side],
                            &id.to_string()[..10]
                        ));
                        return Ok(());
                    }
                    if host {
                        self.peer_len[side] = Some(len);
                        self.ready(side)?;
                    }
                }
                Wire::Clock(t) => {
                    self.send(Wire::Echo(t, self.live.lock().mix.frame, self.lead))?
                }
                Wire::Echo(t, there, peer_lead) => {
                    let here = self.live.lock().mix.frame;
                    let rtt = here.saturating_sub(t);
                    if !host && !self.faults.scripted && rtt < 24000 {
                        let candidate = (here - rtt / 2) as i64 - there as i64;
                        self.offset = (self.offset * 3 + candidate) / 4;
                    }
                    let mut s = self.status.lock();
                    s.rtt_ms = rtt as f64 / 48.;
                    self.lead = if host {
                        self.window.observe(rtt, self.lead)
                    } else {
                        peer_lead.clamp(768, 14400)
                    };
                    s.lead_ms = self.lead as f64 / 48.;
                    s.offset = self.offset;
                }
                Wire::Error(e) => self.notice(e),
                _ => bail!("Unexpected room packet"),
            },
        }
        Ok(())
    }
    fn receive(&mut self, mut e: Event) -> Result<()> {
        ensure!(e.change.side < DECKS, "Invalid deck");
        let (base, seq, board, mut clips) = self.live.lock().mix.forecast();
        if e.seq <= seq {
            self.status.lock().stale += 1;
            return Ok(());
        }
        if e.change.op != Op::Resume && e.seq != seq + 1 {
            self.status.lock().missed += 1;
            if let Some(pipe) = &self.pipe {
                pipe.cut.store(true, Ordering::Release);
            }
            bail!("Control gap. Reconnecting to restore state")
        }
        e.at = e.at.saturating_add_signed(self.offset);
        if !self.faults.scripted && e.change.op != Op::Resume {
            e.at = aligned_frame(base, &board, &e);
        }
        if base > self.live.lock().mix.frame {
            e.at = e.at.max(base)
        }
        if e.change.replaces_partner() {
            let side = e.change.side;
            let dest = e.change.partner_side();
            clips[dest] = clips[side].clone();
            self.interest[dest] = Interest::default();
            self.local[dest] = clips[side].clone();
            self.status.lock().loading_error[dest] = None;
        }
        for (i, d) in e.board.decks.iter().enumerate() {
            if !d.ready() {
                clips[i] = None;
                continue;
            }
            if clips[i].as_ref().is_none_or(|c| c.id != d.id) {
                clips[i] = self.local[i]
                    .as_ref()
                    .filter(|c| c.id == d.id)
                    .cloned()
                    .or_else(|| self.lib.cached(d.id));
            }
        }
        let p = Prepared { event: e, clips };
        self.live.lock().mix.queue(p)?;
        self.notify_sync(&board, &e.board);
        self.status.lock().deltas += 1;
        for (i, d) in e.board.decks.iter().enumerate() {
            if d.rev != board.decks[i].rev && !d.ready() {
                self.local[i] = None;
                self.begin(i, *d)?;
            }
        }
        Ok(())
    }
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
