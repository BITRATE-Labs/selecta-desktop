//! A headless desktop host for listener checks: a loopback clock, one desk
//! playing the generated demo crate, and a device-paced render thread that
//! records which wall time rendered each second of the master.
use super::*;
use std::time::{SystemTime, UNIX_EPOCH};

/// A recorded master: its first mixer frame and interleaved stereo.
pub type Tape = (u64, Vec<f32>);
pub struct Host {
    pub session: Arc<Session>,
    /// What a listener dials: the direct loopback invite, or the room code
    /// when the clock registers with a relay. Neither leaves the machine.
    pub invite: String,
    /// Proofs whose `at` is the wall time in microseconds since the epoch.
    pub witness: Arc<Mutex<Witness>>,
    /// The master from the first frame of a capture (`capture`), stereo.
    pub master: Arc<Mutex<Option<Tape>>>,
    stop: Arc<AtomicBool>,
}
impl Drop for Host {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

/// Generous: a shared CI runner can take many seconds to get back in sync.
const LIVE: f64 = 60.;

fn wall_us() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_micros() as u64)
}

impl Host {
    /// `coded` registers the clock with the relay (SELECTA_ROOMS_LOCAL for a
    /// local `wrangler dev`) and listeners join by room code or public list.
    pub fn start(lib: Library, playout: Playout, coded: bool) -> Result<Self> {
        let relay = if coded {
            Relay::coded()?
        } else {
            Relay::bind(Ipv4Addr::LOCALHOST, 0)?
        }
        .with_playout(playout);
        let home = relay.bootstrap();
        thread::spawn(move || {
            if let Err(e) = relay.run(Duration::from_secs(30)) {
                eprintln!("The host's clock stopped: {e:#}");
            }
        });
        let mut host = Self::join(lib, &home, "Host", LIVE)?;
        host.invite = host.session.status.lock().invite.clone();
        Ok(host)
    }

    /// Another desktop DJ joining a room, with its own paced output. A
    /// desktop DJ replays the last 20 s (`rejoin::SETTLE`) within `seconds`.
    /// Older audio for the exact mix can keep arriving after it goes live.
    pub fn join(lib: Library, invite: &str, name: &str, seconds: f64) -> Result<Self> {
        let session = Arc::new(Session::room(lib, invite, name, Faults::default())?);
        let stop = Arc::new(AtomicBool::new(false));
        let witness = Arc::new(Mutex::new(Witness::default()));
        let master = Arc::new(Mutex::new(None::<Tape>));
        let (live, done, proofs, tape) = (
            session.live.clone(),
            stop.clone(),
            witness.clone(),
            master.clone(),
        );
        thread::spawn(move || {
            let mut block = [Output::default(); 240];
            // A microphone that hums. It is heard once the room is told.
            let hum = std::array::from_fn::<_, 240, _>(|i| ExternalFrame {
                mic: [(i as f32 / 240. * std::f32::consts::TAU).sin() * 0.2; 2],
                ..Default::default()
            });
            let mut input = LineFeed {
                mic: true,
                frames: &hum,
                ..Default::default()
            };
            input.controls.mic = 1;
            let start = Instant::now();
            let mut count = 0u64;
            while !done.load(Ordering::Acquire) {
                let at = wall_us();
                let mut l = live.lock();
                let first = l.mix.frame;
                l.render_local(&mut block, input);
                let end = l.mix.frame;
                drop(l);
                proofs.lock().note(first, end, &block, at);
                if let Some((start, m)) = &mut *tape.lock()
                    && end == first + block.len() as u64
                {
                    if m.is_empty() {
                        *start = first;
                    }
                    // Frames the output skipped to catch up stay in place.
                    let next = *start + (m.len() / 2) as u64;
                    m.resize(m.len() + 2 * first.saturating_sub(next) as usize, 0.);
                    m.extend(block.iter().flat_map(|o| o.master));
                }
                count += block.len() as u64;
                thread::sleep(
                    Duration::from_secs_f64(count as f64 / HZ).saturating_sub(start.elapsed()),
                );
            }
        });
        let host = Self {
            session,
            invite: String::new(),
            witness,
            master,
            stop,
        };
        host.wait("online", seconds, |s| s.status.lock().online)?;
        Ok(host)
    }

