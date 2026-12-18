//! A headless desktop host for listener checks: a loopback clock, one desk
//! playing the generated demo crate, and a device-paced render thread that
//! records which wall time rendered each second of the master.
use super::*;
use std::time::{SystemTime, UNIX_EPOCH};

pub struct Host {
    pub session: Arc<Session>,
    /// What a listener dials: the direct loopback invite, or the room code
    /// when the clock registers with a relay. Neither leaves the machine.
    pub invite: String,
    /// Proofs whose `at` is the wall time in microseconds since the epoch.
    pub witness: Arc<Mutex<Witness>>,
    stop: Arc<AtomicBool>,
}
impl Drop for Host {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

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
        thread::spawn(move || relay.run(Duration::from_secs(30)));
        let session = Arc::new(Session::room(lib, &home, "Host", Faults::default())?);
        let stop = Arc::new(AtomicBool::new(false));
        let witness = Arc::new(Mutex::new(Witness::default()));
        let (live, done, proofs) = (session.live.clone(), stop.clone(), witness.clone());
        thread::spawn(move || {
            let mut block = [Output::default(); 240];
            let start = Instant::now();
            let mut count = 0u64;
            while !done.load(Ordering::Acquire) {
                let at = wall_us();
                let mut l = live.lock();
                let first = l.mix.frame;
                l.render(&mut block);
                let end = l.mix.frame;
                drop(l);
                proofs.lock().note(first, end, &block, at);
                count += block.len() as u64;
                thread::sleep(
                    Duration::from_secs_f64(count as f64 / HZ).saturating_sub(start.elapsed()),
                );
            }
        });
        let mut host = Self {
            session,
            invite: String::new(),
            witness,
            stop,
        };
        host.wait("host online", 15., |s| s.status.lock().online)?;
        host.invite = host.session.status.lock().invite.clone();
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

    /// Load two edits, open deck A and start it; deck B joins later.
    pub fn play(&self, a: &Entry, b: &Entry) -> Result<()> {
        let s = &self.session;
        s.request(Change::select(0, a.id, a.marks, 0))?;
        s.request(Change::select(1, b.id, b.marks, 0))?;
        self.wait("both decks ready", 20., |s| {
            let v = s.status.lock().group.clone().unwrap_or_default();
            let d = s.planned().decks;
            (0..2).all(|i| d[i].ready() && v.decks[i].as_ref().is_some_and(|x| !x.waiting))
        })?;
        s.request(s.change(0, Op::Fader, 1.))?;
        s.request(s.change(1, Op::Fader, 0.7))?;
        s.request(s.change(0, Op::Play, 0.))?;
        self.wait("deck A playing", 5., |s| s.planned().decks[0].playing)?;
        Ok(())
    }

