use super::*;
mod handoff;
use rejoin::Clips;
use selecta_engine::take::RoomClock;
use socket::{Input, Port};
pub(super) mod polled;
pub use polled::{Action, PolledRoom};
enum Done {
    Source(Key, LoadJob, Result<Arc<Clip>>),
    Warm(u64, Result<Box<Mixer>>),
    Handoff(Epoch, Result<handoff::PreparedLink>),
}
struct SessionLink {
    pair: u64,
    control: Port,
    bulk: Port,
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
    welcomed: bool,
    ended: Option<Exit>,
    transfer: handoff::Transfer,
    /// Milliseconds on this computer's clock: since `epoch` on the desktop,
    /// or the page's time (`given`) for a member without threads.
    epoch: Option<Instant>,
    given: f64,
    /// Without threads (a web page): the caller steps the join's warm-up
    /// and opens a handoff's sockets.
    polled: bool,
    warm: Option<(u64, rejoin::Warm)>,
    dialing: Option<(Epoch, Route, Cookie)>,
}
/// "I have this whole track" (`usize::MAX`) or "send me all of it"
/// (`usize::MAX - 1`) as a 64-bit desktop writes them, also from wasm32.
fn have_all(key: Key, local: bool, id: Id) -> Result<socket::Bytes> {
    let mut v = serde_json::to_value(Msg::Have(key, 0, id))?;
    v["Have"][1] = (u64::MAX - u64::from(!local)).into();
    Ok(Arc::from(serde_json::to_vec(&v)?))
}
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
            welcomed: false,
            ended: None,
            transfer: Default::default(),
            epoch: None,
            given: 0.,
            polled: false,
            warm: None,
            dialing: None,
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
    }
    /// After a connection ends: keep the incident, finish a recording, and
    /// say whether the room ended (None) or how long to wait to rejoin.
    fn closed(&mut self, result: Result<()>, report: &mut f64) -> Option<Duration> {
        {
            let (recorder, incident) = {
                let mut l = self.live.lock();
                let clock = l.clock.as_ref().unwrap();
                let incident = (clock.running && self.ended.is_none()).then(|| Interruption {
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
                (l.recorder.take(), incident)
            };
            if let Some(incident) = incident {
                self.status.lock().group.as_mut().unwrap().interruption = Some(incident);
            }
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
            if let Some(rec) = recorder {
                let s = self.status.clone();
                thread::spawn(move || {
                    let result = rec.close();
                    let mut s = s.lock();
                    s.message = if result.is_ok() {
                        "Connection interrupted. Your recording ended at the last verified frame. Press Record again after rejoining".into()
                    } else {
                        "Could not save the interrupted recording".into()
                    };
                    s.notice += 1
                });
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
                default(Duration::from_millis(20))=>{}
            }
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
        self.last_pulse = self.now();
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
                if let Err(e) = self.action(link, a) {
                    self.notice(e)
                }
            }
            _ => self.notice("Room resynchronizing. Press again when live"),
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
    fn periodic(&mut self) -> Result<()> {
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
    fn measure(&mut self) -> Result<()> {
        let mut l = self.live.lock();
        // A short, proven output gap must not terminate a healthy connection
        // or recording when ordered data resumes. Never wait for more data
        // here, and let the device acquire the mixer between small blocks.
        while self.now() - self.last_pulse < 500. && l.recover_confirmed_chunk() != 0 {
            parking_lot::MutexGuard::unlock_fair(l);
            l = self.live.lock();
        }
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
        v.buffer_ms = ahead as f64 / 48.;
        v.correction = ppm;
        if running {
            let limit = if self.playout == Playout::Internet {
                self.playout.frames() + 4800
            } else {
                4800
            };
            ensure!(ahead < limit, InterruptionKind::OutputBehind);
            ensure!(
                self.now() - self.last_pulse < 500.,
                InterruptionKind::ClockPaused
            )
        }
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
                let mut l = self.live.lock();
                mix.phones = l.mix.phones;
                let previous = std::mem::replace(&mut l.mix, mix);
                let flight = self.playout.transit(link.control.handshake_ms);
                l.clock
                    .as_mut()
                    .unwrap()
                    .start(at, self.playout.frames() - flight);
                drop(l);
                drop(previous);
                self.syncing = false;
                self.last_pulse = self.now();
                link.control.send(&Msg::Live(at))?;
                self.phase("Confirming mix", false);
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
                }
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
                link.control.bytes(have_all(key, local, id)?)?
            }
            Msg::Forget(key) => {
                self.clips.remove(&key);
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
                    link.bulk.bytes(bytes)?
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
                if self.polled {
                    // Join at "now" (Hello::skip) in bounded steps: the
                    // caller warms between reading its sockets.
                    let mut w = rejoin::Warm::new(history, self.clips.clone(), t);
                    w.skip(PAGE as u64)?;
                    self.warm = Some((link.pair, w));
                    self.phase("Catching up", false);
                    return Ok(());
                }
                let done = self.done.clone();
                let clips = self.clips.clone();
                let pair = link.pair;
                self.phase("Catching up", false);
                thread::Builder::new()
                    .name("room-warm".into())
                    .spawn(move || {
                        let result = rejoin::warm(history, clips, t).map(Box::new);
                        let _ = done.send(Done::Warm(pair, result));
                    })?;
            }
            Msg::Commit(m) => {
                let p = rejoin::prepare(&m, &self.clips);
                self.transfer.mirror.push_back((*m).clone());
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
                        Some((_, w)) => w.history.push_back(*m),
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
