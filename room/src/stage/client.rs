use super::*;
mod exact;
mod handoff;
mod messages;
mod own;
mod supply;
mod timeline;
use rejoin::Clips;
use selecta_engine::take::{Recorder, RoomClock};
use socket::{Input, Port};
pub(super) mod polled;
pub use polled::{Action, PolledRoom};
enum Done {
    Source(Key, LoadJob, Result<Arc<Clip>>),
    Warm(u64, Result<Box<Mixer>>),
    /// A step of `Client::replay`, with the pair it began on.
    Exact(u64, Result<Box<rejoin::Warm>>),
    Handoff(Epoch, Result<handoff::PreparedLink>),
    Own(LoadJob, Result<own::Step>),
}
struct SessionLink {
    pair: u64,
    control: Port,
    bulk: Port,
}

impl SessionLink {
    fn send_annotation(&self, message: Annotation) -> Result<()> {
        // A completed stroke is one bounded board edit. Dropping it with
        // disposable pointer positions leaves a gap in a multi-stroke mark.
        if message.extended() || message.drawing() {
            return self.control.send(&Msg::Annotate(message));
        }
        self.control
            .pointer(&socket::pack(&Msg::Annotate(message))?);
        Ok(())
    }
}

/// The sound stopped, or the mix fell behind the room: from the first
/// silence until a second without one. Logged as one line, or as one every
/// ten seconds while it lasts.
#[derive(Default)]
struct Stall {
    /// When it began and when it was last seen.
    seen: Option<(f64, f64)>,
    /// When this catching up began.
    since: Option<f64>,
    /// Frames silent and frames mixed unheard, before it and as last read.
    before: [u64; 2],
    counts: [u64; 2],
    behind: u64,
}
impl Stall {
    fn line(&self, end: &str) -> Option<String> {
        let (from, to) = self.seen?;
        let [silent, skipped] = [0, 1].map(|i| (self.counts[i] - self.before[i]) / 48);
        Some(format!(
            "room: sound stalled, silent for {silent} ms within {:.0} ms, {} ms behind the room, skipped {skipped} ms, {end}",
            to - from,
            self.behind / 48
        ))
    }
    fn report(&mut self, end: &str) {
        self.line(end).into_iter().for_each(crate::log);
        self.seen = None;
        self.before = self.counts;
        self.behind = 0;
    }
}
struct LocalSource {
    // Dropping this handle cancels this exact job, even for repeated loads of one file.
    _interest: Interest,
    preview: Option<LoadJob>,
    problem: Option<&'static str>,
}