    pub fn wait(&self, what: &str, seconds: f64, test: impl Fn(&Session) -> bool) -> Result<()> {
        let t = Instant::now();
        while !test(&self.session) {
            ensure!(
                t.elapsed().as_secs_f64() < seconds,
                "Timed out at {what}: {:?} {:?}",
                self.session.status.lock(),
                self.session.planned().decks.map(|d| (d.length, d.playing))
            );
            thread::sleep(Duration::from_millis(5));
        }
        Ok(())
    }

    /// Press a control the way the deck UI allows it: only while the session
    /// is live. A host whose output falls behind (a slow or busy computer)
    /// rejoins its own room, and the room refuses presses until it is back.
    pub fn press(&self, make: impl Fn(&Session) -> Change) -> Result<()> {
        self.wait("host live", LIVE, |s| s.status.lock().online)?;
        self.session.request(make(&self.session))
    }

    /// Load two edits, open deck A and start it; deck B joins later.
    pub fn play(&self, a: &Entry, b: &Entry) -> Result<()> {
        self.press(|_| Change::select(0, a.id, a.marks, 0))?;
        self.press(|_| Change::select(1, b.id, b.marks, 0))?;
        self.wait("both decks ready", LIVE, |s| {
            let v = s.status.lock().group.clone().unwrap_or_default();
            let d = s.planned().decks;
            (0..2).all(|i| d[i].ready() && v.decks[i].as_ref().is_some_and(|x| !x.waiting))
        })?;
        self.press(|s| s.change(0, Op::Fader, 1.))?;
        self.press(|s| s.change(1, Op::Fader, 0.7))?;
        self.press(|s| s.change(0, Op::Play, 0.))?;
        self.wait("deck A playing", LIVE, |s| s.planned().decks[0].playing)?;
        Ok(())
    }

