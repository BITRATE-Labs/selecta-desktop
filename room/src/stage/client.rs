use super::*;
mod exact;
mod handoff;
mod own;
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
    Own(Key, LoadJob, Result<own::Match>),
}
struct SessionLink {
    pair: u64,
    control: Port,
    bulk: Port,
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
struct Client {
    library_mail: Arc<Mutex<LibraryMail>>,
    studio_sent: [Option<StudioReport>; DECKS],
    route: Route,
    name: String,
    profile: Option<Profile>,
    cookie: Cookie,
    lib: Library,
    live: Arc<Mutex<Live>>,
    status: Arc<Mutex<Status>>,
    stop: Arc<AtomicBool>,
    cut: Arc<AtomicBool>,
    rx: Receiver<Local>,
    done: Sender<Done>,
    results: Receiver<Done>,
    jobs: Sender<(Key, LoadJob)>,
    previews: Sender<(Key, LoadJob)>,
    /// None without threads.
    own_jobs: Option<Sender<own::Job>>,
    own: HashMap<Key, own::Own>,
    delay: Duration,
    omit_pulse: Option<fn(u64) -> bool>,
    unreachable_first_clock: bool,
    ticket: u64,
    issued: [u64; DECKS],
    approved: BTreeMap<u64, (Id, bool)>,
    sample_offers: BTreeMap<u64, Arc<Clip>>,
    authorized: HashMap<Key, (Interest, Option<LoadJob>)>,
    sources: Clips,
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
    dialing: Option<(Epoch, Route, Cookie)>,
    /// Each continuous mixer control's last send and its newest unsent move.
    settling: Vec<(Op, usize, f64, Option<Change>)>,
}
/// A continuous mixer control sends at most one move per this many ms. A
/// 14-bit controller reports a fader sweep as hundreds of positions a second.
const SETTLE_MS: f64 = 30.;
pub(super) fn continuous(m: &Change) -> bool {
    matches!(
        m.op,
        Op::Fader
            | Op::Trim
            | Op::High
            | Op::Mid
            | Op::Low
            | Op::Color
            | Op::Cross
            | Op::Master
            | Op::SampleLevel
            | Op::BeatDepth
    )
}
/// "I have this whole track" (`usize::MAX`) or "send me all of it"
/// (`usize::MAX - 1`) as a 64-bit desktop writes them, also from wasm32.
fn have_all(key: Key, local: bool, id: Id) -> Result<socket::Bytes> {
    let mut v = serde_json::to_value(Msg::Have(key, 0, id))?;
    v["Have"][1] = (u64::MAX - u64::from(!local)).into();
    Ok(Arc::from(serde_json::to_vec(&v)?))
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
    // Always leave a loader available for explicit deck choices. The other
    // loader checks for foreground work before taking another preview.
    for worker in 0..2 {
        let work = work.clone();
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
                while let Ok((key, job)) = crossbeam_channel::select_biased! {
                    recv(work) -> msg => msg,
                    recv(low) -> msg => msg,
                } {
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
    client.own_jobs = Some(own::worker(client.lib.clone(), done)?);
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
        let live = Arc::new(Mutex::new(Live::default()));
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
            own_jobs: None,
            own: Default::default(),
            delay: faults.delay,
            omit_pulse: faults.omit_pulse,
            unreachable_first_clock: faults.unreachable_first_clock,
            ticket: 0,
            issued: [0; selecta_engine::DECKS],
            approved: Default::default(),
            sample_offers: Default::default(),
            authorized: Default::default(),
            sources: Clips::new(),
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
            lag: (0., 0),
            welcomed: false,
            ended: None,
            transfer: Default::default(),
            epoch: None,
            given: 0.,
            polled: false,
            warm: None,
            replay: None,
            dialing: None,
            settling: vec![],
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
                v.previews.clear();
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
                self.notice(format!("Room offline. Retrying ({e})"));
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
        self.syncing = false;
        self.buffer_at = 0;
        self.welcomed = false;
        self.warm = None;
        self.replay = None;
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
    /// One press, load or room action from this desk.
    fn local(&mut self, link: &SessionLink, a: Local) {
        match a {
            Local::Pointer(_) if self.transfer.barrier || !self.status.lock().online => {}
            _ if self.transfer.barrier => {
                self.notice("The room clock is switching. Press again in a moment.")
            }
            a if self.status.lock().online => {
                let now = self.now();
                match &a {
                    // A quantised press is never merged with a move.
                    Local::Change(m, false) if continuous(m) && !m.next_beat => {
                        let slot = self
                            .settling
                            .iter_mut()
                            .find(|s| (s.0, s.1) == (m.op, m.side));
                        match slot {
                            Some(s) if now - s.2 < SETTLE_MS => {
                                s.3 = Some(**m);
                                return;
                            }
                            Some(s) => *s = (m.op, m.side, now, None),
                            None => self.settling.push((m.op, m.side, now, None)),
                        }
                    }
                    Local::Pointer(_) | Local::BufferHints(..) => {}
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
    /// Send each held continuous move once its control's interval is over,
    /// or all of them. Never one held across a drop: `linked` clears them.
    fn settle(&mut self, link: &SessionLink, all: bool) {
        let now = self.now();
        let live = self.status.lock().online && !self.transfer.barrier;
        let mut due = vec![];
        self.settling.retain_mut(|s| {
            if !live {
                s.3 = None
            } else if (all || now - s.2 >= SETTLE_MS)
                && let Some(m) = s.3.take()
            {
                due.push(m);
                s.2 = now;
            }
            s.3.is_some() || now - s.2 < SETTLE_MS
        });
        for m in due {
            if let Err(e) = self.action(link, Local::Change(Box::new(m), false)) {
                self.notice(e)
            }
        }
    }
    /// One message or audio page from the room, or the end of a socket.
    fn input(&mut self, link: &mut SessionLink, net: &mut Receiver<Input>, m: Input) -> Result<()> {
        match m {
            Input::Json(n, m) if n == link.pair => match *m {
                Msg::Bridge(msg) => self.cross(link, net, *msg)?,
                m => self.message(link, m)?,
            },
            Input::Page(n, b, digest) if n == link.pair => self.receive_page(link, b, digest)?,
            Input::End(n) if n == link.pair => bail!("Connection lost"),
            _ => {}
        }
        Ok(())
    }
    /// One bounded step of the join's warm-up, chasing the newest pulse. It
    /// goes live only once at that pulse, never at a frame already behind.
    fn chase(&mut self, link: &SessionLink) -> Result<()> {
        let now = self.now();
        let Some((pair, since, slow, w)) = &mut self.warm else {
            return Ok(());
        };
        // A move can land after the newest pulse. Replay it too, or the
        // next one arrives out of order.
        let last = w.history.back().map_or(0, |m| m.event.at);
        w.target = w.target.max(self.buffer_at).max(last);
        if !*slow && now - *since > 15_000. {
            // This computer may mix slower than the room plays.
            *slow = true;
            crate::log(format!(
                "room: still catching up after {:.0} s, {:.1} s behind",
                (now - *since) / 1000.,
                w.target.saturating_sub(w.mix.frame) as f64 / f64::from(RATE)
            ));
        }
        if *slow {
            self.lag.1 = self.lag.1.max(w.target.saturating_sub(w.mix.frame));
        }
        if *pair == link.pair && w.step(WARM_STEP, &self.clips)? && w.target >= self.buffer_at {
            let (pair, since, _, w) = self.warm.take().unwrap();
            crate::log(format!(
                "room: caught up in {:.1} s",
                (self.now() - since) / 1000.
            ));
            self.complete(link, Done::Warm(pair, Ok(Box::new(w.mix))))?;
        }
        Ok(())
    }
    /// Mixing toward the room's time, for a join or after a stall.
    fn busy(&self) -> bool {
        self.warm.is_some() || self.stall.since.is_some()
    }
    /// After a stalled link or sound device: mix what the room confirmed
    /// meanwhile, moves and recording included, in bounded steps while the
    /// device plays silence. Then the sound goes on at the room's time.
    fn recover(&mut self) -> Result<()> {
        let now = self.now();
        let (stepped, counts, behind) = {
            let mut l = self.live.lock();
            let clock = l.clock.as_ref().unwrap();
            if !clock.running {
                return Ok(());
            }
            let behind = clock.through.saturating_sub(l.mix.frame + clock.target);
            let mut left = WARM_STEP;
            while left > 0 {
                let n = l.recover_confirmed_chunk() as u64;
                if n == 0 {
                    break;
                }
                left = left.saturating_sub(n);
                // Let the device acquire the mixer between small blocks.
                parking_lot::MutexGuard::bump(&mut l);
            }
            let clock = l.clock.as_ref().unwrap();
            (left < WARM_STEP, [clock.held, clock.recovered], behind)
        };
        self.lag.1 = self.lag.1.max(behind);
        let s = &mut self.stall;
        s.since = stepped.then(|| s.since.unwrap_or(now));
        let stalled = counts != s.counts;
        s.counts = counts;
        if stalled {
            let from = s.seen.map_or(now, |(from, _)| from);
            s.seen = Some((from, now));
            s.behind = s.behind.max(behind);
            if now - from >= STALL_LOG_MS {
                s.report("not over yet");
            }
        } else if s.seen.is_some_and(|(_, to)| now - to >= 1000.) {
            s.report("recovered");
        }
        ensure!(
            s.since.is_none_or(|t| now - t < CATCH_UP_MS),
            InterruptionKind::OutputBehind
        );
        Ok(())
    }
    fn periodic(&mut self) -> Result<()> {
        self.recover()?;
        if self.now() - self.last_progress >= 120. {
            self.last_progress = self.now();
            self.measure()?;
        }
        Ok(())
    }
    fn note_mix(&self) {
        let mut live = self.live.lock();
        let now = live.mix.frame;
        if let Some(rec) = &mut live.recorder
            && rec.replay
        {
            let status = self.status.lock();
            status.group.as_ref().unwrap().remember(rec, now);
        }
    }
    /// How long the control socket has been silent, once that is a stall.
    fn silent(&self) -> f64 {
        Some(self.now() - self.heard)
            .filter(|ms| *ms >= SILENT_MS)
            .unwrap_or(0.)
    }
    fn measure(&mut self) -> Result<()> {
        let l = self.live.lock();
        let g = l.clock.as_ref().unwrap();
        let ahead = g.through.saturating_sub(l.mix.frame);
        let (running, gaps, held, ppm) = (g.running, g.gaps, g.held, (g.ratio() - 1.) * 1e6);
        let waits = g.waits;
        let during_play = g.during_play;
        let recovered = g.recovered;
        drop(l);
        let mut s = self.status.lock();
        let v = s.group.as_mut().unwrap();
        // Browser rooms supply their own monotonic clock. std::time::Instant traps in WASM.
        v.expire_pointers(self.now());
        v.gaps = gaps;
        v.waits.clear();
        v.waits
            .extend(waits.into_iter().take_while(|item| item.frames > 0));
        v.during_play = during_play;
        v.recovered = recovered;
        v.held = held;
        v.misses = self.clips.values().map(|c| c.misses()).sum();
        v.stalled_ms = (self.stalled + self.silent()) as u64;
        v.buffer_ms = ahead as f64 / 48.;
        if self.now() - self.lag.0 >= 1000. {
            v.behind_ms = self.lag.1 / 48;
            self.lag = (self.now(), 0);
        }
        v.correction = ppm;
        ensure!(
            !running || self.now() - self.last_pulse < PAUSED_MS,
            InterruptionKind::ClockPaused
        );
        Ok(())
    }
    fn action(&mut self, link: &SessionLink, a: Local) -> Result<()> {
        if !matches!(&a, Local::Pointer(_) | Local::BufferHints(..)) {
            self.ticket += 1;
        }
        let ticket = self.ticket;
        let preview = matches!(a, Local::Prime(..));
        let mut card = |entry: Entry| {
            let id = entry.id;
            let c = Card::from_entry(entry);
            self.approved.insert(ticket, (id, preview));
            while self.approved.len() > 128 {
                self.approved.pop_first();
            }
            c
        };
        match a {
            Local::Library(to, body) => {
                ensure!(
                    link.control.peer.network.minor >= sharing::MINOR,
                    "Update the room clock"
                );
                link.control.send(&Msg::Library(to, body))
            }
            Local::LibraryRequest(to, side, id, rev) => {
                ensure!(
                    link.control.peer.network.minor >= sharing::MINOR,
                    "Update the room clock"
                );
                link.control.send(&Msg::LibraryRequest(to, side, id, rev))
            }
            Local::LibraryApproval(requester, side, id) => {
                ensure!(
                    link.control.peer.network.minor >= sharing::MINOR,
                    "Update the room clock"
                );
                let entry = self.lib.lookup(id)?;
                let marks = Box::new(entry.marks);
                let has_grid = entry.has_grid;
                let card = Box::new(card(entry));
                link.control.send(&Msg::LibraryApproval {
                    ticket,
                    requester,
                    side,
                    card,
                    marks,
                    has_grid,
                })
            }
            Local::BufferHints(side, id, rev, positions) => {
                // Old clocks do not advertise per-deck page ranges.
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
                    .map(|id| self.lib.lookup(id))
                    .transpose()?
                    .map(card)
                    .filter(|c| c.frames <= 15 * 60 * RATE as usize),
                reason,
            }),
            Local::Lead(m) => link.control.send(&Msg::Lead(m)),
            Local::React(kind) => link.control.send(&Msg::React(kind)),
            Local::Manage(m) => link.control.send(&Msg::Manage(m)),
            Local::Change(mut m, retry) => {
                let label = if m.op == Op::Select {
                    number_selection(&mut m, &mut self.issued, &self.live.lock().mix.forecast().2)?;
                    Some(card(self.lib.lookup(m.id)?))
                } else {
                    None
                };
                let msg = Msg::Action {
                    ticket,
                    m,
                    card: label.map(Box::new),
                };
                link.control.send(&msg)?;
                if retry {
                    link.control.send(&msg)?
                }
                Ok(())
            }
        }
    }
    fn receive_page(&mut self, link: &SessionLink, b: socket::Bytes, digest: Id) -> Result<()> {
        if let Some(copy) = timing::Report::read(&b) {
            // Only a paired leader can send copies. Never move the
            // ordered control cursor or apply a move from this socket.
            if self.playout == Playout::Internet
                && link.bulk.peer.network.minor >= timing::MINOR
                && self.welcomed
                && !self.syncing
                && copy.through > self.buffer_at
            {
                let mut live = self.live.lock();
                let seq = live.mix.accepted_sequence();
                let clock = live.clock.as_mut().unwrap();
                if clock.running && copy.usable(self.buffer_at, clock.through, seq) {
                    let now = self.now();
                    clock.confirm(copy.through, span(now - self.last_pulse));
                    self.last_pulse = now;
                    drop(live);
                    let mut status = self.status.lock();
                    let view = status.group.as_mut().unwrap();
                    view.timing_bridge_frames =
                        view.timing_bridge_frames.max(copy.through - self.buffer_at);
                }
            }
            return Ok(());
        }
        let (key, page) = media::inspect(&b)?;
        let Some(spec) = self.specs.get(&key) else {
            return Ok(());
        };
        media::valid(&b, spec)?;
        let clip = &self.clips[&key];
        if clip.page(page).is_none() {
            clip.publish(page, media::unpack(&b)?)?
        } else {
            ensure!(
                media::digest(&media::pack(key, page, clip.page(page).unwrap())) == digest,
                "Changed page"
            )
        }
        self.status.lock().group.as_mut().unwrap().received += b.len() as u64;
        link.control.send(&Msg::Have(key, page, digest))
    }
    fn complete(&mut self, link: &SessionLink, d: Done) -> Result<()> {
        match d {
            Done::Handoff(id, r) => self.staged(link, id, r)?,
            Done::Own(key, job, result) if job.current() => self.matched(link, key, result)?,
            Done::Source(key, job, c) if job.current() => {
                let id = job.id;
                let c = match c {
                    Ok(c) => c,
                    Err(e) => {
                        self.notice(format!("Could not prepare your track ({e})"));
                        return link.control.send(&Msg::Failed(key, String::new()));
                    }
                };
                let spec = Spec {
                    key,
                    id,
                    frames: c.frames(),
                    peaks: media::overview(&c),
                    audio: None,
                };
                self.sources.insert(key, c);
                link.control.send(&Msg::Publish(spec))?
            }
            Done::Warm(pair, result) if pair == link.pair => {
                let mut mix = *result?;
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
                let mut live = self.live.lock();
                let l = &mut *live;
                mix.phones = l.mix.phones;
                let previous = std::mem::replace(&mut l.mix, mix);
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
                drop(previous);
                if let Some(rec) = ended {
                    self.split(rec)
                }
                self.syncing = false;
                self.last_pulse = self.now();
                link.control.send(&Msg::Live(at))?;
                self.phase("Confirming mix", false);
                if let Some(w) = self.replay.as_mut().and_then(|r| r.first.take()) {
                    self.replayed(Ok(w));
                }
            }
            Done::Exact(pair, w) if self.replay.as_ref().is_some_and(|r| r.pair == pair) => {
                self.replayed(w)
            }
            _ => {}
        }
        Ok(())
    }
    fn message(&mut self, link: &SessionLink, msg: Msg) -> Result<()> {
        match msg {
            Msg::Library(from, body) => self.library_mail.lock().receive(from, body),
            Msg::LibraryRequest(from, side, id, _) => {
                self.library_mail.lock().request(from, side, id)
            }
            Msg::Welcome(who, keys, playout) => {
                self.studio_sent = Default::default();
                self.status.lock().studio = Default::default();
                self.playout = playout;
                {
                    let mut s = self.status.lock();
                    s.lead_ms = playout.frames() as f64 / 48.;
                    // Public codes have no version suffix. Use the actual
                    // leader's authenticated version after connecting.
                    s.group.as_mut().unwrap().network = link.control.peer.network;
                }
                if who != self.role {
                    self.clips.clear();
                    self.specs.clear();
                    self.sources.clear();
                    self.authorized.clear();
                    self.own.clear();
                }
                self.own.retain(|k, _| keys.contains(k));
                self.resend_own();
                self.authorized.retain(|k, _| keys.contains(k));
                self.clips.retain(|k, _| keys.contains(k));
                self.specs.retain(|k, _| keys.contains(k));
                self.sources.retain(|k, _| keys.contains(k));
                self.status.lock().group.as_mut().unwrap().previews.clear();
                for (&key, c) in &self.sources {
                    if !self.specs.contains_key(&key) {
                        link.control.send(&Msg::Publish(Spec {
                            key,
                            id: c.id,
                            frames: c.frames(),
                            peaks: media::overview(c),
                            audio: None,
                        }))?;
                    }
                }
                self.role = who;
                self.status.lock().role = who;
                self.welcomed = true;
                self.phase("Preparing decks", false)
            }
            Msg::Live(_) if self.welcomed && !self.syncing => {
                let mut s = self.status.lock();
                if self.connected {
                    s.reconnects += 1
                }
                self.connected = true;
                s.online = true;
                s.group.as_mut().unwrap().phase = "In sync".into();
            }
            Msg::Roster {
                people,
                voting,
                timing,
                first_seq,
                settings,
                requests,
            } => {
                self.transfer.prune(first_seq);
                let mut s = self.status.lock();
                let rtt = people
                    .iter()
                    .find(|p| p.role == self.role)
                    .map(|p| p.rtt_ms);
                if let Some(ms) = rtt {
                    s.rtt_ms = ms as f64;
                }
                let g = s.group.as_mut().unwrap();
                g.pointers.retain(|entry| {
                    people
                        .iter()
                        .any(|p| p.live && p.connected && p.role == entry.role)
                });
                g.people = people;
                g.timing = timing;
                g.settings = settings;
                g.requests = requests;
                if !voting {
                    g.ballot = None;
                }
                drop(s);
                // Changes of path, including a leadership switch, are
                // followed by device drift correction, never a deck seek.
                if self.playout == Playout::Internet
                    && let Some(ms) = rtt.filter(|ms| *ms > 0 || !self.route.remote())
                {
                    let mut live = self.live.lock();
                    let clock = live.clock.as_mut().unwrap();
                    let target = self.playout.frames() - self.playout.transit(ms.into());
                    clock.target = (3 * clock.target + target) / 4;
                }
                self.note_mix();
            }
            Msg::Progress {
                decks,
                transfers,
                samples,
            } => {
                ensure!(
                    samples.len() <= 16 && samples.iter().all(|s| s.index < 16 && s.cut.valid()),
                    "Invalid room pad"
                );
                let mut s = self.status.lock();
                let v = s.group.as_mut().unwrap();
                v.decks = *decks;
                v.samples = samples;
                v.transfers = transfers;
                drop(s);
                self.note_mix();
                self.own_copies(link)?;
            }
            Msg::Reacted(role, kind) => {
                let mut s = self.status.lock();
                let g = s.group.as_mut().unwrap();
                let id = g.reactions.back().map_or(1, |r| r.id + 1);
                g.reactions.push_back(Reacted { id, role, kind });
                if g.reactions.len() > 32 {
                    g.reactions.pop_front();
                }
            }
            Msg::Pointers(frame) => {
                if let Some(group) = self.status.lock().group.as_mut() {
                    group.receive_pointers(self.now(), self.role, frame);
                }
            }
            Msg::Ping(t) => link.control.send(&Msg::Pong(t))?,
            Msg::Pulse(t) => {
                let silent = self.silent();
                self.heard = self.now();
                if silent > 0. {
                    self.stalled += silent;
                    let mut s = self.status.lock();
                    s.group.as_mut().unwrap().stalled_ms = self.stalled as u64;
                }
                if self.connected && !self.syncing && !self.transfer.barrier && !self.polled {
                    let reports = self.status.lock().studio;
                    for (sent, report) in self.studio_sent.iter_mut().zip(reports) {
                        if let Some(report) = report
                            && *sent != Some(report)
                        {
                            link.control.send(&Msg::Studio(report))?;
                            *sent = Some(report);
                        }
                    }
                }
                if self.omit_pulse.is_some_and(|omit| omit(t)) {
                    return Ok(());
                }
                ensure!(t >= self.buffer_at, "Clock moved backwards");
                self.buffer_at = t;
                if !self.syncing {
                    let mut live = self.live.lock();
                    let clock = live.clock.as_mut().unwrap();
                    // The control socket can resume with older reports.
                    if t > clock.through {
                        let now = self.now();
                        clock.confirm(t, span(now - self.last_pulse));
                        self.last_pulse = now;
                    }
                } else {
                    self.last_pulse = self.now();
                }
            }
            Msg::Notice(text) => self.notice(text),
            Msg::Ballot(b) => self.status.lock().group.as_mut().unwrap().ballot = Some(b),
            Msg::Update(text) => {
                let mut s = self.status.lock();
                s.notice += 1;
                s.named = s.notice;
                s.message = text;
            }
            Msg::Admission(ticket) => {
                self.route.refresh(ticket);
                self.status.lock().invite = self.route.invite();
            }
            Msg::Ended(reason) => {
                self.ended = Some(reason);
                bail!("{}", reason.text());
            }
            Msg::Received(ticket) => {
                self.sample_offers.remove(&ticket);
            }
            Msg::Produce { ticket, key, id } => {
                if let Some(clip) = self.sample_offers.remove(&ticket) {
                    ensure!(clip.id == id, "The requested sample changed");
                    let spec = Spec {
                        key,
                        id,
                        frames: clip.frames(),
                        peaks: media::overview(&clip),
                        audio: None,
                    };
                    self.sources.insert(key, clip);
                    return link.control.send(&Msg::Publish(spec));
                }
                let (_, preview) = self
                    .approved
                    .remove(&ticket)
                    .filter(|(local, _)| *local == id)
                    .context("Only a local load or preview may share audio")?;
                let interest = Interest::default();
                let job = interest.job(id);
                self.authorized
                    .insert(key, (interest, preview.then(|| job.clone())));
                let queue = if preview { &self.previews } else { &self.jobs };
                if queue.try_send((key, job)).is_err() {
                    self.authorized.remove(&key);
                    link.control.send(&Msg::Failed(key, String::new()))?
                }
            }
            Msg::Reject(edits) => {
                let message =
                    "This selection is unavailable. Choose a different track or reload it.";
                let mut s = self.status.lock();
                for (i, id, rev) in edits {
                    if let Some(slot) = s.loading_error.get_mut(i) {
                        *slot = Some((id, rev, message.into()));
                    }
                }
                drop(s);
                self.notice(message);
            }
            Msg::Prepare(spec) => {
                let Spec {
                    key, id, frames, ..
                } = spec;
                ensure!(
                    (1..=MAX_FRAMES).contains(&frames) && spec.peaks.len() <= 8192,
                    "Invalid track overview"
                );
                let local = if let Some(c) = self.sources.get(&key) {
                    ensure!(c.id == id && c.frames() == frames, "Selected edit changed");
                    self.clips.insert(key, c.clone());
                    true
                } else {
                    // Rejoining with the same slot can reuse immutable pages.
                    if self
                        .clips
                        .get(&key)
                        .is_none_or(|c| c.id != id || c.frames() != frames)
                    {
                        self.clips
                            .insert(key, Arc::new(Clip::paged(id, frames, spec.peaks.clone())?));
                    }
                    false
                };
                self.status
                    .lock()
                    .group
                    .as_mut()
                    .unwrap()
                    .previews
                    .insert(id, Arc::new(spec.peaks.clone()));
                self.specs.insert(key, spec);
                link.control.bytes(have_all(key, local, id)?.into())?
            }
            Msg::Decoded(key, audio) => {
                if let Some(spec) = self.specs.get_mut(&key) {
                    spec.audio = Some(audio);
                }
                self.own_copies(link)?;
            }
            Msg::Forget(key) => {
                link.bulk.forget(key);
                self.own.remove(&key);
                let clip = self.clips.remove(&key);
                // The exact mix may not have played this track yet.
                if let (Some(r), Some(clip)) = (&mut self.replay, clip) {
                    r.clips.insert(key, clip);
                }
                self.live.lock().mix.keep_samples(&[]);
                self.sources.remove(&key);
                self.authorized.remove(&key);
                if let Some(spec) = self.specs.remove(&key) {
                    self.status
                        .lock()
                        .group
                        .as_mut()
                        .unwrap()
                        .previews
                        .remove(&spec.id);
                }
            }
            Msg::Pull(key, page) => {
                if let Some(c) = self.sources.get(&key) {
                    let data = c.page(page).context("Audio page outside track")?;
                    let bytes = media::pack(key, page, data);
                    self.status.lock().group.as_mut().unwrap().sent += bytes.len() as u64;
                    link.bulk.bytes(socket::Packet::page(key, bytes))?
                }
            }
            Msg::First(t) => {
                self.syncing = true;
                self.buffer_at = t;
                self.history.clear();
                self.waiting.clear();
            }
            Msg::History(mut part) if self.syncing => self.history.append(&mut part),
            Msg::CatchUp(t) if self.syncing => {
                let history = std::mem::take(&mut self.history);
                self.transfer.mirror = history.iter().cloned().collect();
                // Join at "now" in bounded steps between messages
                // (`chase`). A page has only the audio around each playhead
                // (Hello::skip). The desktop holds all played audio, so it
                // can also have the room's exact mix (`join`).
                let w = if self.polled {
                    let mut w = rejoin::Warm::new(history, t);
                    w.skip(PAGE as u64, &self.clips)?;
                    w
                } else {
                    self.join(link.pair, history, t)?
                };
                self.warm = Some((link.pair, self.now(), false, w));
                self.phase("Catching up", false);
            }
            Msg::Commit(m) => {
                let p = rejoin::prepare(&m, &self.clips);
                self.transfer.mirror.push_back((*m).clone());
                if let Some(r) = &mut self.replay {
                    r.moves.push((*m).clone());
                }
                if m.event.change.op == Op::Select {
                    let i = m.event.change.side;
                    ensure!(i < DECKS, "Unknown room deck");
                    self.status.lock().loading_error[i] = None;
                    // A preview queued behind another long file gets first
                    // priority when loaded. Reuse only the approved local job.
                    if let Some(key) = m.slots[i]
                        && let Some((_, pending)) = self.authorized.get_mut(&key)
                        && let Some(job) = pending.take()
                    {
                        ensure!(
                            job.id == m.event.change.id,
                            "Selection no longer matches the preview"
                        );
                        // A full queue is harmless. The preview worker still
                        // has its original request and each job can run once.
                        let _ = self.jobs.try_send((key, job));
                    }
                }
                if self.syncing {
                    p.validate()?;
                    match &mut self.warm {
                        Some((.., w)) => w.history.push_back(*m),
                        None => self.waiting.push_back(p),
                    }
                } else {
                    let mut l = self.live.lock();
                    ensure!(
                        l.mix.accepted_sequence() + 1 == p.event.seq && p.event.at >= l.mix.frame,
                        InterruptionKind::ControlOrder
                    );
                    rejoin::bind(&mut l.mix, &p.event.board.sampler, &self.clips)?;
                    l.mix.queue(p)?;
                    drop(l);
                    self.status.lock().deltas += 1;
                }
            }
            _ => bail!("Unexpected clock response"),
        }
        Ok(())
    }
}
#[cfg(test)]
mod stall;
#[cfg(test)]
mod tests {
    use super::*;

    /// A desktop guest's client on queued sockets, and what it sends.
    pub(super) fn guest() -> Result<(Client, SessionLink, Arc<socket::Outbox>)> {
        let route = Route {
            coded: false,
            room: None,
            network: Network::default(),
            addr: std::net::SocketAddrV4::new(Ipv4Addr::LOCALHOST, 1),
            key: [0; 32],
            admission: [0; 16],
        };
        let (_session, c, _, _) = Client::new(
            Library::default(),
            route,
            "Guest".into(),
            None,
            Faults::default(),
            [1; 16],
        );
        let (control, sent) = Port::queued(false, Build::default(), 0)?;
        let (bulk, _pages) = Port::queued(true, Build::default(), 0)?;
        let link = SessionLink {
            pair: 1,
            control,
            bulk,
        };
        Ok((c, link, sent))
    }

    fn step(at: u64, seq: u64) -> Move {
        Move {
            event: Event {
                at,
                seq,
                who: Actor::System,
                change: Change::new(0, Op::Headroom, 0.),
                board: Board::default(),
            },
            slots: [None; DECKS],
        }
    }

    // A real set: 27 minutes of journal, and a slower computer that mixes
    // only twice as fast as real time joins at its end. The join replays the
    // 20 s preroll, not the set, and goes live at the newest pulse.
    #[test]
    fn a_late_desktop_join_mixes_the_preroll_and_goes_live_in_time() -> Result<()> {
        let (mut c, link, _sent) = guest()?;
        c.playout = Playout::Internet;
        let span = 27 * 60 * u64::from(RATE);
        let mut seq = 400;
        let mut host = span + u64::from(RATE);
        c.message(&link, Msg::First(host))?;
        c.message(
            &link,
            Msg::History((1..=seq).map(|s| step(s * span / seq, s)).collect()),
        )?;
        c.message(&link, Msg::CatchUp(host))?;
        let (.., w) = c.warm.as_ref().context("a desktop join warms in steps")?;
        assert_eq!(
            host - w.mix.frame,
            rejoin::SETTLE,
            "replays only the preroll"
        );
        let mut steps = 0;
        while c.warm.is_some() {
            // The room moves on while this computer mixes one step. A move
            // can land between two pulses.
            host += WARM_STEP / 2;
            c.message(&link, Msg::Pulse(host))?;
            seq += 1;
            c.message(&link, Msg::Commit(Box::new(step(host + 100, seq))))?;
            c.chase(&link)?;
            steps += 1;
            assert!(steps < 1000, "never caught up");
        }
        // The pulses that arrived during the last step.
        host += WARM_STEP / 2;
        c.message(&link, Msg::Pulse(host))?;
        c.measure()?;
        seq += 1;
        c.message(&link, Msg::Commit(Box::new(step(host, seq))))?;
        assert_eq!(c.live.lock().mix.accepted_sequence(), seq);
        Ok(())
    }

    // Seen in a real room: a 14-bit crossfader sweep reached the room as 27
    // commits in 50 ms. A sweep now sends its first and newest positions at
    // most once per interval, and a press still follows the moves before it.
    #[test]
    fn a_crossfader_sweep_sends_one_move_per_interval() -> Result<()> {
        let (mut c, link, sent) = guest()?;
        let moves = || -> Result<Vec<(Op, f64)>> {
            let mut out = vec![];
            for b in sent.try_iter() {
                if let Msg::Action { m, .. } = serde_json::from_slice(&b)? {
                    out.push((m.op, m.value));
                }
            }
            Ok(out)
        };
        let cross = |v: f64| Local::Change(Box::new(Change::new(0, Op::Cross, v)), false);
        // Not live: dropped, never held for later.
        c.local(&link, cross(0.5));
        c.settle(&link, true);
        assert!(moves()?.is_empty());
        c.status.lock().online = true;
        let mut swept = vec![];
        for i in 0..27 {
            c.given = i as f64 * 50. / 27.;
            c.local(&link, cross(0.826 + i as f64 * 0.174 / 26.));
            c.settle(&link, false);
            // Each leaves at once: what waits gives way (`Outbox`).
            swept.append(&mut moves()?);
        }
        // Sent at 0 ms and 31 ms; the newest waits out its interval.
        assert_eq!(swept.len(), 2, "{swept:?}");
        assert_eq!(swept[0], (Op::Cross, 0.826));
        c.given = 62.;
        c.settle(&link, false);
        let last = moves()?;
        assert_eq!(last.len(), 1);
        assert!((last[0].1 - 1.).abs() < 1e-9, "the last position arrives");
        c.given = 70.;
        c.local(&link, cross(0.2));
        c.local(
            &link,
            Local::Change(Box::new(Change::new(1, Op::Pause, 0.)), false),
        );
        assert_eq!(moves()?, [(Op::Cross, 0.2), (Op::Pause, 0.)]);
        // A quantised kill right after a knob move is sent, never merged.
        let low = |v: f64, q: bool| {
            let mut m = Change::new(0, Op::Low, v);
            m.next_beat = q;
            Local::Change(Box::new(m), false)
        };
        c.local(&link, low(0.4, false));
        c.local(&link, low(0., true));
        c.local(&link, low(0.3, false));
        c.given = 200.;
        c.settle(&link, false);
        assert_eq!(moves()?, [(Op::Low, 0.4), (Op::Low, 0.), (Op::Low, 0.3)]);
        Ok(())
    }
}