struct Client {
    library_mail: Arc<Mutex<LibraryMail>>,
    studio_sent: [Option<StudioReport>; DECKS],
    route: Route,
    name: String,
    profile: Option<Profile>,
    cookie: Cookie,
    lib: Library,
    live: Arc<LiveMutex>,
    status: Arc<Mutex<Status>>,
    stop: Arc<AtomicBool>,
    cut: Arc<AtomicBool>,
    rx: Receiver<Local>,
    done: Sender<Done>,
    results: Receiver<Done>,
    jobs: Sender<(Key, LoadJob)>,
    previews: Sender<(Key, LoadJob)>,
    // Releasing delay lines can take several clock intervals on Windows.
    // Desktop loaders do this between jobs, outside the timing thread.
    retired: Option<Sender<Box<Mixer>>>,
    /// Drawing a received waveform may wait for a loader. Publishing
    /// its audio and confirming the next clock message must not wait.
    waveforms: Option<Sender<(std::sync::Weak<Clip>, usize)>>,
    /// None without threads.
    own_jobs: Option<Sender<own::Job>>,
    own: HashMap<Id, own::Own>,
    /// Pages and bytes of each track that came over the wire.
    fetched: HashMap<Key, (usize, u64)>,
    delay: Duration,
    omit_pulse: Option<fn(u64) -> bool>,
    unreachable_first_clock: bool,
    ticket: u64,
    issued: [u64; DECKS],
    approved: BTreeMap<u64, (Id, bool)>,
    sample_offers: BTreeMap<u64, Arc<Clip>>,
    authorized: HashMap<Key, LocalSource>,
    sources: Clips,
    /// Approved sources whose files are still coming from a linked computer.
    streams: HashMap<Key, supply::Stream>,
    clips: Clips,
    specs: HashMap<Key, Spec>,
    role: Actor,
    connected: bool,
    history: Vec<Move>,
    syncing: bool,
    waiting: VecDeque<Prepared>,
    playout: Playout,
    buffer_at: u64,
    last_progress: f64,
    last_pulse: f64,
    /// The last report on the control socket, which also carries the moves.
    /// `last_pulse` can be newer: a copy may come on the audio socket.
    heard: f64,
    /// Silences of the control socket that are over.
    stalled: f64,
    stall: Stall,
    ahead: ahead::Ahead,
    /// The clock is on another network, or a rehearsal says so: its messages
    /// can be late.
    far: bool,
    /// The mix up to the last frame known when the connection ended.
    kept: Option<Box<Mixer>>,
    /// Since when, and the most frames this mix was behind the room.
    lag: (f64, u64),
    welcomed: bool,
    ended: Option<Exit>,
    transfer: handoff::Transfer,
    /// Milliseconds on this computer's clock: since `epoch` on the desktop,
    /// or the page's time (`given`) for a member without threads.
    epoch: Option<Instant>,
    given: f64,
    /// Without threads (a web page): the caller drives the loaders
    /// and opens a handoff's sockets.
    polled: bool,
    /// The join's warm-up: its pair, when it began, whether a slow join was
    /// logged, and the mixer.
    warm: Option<(u64, f64, bool, rejoin::Warm)>,
    /// The room's exact mix, catching up behind a late join's settled one.
    replay: Option<exact::Replay>,
    /// A page's wait for the moves to mix it from.
    older: Option<exact::Older>,
    dialing: Option<(Epoch, Route, Cookie)>,
    /// Each continuous mixer control's last send and its newest unsent move.
    settling: Vec<(Op, usize, f64, Option<Change>)>,
    /// This DJ's mic, from the audio callback.
    speech: (Sender<Speech>, Receiver<Speech>),
    coder: Coder,
}
type Speech = (u64, [i16; SPOKEN]);
/// A continuous mixer control sends at most one move per this many ms. A
/// 14-bit controller reports a fader sweep as hundreds of positions a second.
const SETTLE_MS: f64 = 30.;
/// A jog wheel and a tempo fader are heard as they move. A wheel move lasts at
/// least 25 ms, so the next one is there in time.
const TURN_MS: f64 = 15.;
fn spacing(op: Op) -> f64 {
    if matches!(op, Op::Wheel | Op::Pitch) {
        TURN_MS
    } else {
        SETTLE_MS
    }
}
/// The move that stands for both. A wheel reports distances, which add up. Of
/// any other control only the newest position matters. None if the two are not
/// the same gesture.
fn merged(held: &Change, new: &Change) -> Option<Change> {
    if new.op != Op::Wheel {
        return Some(*new);
    }
    let same = (
        held.id,
        held.rev,
        held.input,
        held.rim_only,
        held.jog_breaks_sync,
    ) == (
        new.id,
        new.rev,
        new.input,
        new.rim_only,
        new.jog_breaks_sync,
    );
    let value = held.value + new.value;
    (same && value.abs() <= HZ).then_some(Change { value, ..*new })
}
pub(super) fn continuous(m: &Change) -> bool {
    matches!(
        m.op,
        Op::Fader
            | Op::Trim
            | Op::High
            | Op::Mid
            | Op::Low
            | Op::Color
            | Op::Pitch
            | Op::Cross
            | Op::Master
            | Op::SampleLevel
            | Op::BeatDepth
    )
}
/// "I have this whole track" (`usize::MAX`) or "count my pages individually"
/// (`usize::MAX - 1`) as a 64-bit desktop writes them, also from wasm32.
fn have_all(key: Key, local: bool, id: Id) -> Result<socket::Bytes> {
    let mut v = serde_json::to_value(Msg::Have(key, 0, id))?;
    v["Have"][1] = (u64::MAX - u64::from(!local)).into();
    Ok(Arc::from(serde_json::to_vec(&v)?))
}
/// How a room track got here, for the log. Never its title.
fn obtained(fetched: &HashMap<Key, (usize, u64)>, key: Key, how: &str) {
    let mb = fetched.get(&key).map_or(0, |f| f.1) as f64 / 1e6;
    crate::log(format!(
        "room: track {key} here: {how}, {mb:.1} MB received"
    ));
}
/// Mixing per step while joining: a fraction of a quantum's budget, so a
/// join never starves the audio callback that steps it.
const WARM_STEP: u64 = 4800;
/// A silent clock ends the connection when a silent socket would
/// (`Pump::connected`). A shorter stall is caught up with.
pub(super) const PAUSED_MS: f64 = 3000.;
/// Reports come every few milliseconds. This long without one is a stall.
const SILENT_MS: f64 = 100.;
/// Catching up for this long: this computer mixes too slowly. Rejoin.
pub(super) const CATCH_UP_MS: f64 = 10_000.;
/// Trouble that goes on is logged this often.
const STALL_LOG_MS: f64 = 10_000.;
fn span(ms: f64) -> Duration {
    Duration::from_secs_f64(ms.max(0.) / 1000.)
}
pub(super) fn open(
    lib: Library,
    route: Route,
    name: String,
    profile: Option<Profile>,
    faults: Faults,
) -> Result<Session> {
    let (session, mut client, work, background) =
        Client::new(lib, route, name, profile, faults, random());
    client.epoch = Some(Instant::now());
    let done = client.done.clone();
    let (retire, retired) = bounded(1);
    client.retired = Some(retire);
    let (draw, waveforms) = bounded(2 * media::DEPTH);
    client.waveforms = Some(draw);
    // Explicit loads come first. Measure audio already received for a deck
    // before spending the second loader on a speculative library preview.
    for worker in 0..2 {
        let work = work.clone();
        let retired = retired.clone();
        let waveforms = waveforms.clone();
        let low = if worker == 0 {
            crossbeam_channel::never()
        } else {
            background.clone()
        };
        let lib = client.lib.clone();
        let done = done.clone();
        thread::Builder::new()
            .name("room-prepare".into())
            .spawn(move || {
                loop {
                    let request = crossbeam_channel::select_biased! {
                        recv(work) -> msg => msg,
                        recv(retired) -> old => match old {
                            Ok(mix) => { drop(mix); continue; }
                            Err(_) => break,
                        },
                        recv(waveforms) -> job => match job {
                            Ok((clip, page)) => {
                                if let Some(clip) = clip.upgrade() {
                                    clip.measure(page);
                                }
                                continue;
                            }
                            Err(_) => break,
                        },
                        recv(low) -> msg => msg,
                    };
                    let Ok((key, job)) = request else { break };
                    if !job.claim() {
                        continue;
                    }
                    if faults.slow == Some(job.id) {
                        thread::sleep(Duration::from_millis(750));
                    }
                    let c = job.prepare(&lib);
                    if job.current() && done.send(Done::Source(key, job, c)).is_err() {
                        break;
                    }
                }
            })?;
    }
    client.own_jobs = Some(own::workers(&client.lib, &done)?);
    thread::Builder::new()
        .name("room-member".into())
        .spawn(move || client.run())?;
    Ok(session)
}
type Queue = Receiver<(Key, LoadJob)>;
impl Client {
    fn new(
        lib: Library,
        route: Route,
        name: String,
        profile: Option<Profile>,
        faults: Faults,
        cookie: Cookie,
    ) -> (Session, Self, Queue, Queue) {
        let (local, rx) = bounded(1024);
        let (tx, _) = bounded(1);
        let live = Arc::new(LiveMutex::new(Live::default()));
        live.lock().clock = Some(RoomClock::waiting());
        let status = Arc::new(Mutex::new(Status {
            role: Actor::Dj(0),
            invite: route.invite(),
            lead_ms: BUFFER as f64 / 48.,
            group: Some(View {
                clock: route.display(),
                network: route.network,
                phase: "Connecting".into(),
                prefetch: true,
                ..Default::default()
            }),
            ..Default::default()
        }));
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let session = Session {
            library_generation: NEXT.fetch_add(1, Ordering::Relaxed),
            library_mail: Default::default(),
            tx,
            live: live.clone(),
            status: status.clone(),
            stop: Default::default(),
            cut: Default::default(),
            group: Some(local),
            polled: None,
            room: None,
        };
        let (done, results) = bounded(32);
        let (jobs, work) = bounded::<(Key, LoadJob)>(16);
        let (previews, background) = bounded::<(Key, LoadJob)>(8);
        let client = Client {
            library_mail: session.library_mail.clone(),
            route,
            name,
            profile,
            cookie,
            lib,
            live,
            status,
            stop: session.stop.clone(),
            cut: session.cut.clone(),
            rx,
            done,
            results,
            jobs,
            previews,
            retired: None,
            waveforms: None,
            own_jobs: None,
            own: Default::default(),
            fetched: Default::default(),
            delay: faults.delay,
            omit_pulse: faults.omit_pulse,
            unreachable_first_clock: faults.unreachable_first_clock,
            ticket: 0,
            issued: [0; selecta_engine::DECKS],
            approved: Default::default(),
            sample_offers: Default::default(),
            authorized: Default::default(),
            sources: Clips::new(),
            streams: HashMap::new(),
            clips: Clips::new(),
            studio_sent: Default::default(),
            specs: Default::default(),
            role: Actor::Dj(0),
            connected: false,
            history: vec![],
            syncing: false,
            waiting: VecDeque::new(),
            playout: Playout::default(),
            buffer_at: 0,
            last_progress: 0.,
            last_pulse: 0.,
            heard: 0.,
            stalled: 0.,
            stall: Stall::default(),
            ahead: Default::default(),
            far: route.remote() || !faults.delay.is_zero(),
            kept: None,
            lag: (0., 0),
            welcomed: false,
            ended: None,
            transfer: Default::default(),
            epoch: None,
            given: 0.,
            polled: false,
            warm: None,
            replay: None,
            older: None,
            dialing: None,
            settling: vec![],
            // A second of it.
            speech: bounded(50),
            coder: Coder::default(),
        };
        (session, client, work, background)
    }
    fn now(&self) -> f64 {
        self.epoch
            .map_or(self.given, |e| e.elapsed().as_secs_f64() * 1000.)
    }
    fn run(&mut self) {
        self.status.lock().control_scheduled = scheduler::playback();
        let mut report = self.now() - 10_000.;
        while !self.stop.load(Ordering::Acquire) {
            let result = self.connect();
            if self.stop.load(Ordering::Acquire) {
                break;
            }
            let Some(wait) = self.closed(result, &mut report) else {
                break;
            };
            thread::sleep(wait)
        }
        self.stall.report("left the room");
    }
    /// After a connection ends: keep the incident, finish a recording if the
    /// room is over, and say whether the room ended (None) or how long to wait to rejoin.
    fn closed(&mut self, result: Result<()>, report: &mut f64) -> Option<Duration> {
        if let Err(e) = &result {
            let kind = e.downcast_ref::<InterruptionKind>().copied();
            let kind = kind.unwrap_or(InterruptionKind::Link);
            let phase = self.status.lock().group.as_ref().unwrap().phase.clone();
            self.stall.report("not recovered");
            crate::log(format!("room: interrupted ({kind:?}) while {phase}: {e}"));
        }
        {
            let was_open = self.ended.is_none();
            if let Err(err) = &result
                && let Some(problem) = err.downcast_ref::<Mismatch>()
            {
                self.ended = Some(match problem {
                    Mismatch::GuestTooOld => Exit::UpdateApp,
                    Mismatch::RoomTooOld => Exit::UpdateRoom,
                    _ => Exit::Incompatible,
                })
            }
            if self.route.remote()
                && !self.connected
                && let Err(err) = &result
                && err.is::<edge::Missing>()
            {
                self.ended = Some(Exit::Expired);
            }
            let (recorder, incident) = {
                let mut l = self.live.lock();
                let clock = l.clock.as_ref().unwrap();
                let incident = (clock.running && was_open).then(|| Interruption {
                    kind: result
                        .as_ref()
                        .err()
                        .and_then(|e| e.downcast_ref::<InterruptionKind>())
                        .copied()
                        .unwrap_or(InterruptionKind::Link),
                    frame: l.mix.frame,
                    recorded_frames: l.recorder.as_ref().map(|r| r.accepted_frames()),
                    confirmed_through: clock.through,
                    since_pulse_ms: (self.now() - self.last_pulse).max(0.) as u64,
                    held_frames: clock.held,
                    writer_failed: l.recorder.as_ref().is_some_and(|r| r.failed),
                });
                self.kept = self.ahead.stop();
                l.clock.as_mut().unwrap().running = false;
                // Otherwise the recording waits for the rejoin. The mixer
                // has stopped, so nothing is written meanwhile.
                let over = self.ended.is_some();
                (l.recorder.take_if(|_| over), incident)
            };
            if let Some(incident) = incident {
                let mut s = self.status.lock();
                if incident.recorded_frames.is_some() && !incident.writer_failed {
                    s.message = "Room connection lost. Still recording.".into();
                    s.notice += 1;
                }
                s.group.as_mut().unwrap().interruption = Some(incident);
            }
            if let Some(reason) = self.ended {
                let mut s = self.status.lock();
                s.online = false;
                s.invite.clear();
                let v = s.group.as_mut().unwrap();
                v.phase = reason.text().into();
                v.ended = Some(reason);
                v.ballot = None;
                v.people.clear();
                v.pointers.clear();
                v.transfers.clear();
                v.decks = Default::default();
                v.clips.clear();
                s.notice += 1;
                s.message = reason.text().into();
                drop(s);
                if let Some(rec) = recorder
                    && rec.close().is_err()
                {
                    self.notice("Could not finish the local recording");
                }
                return None;
            }
            self.phase("Reconnecting", false);
            if let Err(e) = result
                && self.now() - *report >= 4000.
            {
                self.notice("Room offline. Retrying");
                crate::log(format!("room: offline ({e})"));
                *report = self.now();
            }
            Some(Duration::from_millis(if self.route.remote() {
                1200
            } else {
                180
            }))
        }
    }
    /// The room's clock went back, or on by more than an hour, so its new
    /// sound can't follow on in the same recording.
    fn split(&self, rec: Recorder) {
        let automatic = rec.automatic;
        let s = self.status.clone();
        thread::spawn(move || {
            let result = rec.close();
            let mut s = s.lock();
            s.message = if result.is_err() {
                "Could not save the interrupted recording"
            } else if automatic {
                "The room restarted. Your recording is saved, and a new one starts with the music"
            } else {
                "The room restarted. Your recording is saved. Press Record to start another"
            }
            .into();
            s.notice += 1
        });
    }
    fn phase(&self, phase: &str, online: bool) {
        let mut s = self.status.lock();
        s.online = online;
        s.group.as_mut().unwrap().phase = phase.into()
    }
    fn notice(&self, message: impl ToString) {
        let mut s = self.status.lock();
        s.message = message.to_string();
        s.notice += 1;
        s.blocked += 1;
    }
    fn connect(&mut self) -> Result<()> {
        self.transfer = Default::default();
        let (tx, mut net) = bounded(1024);
        let (pair, control, bulk) = socket::dial(
            self.route,
            self.cookie,
            &self.name,
            self.profile.as_ref(),
            tx,
            self.delay,
        )?;
        let mut link = SessionLink {
            pair,
            control,
            bulk,
        };
        self.linked();
        while !self.stop.load(Ordering::Acquire) {
            if self.cut.swap(false, Ordering::AcqRel) {
                bail!("Link interrupted")
            }
            crossbeam_channel::select! {
                recv(self.rx)->m=>match m{
                    Ok(a)=>self.local(&link,a),
                    Err(_)=>break
                },
                recv(self.speech.1)->m=>self.speak(&link,m?)?,
                recv(self.results)->m=>self.complete(&link,m?)?,
                recv(net)->m=>self.input(&mut link,&mut net,m?)?,
                default(if self.busy() { Duration::ZERO } else { Duration::from_millis(20) })=>{}
            }
            if self.busy() {
                // Read every pulse and move before each step.
                while let Ok(m) = net.try_recv() {
                    self.input(&mut link, &mut net, m)?;
                }
                self.chase(&link)?;
            }
            self.settle(&link, false);
            self.serve_waiting(&link)?;
            self.periodic()?;
        }
        let _ = link.control.send(&Msg::Leave);
        thread::sleep(self.delay.min(Duration::from_millis(500)) + Duration::from_millis(12));
        Ok(())
    }
    /// A new pair of sockets has been admitted: start its join afresh.
    fn linked(&mut self) {
        self.status.lock().socket_scheduled = true;
        self.waiting.clear();
        self.history.clear();
        self.approved.clear();
        *self.library_mail.lock() = LibraryMail::default();
        self.sample_offers.clear();
        self.streams.values_mut().for_each(supply::Stream::reset);
        self.syncing = false;
        self.buffer_at = 0;
        self.welcomed = false;
        self.warm = None;
        self.replay = None;
        self.older = None;
        // The clock counts silences for the whole session.
        let counts = {
            let l = self.live.lock();
            let clock = l.clock.as_ref().unwrap();
            [clock.held, clock.recovered]
        };
        self.stall = Stall {
            before: counts,
            counts,
            ..Stall::default()
        };
        self.settling.clear();
        self.last_pulse = self.now();
        self.heard = self.last_pulse;
        self.rx.try_iter().for_each(drop);
    }
    fn pointers_enabled(&self) -> bool {
        let status = self.status.lock();
        status.online
            && status
                .group
                .as_ref()
                .is_some_and(|g| g.settings.cursors_allowed())
    }
    /// One press, load or room action from this desk.
    fn local(&mut self, link: &SessionLink, a: Local) {
        match a {
            Local::Pointer(_) if self.transfer.barrier || !self.pointers_enabled() => {}
            _ if self.transfer.barrier => {
                self.notice("The room clock is switching. Press again in a moment.")
            }
            a if self.status.lock().online => {
                let now = self.now();
                match &a {
                    // A quantised press is never merged with a move.
                    Local::Change(m, Delivery::Once)
                        if (continuous(m) || m.op == Op::Wheel) && !m.next_beat =>
                    {
                        // What is due leaves first: a distance is never lost.
                        self.settle(link, false);
                        let slot = self
                            .settling
                            .iter_mut()
                            .find(|s| (s.0, s.1) == (m.op, m.side));
                        match slot {
                            Some(s) if now - s.2 < spacing(m.op) => {
                                let both = s.3.map_or(Some(**m), |held| merged(&held, m));
                                if both.is_none() {
                                    self.settle(link, true);
                                    return self.local(link, a);
                                }
                                s.3 = both;
                                return;
                            }
                            Some(s) => *s = (m.op, m.side, now, None),
                            None => self.settling.push((m.op, m.side, now, None)),
                        }
                    }
                    Local::Pointer(_)
                    | Local::BufferHints(..)
                    | Local::React(..)
                    | Local::Annotate(_) => {}
                    // Every other action keeps its order after the moves before it.
                    _ => self.settle(link, true),
                }
                if let Err(e) = self.action(link, a) {
                    self.notice(e)
                }
            }
            _ => self.notice("Room resynchronizing. Press again when live"),
        }
    }
    fn action(&mut self, link: &SessionLink, a: Local) -> Result<()> {
        if !matches!(
            &a,
            Local::Pointer(_) | Local::BufferHints(..) | Local::React(..) | Local::Annotate(_)
        ) {
            self.ticket += 1;
        }
        let ticket = self.ticket;
        let preview = matches!(a, Local::Prime(..));
        let masked = matches!(a, Local::Change(_, Delivery::HideTitle));
        let mut card = |entry: Entry| {
            let id = entry.id;
            let mut c = Card::from_entry(entry);
            if masked {
                c.mask();
            } else {
                c.sound = self.lib.sound(id);
            }
            self.approved.insert(ticket, (id, preview));
            while self.approved.len() > 128 {
                self.approved.pop_first();
            }
            c
        };
        match a {
            Local::Library(to, body) => link.control.send(&Msg::Library(to, body)),
            Local::LibraryRequest(to, side, id, _, Some(replace), matched) => link
                .control
                .send(&Msg::LibraryReplace(to, side, id, replace, matched)),
            Local::LibraryRequest(to, side, id, rev, None, matched) => link
                .control
                .send(&Msg::LibraryRequest(to, side, id, rev, matched)),
            Local::LibraryApproval(requester, side, id) => {
                let entry = self.lib.lookup(id)?;
                let marks = Box::new(entry.marks);
                let has_grid = entry.gridded();
                let no_tempo = !entry.has_tempo();
                let card = Box::new(card(entry));
                link.control.send(&Msg::LibraryApproval {
                    ticket,
                    requester,
                    side,
                    card,
                    marks,
                    has_grid,
                    no_tempo,
                })
            }
            Local::BufferHints(side, id, rev, positions, regions) => {
                let supported = self
                    .status
                    .lock()
                    .group
                    .as_ref()
                    .and_then(|g| g.decks.get(side)?.as_ref())
                    .is_some_and(|d| d.card.id == id && !d.available_ranges.is_empty());
                if supported {
                    link.control.send(&Msg::BufferHints {
                        side,
                        id,
                        rev,
                        positions,
                        regions,
                    })?;
                }
                Ok(())
            }
            Local::Pointer(point) => {
                if let Ok(data) = socket::pack(&Msg::Pointer(point)) {
                    link.control.pointer(&data);
                }
                Ok(())
            }
            Local::DelayReceiver(delay) => {
                thread::sleep(delay);
                Ok(())
            }
            Local::Assign(index, previous, offer) => {
                let sample = if let Some((cut, clip, name)) = offer {
                    ensure!(
                        self.sample_offers.len() < 4,
                        "Wait for earlier samples to finish"
                    );
                    self.sample_offers.insert(ticket, clip);
                    Some((cut, name))
                } else {
                    None
                };
                link.control.send(&Msg::Assign {
                    ticket,
                    index,
                    previous,
                    sample,
                })
            }
            Local::Prime(id, reason) => link.control.send(&Msg::Prime {
                ticket,
                // Do not decode an entire long recording on a hover.
                card: id
                    .filter(|id| self.lib.arriving(*id).is_none())
                    .map(|id| self.lib.lookup(id))
                    .transpose()?
                    .map(card)
                    .filter(|c| c.frames <= 15 * 60 * RATE as usize),
                reason,
            }),
            Local::Lead(m) => link.control.send(&Msg::Lead(m)),
            Local::React(kind, None) => link.control.send(&Msg::React(kind)),
            Local::React(kind, Some(deck)) => {
                link.control
                    .pointer(&socket::pack(&Msg::ReactOn(kind, deck))?);
                Ok(())
            }
            Local::Annotate(message) => link.send_annotation(message),
            Local::Manage(m) => link.control.send(&Msg::Manage(m)),
            Local::Transport(press) => link.control.send(&Msg::Transport { ticket, press }),
            Local::Change(mut m, delivery) => {
                let label = if m.op == Op::Select {
                    number_selection(&mut m, &mut self.issued, &self.live.lock().mix.forecast().2)?;
                    Some(card(self.lib.loadable(m.id)?))
                } else {
                    None
                };
                let msg = Msg::Action {
                    ticket,
                    m,
                    card: label.map(Box::new),
                };
                link.control.send(&msg)?;
                if delivery == Delivery::Retry {
                    link.control.send(&msg)?
                }
                Ok(())
            }
        }
    }
    fn spec(&self, key: Key, clip: &Clip) -> Spec {
        Spec {
            key,
            id: clip.id,
            frames: clip.frames(),
            peaks: media::overview(clip),
            audio: None,
            grid: self.lib.first_grid(clip.id),
            match_gain: self.lib.match_gain(clip),
        }
    }
    fn retire(&self, mix: impl Into<Box<Mixer>>) {
        // A browser has no loader. Never wait for one or build up a backlog.
        if let Some(retired) = &self.retired {
            let _ = retired.try_send(mix.into());
        }
    }
    fn finish_source(
        &mut self,
        link: &SessionLink,
        key: Key,
        result: Result<Arc<Clip>>,
    ) -> Result<()> {
        let c = match result {
            Ok(c) => c,
            Err(e) => {
                let problem = crate::library::file_problem(&e);
                if let Some(source) = self.authorized.get_mut(&key) {
                    source.problem = problem;
                }
                if let Some(reason) = problem {
                    self.notice(reason);
                } else {
                    self.notice(format!("Could not prepare your track ({e})"));
                }
                return link.control.send(&Msg::Failed(key, String::new()));
            }
        };
        let spec = self.spec(key, &c);
        self.sources.insert(key, c);
        link.control.send(&Msg::Publish(spec))?;
        self.own_copies(link)
    }
    fn complete(&mut self, link: &SessionLink, d: Done) -> Result<()> {
        match d {
            Done::Handoff(id, r) => self.staged(link, id, r)?,
            Done::Own(job, step) if job.current() => self.matched(link, job.id, step)?,
            Done::Source(key, job, c) if job.current() => self.finish_source(link, key, c)?,
            Done::Warm(pair, result) if pair == link.pair => {
                let mut mix = result?;
                while let Some(p) = self.waiting.pop_front() {
                    ensure!(
                        p.event.at >= mix.frame && p.event.seq == mix.seq + 1,
                        "Room changed during join"
                    );
                    rejoin::forward(&mut mix, p.event.at);
                    rejoin::bind(&mut mix, &p.event.board.sampler, &self.clips)?;
                    mix.install(p)
                }
                rejoin::forward(&mut mix, self.buffer_at);
                mix.levels = Levels::default();
                let at = mix.frame;
                if self.far && !self.polled {
                    self.ahead.start((*mix).clone());
                }
                let mut live = self.live.lock();
                let l = &mut *live;
                self.ahead.allow(l);
                mix.phones = l.mix.phones;
                std::mem::swap(&mut l.mix, &mut *mix);
                let previous = mix;
                let ended = if l
                    .recorder
                    .as_mut()
                    .is_some_and(|r| !r.resume(&previous, &l.mix))
                {
                    l.recorder.take()
                } else {
                    None
                };
                l.exact = (self.replay.is_none() && !self.polled).then_some(at);
                let flight = self.playout.transit(link.control.handshake_ms);
                l.clock
                    .as_mut()
                    .unwrap()
                    .start(at, self.playout.frames() - flight);
                drop(live);
                self.retire(previous);
                if let Some(rec) = ended {
                    self.split(rec)
                }
                self.syncing = false;
                self.last_pulse = self.now();
                link.control.send(&Msg::Live(at))?;
                self.phase("Confirming mix", false);
                self.start_replay();
            }
            Done::Exact(pair, w) if self.replay.as_ref().is_some_and(|r| r.pair == pair) => {
                self.replayed(w)
            }
            _ => {}
        }
        Ok(())
    }
}
#[cfg(test)]
mod shaped;
#[cfg(test)]
mod stall;
#[cfg(test)]
mod tests;