    pub fn start_b(&self) -> Result<()> {
        self.press(|s| s.change(1, Op::Play, 0.))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tungstenite::{Message, stream::MaybeTlsStream};

    // Each of these runs a room in real time. Side by side on a busy runner
    // their outputs fall behind and rejoin, which isn't what they check.
    static ONE_ROOM: Mutex<()> = Mutex::new(());

    fn signal(dir: &std::path::Path, index: usize) -> Entry {
        let path = dir.join(format!("pulse-{index}.wav"));
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: RATE,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut w = hound::WavWriter::create(&path, spec).unwrap();
        // Longer than a slow run, so both decks still play at the end.
        selecta_engine::demo::synth(index, RATE as usize * 90, |s| {
            w.write_sample(s[0])?;
            w.write_sample(s[1])?;
            Ok(())
        })
        .unwrap();
        w.finalize().unwrap();
        let mut e = scan(&path).unwrap();
        e.marks.bpm = 174.;
        e.marks.cue = 0.;
        e
    }

    #[test]
    #[ignore = "real time: run with --ignored using a paced desktop mixer"]
    fn shared_library_load_uses_the_owners_file_and_the_requesters_deck() -> Result<()> {
        let _room = ONE_ROOM.lock();
        let dir = tempfile::tempdir()?;
        let track = signal(dir.path(), 0);
        let lib = Library::default();
        let owner = Host::start(lib.clone(), Playout::Internet, false)?;
        // Imports after joining must reach the room loader, too.
        lib.entries.write().insert(track.id, track.clone());
        let guest = Host::join(Library::default(), &owner.invite, "Guest", LIVE)?;
        let from = guest.session.status.lock().role;
        let to = owner.session.status.lock().role;
        assert_ne!(
            guest.session.library_generation(),
            owner.session.library_generation()
        );
        guest.wait("owner supports sharing", LIVE, |s| {
            s.library_peers() == [to]
        })?;
        owner.wait("guest supports sharing", LIVE, |s| {
            s.library_peers() == [from]
        })?;
        let query = serde_json::json!({"from": to, "page": 1});
        guest.session.send_library(to, query.clone())?;
        owner.wait("clock attributed guest", LIVE, |s| {
            s.drain_library() == [(from, query.clone())]
        })?;
        assert!(guest.session.drain_library().is_empty());
        guest.session.request_library_load(to, 1, track.id)?;
        owner.wait("owner received load", LIVE, |s| {
            s.drain_library_loads() == [(from, 1, track.id)]
        })?;
        assert!(guest.session.planned().decks[1].owner.is_none());
        owner.session.approve_library_load(from, 1, track.id)?;
        for host in [&owner, &guest] {
            host.wait("shared track prepared", LIVE, |s| {
                let deck = s.planned().decks[1];
                deck.ready()
                    && deck.id == track.id
                    && deck.owner == Some(from)
                    // The owner measured it on the way.
                    && deck.has_grid == Some(true)
                    && deck.marks.bpm == track.marks.bpm
            })?;
        }
        Ok(())
    }

    // A desktop guest whose room thread reads nothing for a while, then
    // everything at once, on real sockets, threads and a paced output.
    #[test]
    #[ignore = "real time: a starved CI runner can't keep the clock and two mixers live; run locally with --ignored"]
    fn a_desktop_guest_stays_through_stalls_and_mixes_the_hosts_exact_frames() -> Result<()> {
        let _room = ONE_ROOM.lock();
        let dir = tempfile::tempdir()?;
        let (a, b) = (signal(dir.path(), 0), signal(dir.path(), 1));
        let lib = Library::default();
        lib.entries.write().insert(a.id, a.clone());
        lib.entries.write().insert(b.id, b.clone());
        let host = Host::start(lib, Playout::Internet, false)?;
        let guest = Host::join(Library::default(), &host.invite, "Guest", LIVE)?;
        host.play(&a, &b)?;
        guest.wait("deck A playing", LIVE, |s| s.planned().decks[0].playing)?;
        thread::sleep(Duration::from_secs(2));
        for ms in [200, 500, 2000] {
            let stall = stage::Local::DelayReceiver(Duration::from_millis(ms));
            let room = guest.session.group.as_ref().unwrap();
            room.try_send(stall)
                .map_err(|_| anyhow!("Room thread busy"))?;
            // This move lands in the stall.
            thread::sleep(Duration::from_millis(100));
            host.press(|s| s.change(0, Op::Fader, 1. - ms as f64 / 4000.))?;
            thread::sleep(Duration::from_millis(ms + 2500));
            let status = guest.session.status.lock();
            assert!(status.online && status.reconnects == 0, "{ms}: {status:?}");
        }
        let gaps = guest.session.live.lock().clock.as_ref().unwrap().gaps;
        assert!(gaps >= 3, "the output never stalled");
        let host = host.witness.lock().proofs.clone();
        let same = guest.witness.lock().proofs.iter().fold(0, |n, p| {
            let h = host.iter().find(|h| h.window == p.window);
            assert!(h.is_none_or(|h| h.sha256 == p.sha256), "{}", p.window);
            n + usize::from(h.is_some())
        });
        assert!(same >= 5, "only {same} common seconds");
        Ok(())
    }

    // The same listener the browser runs, driven here by native sockets
    // and a paced 44.1 kHz "device". It must mix the host's exact frames.
    #[test]
    #[ignore = "real time: a starved CI runner can't keep the clock and two mixers live; run locally with --ignored"]
    fn listener_mixes_the_hosts_exact_frames() {
        let (ear, host) = listen_across_a_drop(true);
        for (p, h, _) in common(&ear, &host) {
            assert_eq!(h.sha256, p.sha256, "window {}", p.window);
        }
    }

    // A long set joins at "now" instead of replaying it. The mix is then no
    // longer bit-identical. Auto gain is off here: a guest's starts over, so
    // for up to 15 s it is quieter than the host by the host's lift, which
    // `rejoin` checks offline. Everything else must match: every 10 ms once
    // the upward compressor has settled, in the first second after a join.
    #[test]
    #[ignore = "real time: a starved CI runner can't keep the clock and two mixers live; run locally with --ignored"]
    fn a_skipped_join_mixes_what_the_host_mixes() {
        let (ear, host) = listen_across_a_drop(false);
        same_mix(&ear, &host);
    }

    fn same_mix(ear: &[Proof], host: &[Proof]) {
        for (p, h, settled) in common(ear, host) {
            let off = if settled { 1e-3 } else { 0.06 };
            for (x, y) in p.envelope.iter().zip(&h.envelope) {
                assert!(
                    (x - y).abs() <= off * y.max(1e-3),
                    "window {}, settled {settled}: {x} against {y}",
                    p.window
                );
            }
        }
    }

    /// Enough seconds to compare. A busy computer breaks some off, so a test
    /// listens until it has them.
    fn enough(ear: &Witness, host: &Host) -> bool {
        let host = host.witness.lock();
        let settled = common(&ear.proofs, &host.proofs);
        settled.iter().filter(|(_, _, settled)| *settled).count() >= 4
    }

    /// The seconds both mixed, and whether the listener also heard the whole
    /// second before: then it did not just join.
    fn common<'a>(ear: &'a [Proof], host: &'a [Proof]) -> Vec<(&'a Proof, &'a Proof, bool)> {
        ear.iter()
            .enumerate()
            .filter_map(|(n, p)| {
                let h = host.iter().find(|h| h.window == p.window)?;
                Some((p, h, n > 0 && ear[n - 1].window + 1 == p.window))
            })
            .collect()
    }