    pub fn start_b(&self) -> Result<()> {
        let s = &self.session;
        s.request(s.change(1, Op::Play, 0.))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tungstenite::{Message, stream::MaybeTlsStream};

    fn signal(dir: &std::path::Path, index: usize) -> Entry {
        let path = dir.join(format!("pulse-{index}.wav"));
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: RATE,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut w = hound::WavWriter::create(&path, spec).unwrap();
        selecta_engine::demo::synth(index, RATE as usize * 20, |s| {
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

    // The same listener the browser runs, driven here by native sockets
    // and a paced 44.1 kHz "device". It must mix the host's exact frames.
    #[test]
    fn listener_mixes_the_hosts_exact_frames() {
        let (ear, host) = listen_across_a_drop(true);
        let mut matched = 0;
        for p in &ear {
            if let Some(h) = host.iter().find(|h| h.window == p.window) {
                assert_eq!(h.sha256, p.sha256, "window {}", p.window);
                matched += 1;
            }
        }
        assert!(matched >= 4, "only {matched} common seconds");
    }

    // A long set joins at "now" instead of replaying it. The mix is then no
    // longer bit-identical, but every 10 ms of it must match the host's.
    #[test]
    fn a_skipped_join_mixes_what_the_host_mixes() {
        let (ear, host) = listen_across_a_drop(false);
        let mut matched = 0;
        for p in &ear {
            if let Some(h) = host.iter().find(|h| h.window == p.window) {
                for (x, y) in p.envelope.iter().zip(&h.envelope) {
                    assert!((x - y).abs() <= 1e-3 * y.max(1e-3), "window {}", p.window);
                }
                matched += 1;
            }
        }
        assert!(matched >= 4, "only {matched} common seconds");
    }

    #[test]
    fn a_newer_message_kind_is_recognisable() {
        // listen.rs skips these instead of reconnecting.
        let e = serde_json::from_slice::<Msg>(br#"{"Future":[1,2]}"#).unwrap_err();
        assert!(e.to_string().starts_with("unknown variant"), "{e}");
    }

    fn listen_across_a_drop(exact: bool) -> (Vec<Proof>, Vec<Proof>) {
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = (signal(dir.path(), 0), signal(dir.path(), 1));
        let lib = Library::default();
        lib.entries.write().insert(a.id, a.clone());
        lib.entries.write().insert(b.id, b.clone());
        let host = Host::start(lib, Playout::Internet, false).unwrap();
        host.play(&a, &b).unwrap();

        let mut ear = Listener::new(&host.invite, "Ear", 44_100).unwrap();
        ear.exact = exact;
        let url = ear.endpoint();
        let addr = url
            .strip_prefix("ws://")
            .unwrap()
            .trim_end_matches("/selecta");
        let dial = || {
            let s = std::net::TcpStream::connect(addr).unwrap();
            let (ws, _) = tungstenite::client(url.as_str(), MaybeTlsStream::Plain(s)).unwrap();
            if let MaybeTlsStream::Plain(s) = ws.get_ref() {
                s.set_nonblocking(true).unwrap();
            }
            ws
        };
        let mut lanes = [dial(), dial()];
        let start = Instant::now();
        let now = || start.elapsed().as_secs_f64() * 1000.;
        ear.restart(now());
        let mut out = vec![0f32; 441 * 2];
        let mut device = 0u64;
        let mut started_b = false;
        let mut dropped = false;
        while start.elapsed() < Duration::from_secs(9) {
            for (i, ws) in lanes.iter_mut().enumerate() {
                while let Ok(m) = ws.read() {
                    if let Message::Binary(data) = m
                        && let Err(e) = ear.receive(i, &data, now())
                    {
                        panic!("{e:#} {}", ear.view())
                    }
                }
            }
            if let Err(e) = ear.tick(now()) {
                panic!("{e:#} {}", ear.view())
            }
            while let Some((i, data)) = ear.outgoing() {
                let _ = lanes[i].send(Message::Binary(data.into()));
            }
            for ws in &mut lanes {
                let _ = ws.flush();
            }
            // A 10 ms callback at 44.1 kHz, paced by the wall clock.
            while (device as f64) < start.elapsed().as_secs_f64() * 44_100. {
                ear.render(&mut out);
                device += 441;
            }
            // Lose both sockets, as a page does on a network change.
            if !dropped && start.elapsed() > Duration::from_secs(5) {
                dropped = true;
                for ws in &mut lanes {
                    let _ = ws.close(None);
                }
                thread::sleep(Duration::from_millis(300));
                ear.restart(now());
                lanes = [dial(), dial()];
            }
            if !started_b && start.elapsed() > Duration::from_secs(4) {
                host.start_b().unwrap();
                started_b = true;
            }
            thread::sleep(Duration::from_millis(2));
        }
        let view = ear.view();
        assert_eq!(view["phase"], "live", "{view}");
        assert_eq!(view["reconnects"], 1, "{view}");
        assert!(
            view["gaps"].as_u64() <= Some(1),
            "only the rejoin may hold: {view}"
        );
        assert!(view["decks"][0]["playing"] == true, "{view}");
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