    #[test]
    fn a_newer_message_kind_is_recognisable() {
        // listen.rs skips these instead of reconnecting.
        let e = serde_json::from_slice::<Msg>(br#"{"Future":[1,2]}"#).unwrap_err();
        assert!(e.to_string().starts_with("unknown variant"), "{e}");
    }

    type Lanes = [tungstenite::WebSocket<MaybeTlsStream<std::net::TcpStream>>; 2];

    fn dial_lanes(url: &str) -> Lanes {
        let addr = url
            .strip_prefix("ws://")
            .unwrap()
            .trim_end_matches("/selecta");
        let dial = || {
            let s = std::net::TcpStream::connect(addr).unwrap();
            let (ws, _) = tungstenite::client(url, MaybeTlsStream::Plain(s)).unwrap();
            if let MaybeTlsStream::Plain(s) = ws.get_ref() {
                s.set_nonblocking(true).unwrap();
            }
            ws
        };
        [dial(), dial()]
    }

    /// A web page's sockets for a polled DJ: what `Action`s ask for.
    struct Page {
        lanes: Vec<(u32, Lanes)>,
    }
    impl Page {
        fn serve(&mut self, dj: &Session, now: f64) {
            let mut room = dj.net().unwrap();
            room.tick(now);
            while let Some(a) = room.action() {
                match a {
                    Action::Dial(conn, url) => {
                        self.lanes.push((conn, dial_lanes(&url)));
                    }
                    Action::Send(conn, lane, data) => {
                        if let Some((_, ws)) = self.lanes.iter_mut().find(|(c, _)| *c == conn) {
                            let _ = ws[lane].send(Message::Binary(data.into()));
                        }
                    }
                    Action::Close(conn) => self.lanes.retain(|(c, _)| *c != conn),
                }
            }
            for (conn, lanes) in &mut self.lanes {
                for (lane, ws) in lanes.iter_mut().enumerate() {
                    let _ = ws.flush();
                    while let Ok(m) = ws.read() {
                        if let Message::Binary(data) = m {
                            room.receive(*conn, lane, &data, now);
                        }
                    }
                }
            }
        }
    }

    // The browser's DJ: a polled room session, its sockets driven like a
    // page's. It brings its own track, which the host does not have: the
    // host mixes it from the DJ's pages, and both mixes match. It joins at
    // "now", so Auto gain is off here, as in `a_skipped_join_mixes_...`.
    #[test]
    #[ignore = "real time: a starved CI runner can't keep the clock and two mixers live; run locally with --ignored"]
    fn a_polled_dj_supplies_its_deck_and_mixes_what_the_host_mixes() {
        let _room = ONE_ROOM.lock();
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = (signal(dir.path(), 0), signal(dir.path(), 1));
        let lib = Library::default();
        lib.entries.write().insert(a.id, a.clone());
        let host = Host::start(lib, Playout::Internet, false).unwrap();
        host.press(|s| s.change(0, Op::Rider, 0.)).unwrap();
        host.press(|_| Change::select(0, a.id, a.marks, 0)).unwrap();
        host.wait("deck A ready", LIVE, |s| {
            let v = s.status.lock().group.clone().unwrap_or_default();
            s.planned().decks[0].ready() && v.decks[0].as_ref().is_some_and(|x| !x.waiting)
        })
        .unwrap();
        host.press(|s| s.change(0, Op::Fader, 1.)).unwrap();
        host.press(|s| s.change(0, Op::Play, 0.)).unwrap();

        let mine = Library::default();
        mine.entries.write().insert(b.id, b.clone());
        let dj = Session::polled_room(mine.clone(), &host.invite, "Web DJ").unwrap();
        let mut page = Page { lanes: vec![] };
        let start = Instant::now();
        let now = || start.elapsed().as_secs_f64() * 1000.;
        let mut device = Device::new(48_000);
        let mut witness = Witness::default();
        let mut out = vec![0f32; 480 * 2];
        let mut frames = 0u64;
        let mut step = 0;
        let mut since = Instant::now();
        let mut friend: Option<Host> = None;
        let mut joining = None;
        let leader = |h: &Host| {
            h.session
                .status
                .lock()
                .group
                .as_ref()
                .and_then(|g| g.timing.leader)
        };
        while step < 8 {
            assert!(
                start.elapsed() < Duration::from_secs(90),
                "Stuck at step {step}: {:?} {:?}",
                dj.status.lock(),
                dj.planned().decks.map(|d| (d.length, d.playing))
            );
            page.serve(&dj, now());
            // The page decodes what the room waits for.
            for id in dj.wanted() {
                mine.remember(mine.load(id).unwrap());
            }
            while (frames as f64) < start.elapsed().as_secs_f64() * 48_000. {
                device.render(&mut dj.live.lock(), &mut out, &mut witness);
                frames += 480;
            }
            let online = dj.status.lock().online;
            let d = dj.planned().decks[1];
            match step {
                0 if online => {
                    dj.request(Change::select(1, b.id, b.marks, 0)).unwrap();
                    step = 1
                }
                // As the deck UI does, press again until the room has
                // the selected beat.
                1 if d.ready() && dj.request(dj.change(1, Op::Play, 0.)).is_ok() => {
                    dj.request(dj.change(1, Op::Fader, 0.7)).unwrap();
                    step = 2
                }
                2 if host.session.planned().decks[1].playing => {
                    since = Instant::now();
                    step = 3
                }
                3 if since.elapsed() > Duration::from_secs(4) => step = 4,
                // A second desktop DJ joins and the host passes it the clock:
                // the DJ follows the room to the next clock. The page goes on
                // serving its sockets meanwhile, or the room would drop it.
                4 if joining.is_none() => {
                    let invite = host.invite.clone();
                    joining = Some(thread::spawn(move || {
                        Host::join(Library::default(), &invite, "Friend", LIVE).unwrap()
                    }));
                }
                4 if joining.as_ref().is_some_and(|j| j.is_finished()) => {
                    friend = Some(joining.take().unwrap().join().unwrap());
                    let target = friend.as_ref().unwrap().session.status.lock().role;
                    host.session.lead(Lead::Offer { target }).unwrap();
                    step = 5
                }
                5 => {
                    let f = friend.as_ref().unwrap();
                    let offer = f
                        .session
                        .status
                        .lock()
                        .group
                        .as_ref()
                        .and_then(|g| g.timing.proposal);
                    if let Some(p) = offer {
                        f.session.lead(Lead::Accept { id: p.id }).unwrap();
                        step = 6
                    }
                }
                6 if leader(friend.as_ref().unwrap())
                    == friend.as_ref().map(|f| f.session.status.lock().role)
                    && online =>
                {
                    since = Instant::now();
                    step = 7
                }
                7 if since.elapsed() > Duration::from_secs(3) && enough(&witness, &host) => {
                    step = 8
                }
                _ => {}
            }
            thread::sleep(Duration::from_millis(2));
        }
        // The host had no copy of B: every frame of it came from the DJ.
        let role = dj.status.lock().role;
        let shared = host.session.status.lock().group.clone().unwrap();
        assert_eq!(shared.decks[1].as_ref().unwrap().source, role);
        assert!(dj.status.lock().group.as_ref().unwrap().sent > 0);
        let me = shared.people.iter().find(|p| p.role == role).unwrap();
        assert_eq!(me.access, Access::Member);
        same_mix(&witness.proofs, &host.witness.lock().proofs);
    }

    fn listen_and_tick(ear: &mut Listener, lanes: &mut Lanes, now: impl Fn() -> f64) -> Result<()> {
        for (i, ws) in lanes.iter_mut().enumerate() {
            while let Ok(m) = ws.read() {
                if let Message::Binary(data) = m {
                    ear.receive(i, &data, now())?;
                }
            }
        }
        ear.tick(now())
    }

    fn send_replies(ear: &mut Listener, lanes: &mut Lanes) {
        while let Some((i, data)) = ear.outgoing() {
            let _ = lanes[i].send(Message::Binary(data.into()));
        }
        for ws in lanes {
            let _ = ws.flush();
        }
    }

    fn listen_across_a_drop(exact: bool) -> (Vec<Proof>, Vec<Proof>) {
        let _room = ONE_ROOM.lock();
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = (signal(dir.path(), 0), signal(dir.path(), 1));
        let lib = Library::default();
        lib.entries.write().insert(a.id, a.clone());
        lib.entries.write().insert(b.id, b.clone());
        let host = Host::start(lib, Playout::Internet, false).unwrap();
        if !exact {
            host.press(|s| s.change(0, Op::Rider, 0.)).unwrap();
        }
        host.play(&a, &b).unwrap();
        host.press(|_| Change::new(0, Op::Mic, 2.)).unwrap();

        let mut ear = Listener::new(&host.invite, "Ear", 44_100).unwrap();
        ear.exact = exact;
        let url = ear.endpoint();
        let mut lanes = dial_lanes(&url);
        let start = Instant::now();
        let now = || start.elapsed().as_secs_f64() * 1000.;
        ear.restart(now());
        let mut out = vec![0f32; 441 * 2];
        let mut device = 0u64;
        // The script follows what the room reports, never the wall clock,
        // so a slow or busy runner only makes it take longer:
        // listen, start deck B, listen, drop both sockets, listen again.
        let mut step = 0;
        let mut live_since = None;
        // Rejoins the listener needed on its own because this computer
        // could not keep its output on time, as a page also does.
        let mut late = 0;
        let deadline = Duration::from_secs(120);
        while step < 3 {
            assert!(
                start.elapsed() < deadline,
                "Stuck at step {step}: {}",
                ear.view()
            );
            if let Err(e) = listen_and_tick(&mut ear, &mut lanes, now) {
                // Late output, a paused clock or a silent socket on a starved
                // computer: the page reconnects. Anything else is a bug.
                assert!(
                    matches!(
                        e.downcast_ref::<InterruptionKind>(),
                        Some(InterruptionKind::OutputBehind | InterruptionKind::ClockPaused)
                    ) || e.to_string() == "Room connection lost",
                    "{e:#} {}",
                    ear.view()
                );
                late += 1;
                ear.restart(now());
                lanes = dial_lanes(&url);
            }
            send_replies(&mut ear, &mut lanes);
            // A 10 ms callback at 44.1 kHz, paced by the wall clock.
            while (device as f64) < start.elapsed().as_secs_f64() * 44_100. {
                ear.render(&mut out);
                device += 441;
            }
            live_since = ear.live().then(|| live_since.unwrap_or_else(Instant::now));
            let heard = live_since.map_or(Duration::ZERO, |t| t.elapsed());
            match step {
                // Press Play on B only while the host is live, as its deck
                // UI does. A refused press waits for the next live moment.
                0 if heard > Duration::from_secs(1)
                    && host.session.status.lock().online
                    && host.start_b().is_ok() =>
                {
                    step = 1
                }
                // Lose both sockets, as a page does on a network change.
                1 if heard > Duration::from_secs(2) && host.session.planned().decks[1].playing => {
                    for ws in &mut lanes {
                        let _ = ws.close(None);
                    }
                    thread::sleep(Duration::from_millis(300));
                    ear.restart(now());
                    lanes = dial_lanes(&url);
                    live_since = None;
                    step = 2
                }
                2 if heard > Duration::from_secs(2) && enough(&ear.witness, &host) => step = 3,
                _ => {}
            }
            thread::sleep(Duration::from_millis(2));
        }
        assert_rejoined(&mut ear, &host, late)
    }

    fn assert_rejoined(ear: &mut Listener, host: &Host, late: u64) -> (Vec<Proof>, Vec<Proof>) {
        let view = ear.view();
        assert_eq!(view["phase"], "live", "{view}");
        assert!(ear.live.mix.board.mic.is_some() && ear.live.mix.heard_through() > 0);
        // A rejoin before the first sync isn't counted as a reconnect.
        let reconnects = view["reconnects"].as_u64().unwrap();
        assert!((1..=1 + late).contains(&reconnects), "{view}");
        // How often the output held is timing quality, which a shared
        // runner can't promise. web/check-audio.mjs measures it on real
        // hardware; here the mix itself must match.
        // The listener plays what the host plays.
        let host_decks = host.session.planned().decks;
        for i in 0..2 {
            assert_eq!(
                view["decks"][i]["playing"],
                host_decks[i].ready() && host_decks[i].sounding(),
                "deck {i}: {view}"
            );
        }
        assert!(
            host_decks[1].playing,
            "deck B stopped or never started: {view}"
        );
        // The browser key makes this a listener, not a DJ.
        let me = &view["group"]["people"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["role"] == view["role"])
            .cloned();
        assert_eq!(me.as_ref().unwrap()["access"], "listener", "{view}");
        let proofs = host.witness.lock().proofs.clone();
        (std::mem::take(&mut ear.witness.proofs), proofs)
    }
}
