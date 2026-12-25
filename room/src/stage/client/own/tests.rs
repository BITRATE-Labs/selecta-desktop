use super::*;
use std::path::Path;

/// Every file lasts 45 s: 180 pages, about three seconds of transfer.
const FRAMES: usize = 45 * RATE as usize / BLOCK * BLOCK;
const BLOCK: usize = 4096;

fn wav(path: &Path) -> Result<()> {
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: RATE,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut w = hound::WavWriter::create(path, spec)?;
    demo::synth(0, FRAMES, |s| {
        w.write_sample(s[0])?;
        w.write_sample(s[1])?;
        Ok(())
    })?;
    Ok(w.finalize()?)
}
fn crc(data: &[u8], bits: u32, poly: u32) -> u32 {
    data.iter().fold(0, |crc, &b| {
        (0..8).fold(crc ^ (u32::from(b) << (bits - 8)), |c, _| {
            let next = c << 1;
            (if c >> (bits - 1) & 1 == 1 {
                next ^ poly
            } else {
                next
            }) & ((1 << bits) - 1)
        })
    })
}
/// Stereo 16-bit FLAC: a verbatim left channel, one value a block at right.
fn flac(path: &Path) -> Result<()> {
    let mut out = b"fLaC\x80\0\0\x22".to_vec();
    out.extend([(BLOCK as u16).to_be_bytes(); 2].concat());
    out.extend([0; 6]);
    let info = u64::from(RATE) << 44 | 1 << 41 | 15 << 36 | FRAMES as u64;
    out.extend(info.to_be_bytes());
    out.extend([0; 16]);
    for n in 0..FRAMES / BLOCK {
        let mut frame = vec![0xff, 0xf8, 0xca, 0x18];
        match n {
            0..128 => frame.push(n as u8),
            _ => frame.extend([0xc0 | (n >> 6) as u8, 0x80 | (n & 63) as u8]),
        }
        frame.push(crc(&frame, 8, 0x07) as u8);
        frame.push(2);
        for i in 0..BLOCK {
            let v = (((n * BLOCK + i) as f64 * 0.02).sin() * 12000.) as i16;
            frame.extend(v.to_be_bytes());
        }
        frame.push(0);
        frame.extend((n as i16 * 31 - 7000).to_be_bytes());
        frame.extend((crc(&frame, 16, 0x8005) as u16).to_be_bytes());
        out.extend(frame);
    }
    Ok(std::fs::write(path, out)?)
}
/// 128 kbit/s mono MP3 frames. Every bit pattern of Huffman table 1 is
/// valid, so a counter gives the decoder real, uneven spectra to work on.
fn mp3(path: &Path) -> Result<()> {
    let mut out = vec![];
    let mut noise = 1u32;
    for _ in 0..FRAMES / 1152 {
        let mut side = 0u128;
        let mut bits = 0;
        let mut put = |v: u32, n: u32| {
            side = side << n | u128::from(v);
            bits += n;
        };
        put(0, 18); // main_data_begin, private bits and scfsi
        let granules = [(); 2].map(|_| {
            [
                (1440, 12), // part2_3_length
                (288, 9),   // big_values
                (170, 8),   // global_gain
                (0, 4),
                (0, 1),
                (1, 5), // table 1 in all three regions
                (1, 5),
                (1, 5),
                (7, 4),
                (7, 3),
                (0, 3),
            ]
        });
        for (v, n) in granules.into_iter().flatten() {
            put(v, n);
        }
        assert_eq!(bits, 136);
        let mut frame = vec![0xff, 0xfb, 0x94, 0xc4];
        // 136 bits: the leading eight are zero.
        frame.push(0);
        frame.extend(side.to_be_bytes());
        while frame.len() < 384 {
            noise = noise.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            frame.push((noise >> 24) as u8);
        }
        out.extend(frame);
    }
    Ok(std::fs::write(path, out)?)
}
fn song(dir: &Path, name: &str, make: fn(&Path) -> Result<()>) -> Result<Entry> {
    let path = dir.join(name);
    make(&path)?;
    let mut e = scan(&path)?;
    e.tagged = true;
    Ok(e)
}
fn library(songs: &[&Entry]) -> Library {
    let lib = Library::default();
    for e in songs {
        lib.entries.write().insert(e.id, (*e).clone());
    }
    lib.use_own_copies(|_| true);
    lib
}
/// What the pages of a track weigh on the wire.
fn weight(c: &Clip) -> u64 {
    (0..c.frames().div_ceil(PAGE))
        .map(|i| media::pack(0, i, c.page(i).unwrap()).len() as u64)
        .sum()
}

/// A desktop DJ with a paced output, in a real loopback room.
struct Dj(Session);
impl Dj {
    fn join(invite: &str, name: &str, songs: &[&Entry]) -> Result<Self> {
        Self::far(invite, name, songs, 0)
    }
    /// Answers take `ms` to reach the clock, which limits the download.
    fn far(invite: &str, name: &str, songs: &[&Entry], ms: u64) -> Result<Self> {
        let faults = Faults {
            delay: Duration::from_millis(ms),
            ..Faults::default()
        };
        let s = Session::room(library(songs), invite, name, faults)?;
        let live = Arc::downgrade(&s.live);
        thread::spawn(move || {
            let (start, mut count) = (Instant::now(), 0);
            let mut block = [Output::default(); 240];
            while let Some(l) = live.upgrade() {
                l.lock().render(&mut block);
                drop(l);
                count += 5;
                thread::sleep(Duration::from_millis(count).saturating_sub(start.elapsed()));
            }
        });
        let dj = Self(s);
        dj.wait("join", |s| s.status.lock().online)?;
        Ok(dj)
    }
    fn wait(&self, what: &str, ready: impl Fn(&Session) -> bool) -> Result<()> {
        let start = Instant::now();
        while !ready(&self.0) {
            ensure!(
                start.elapsed() < Duration::from_secs(40),
                "Timed out at {what}: {} {:?}",
                self.0.status.lock().message,
                self.view().timing
            );
            thread::sleep(Duration::from_millis(5));
        }
        Ok(())
    }
    fn view(&self) -> View {
        self.0.status.lock().group.clone().unwrap()
    }
    fn load(&self, side: usize, e: &Entry) -> Result<()> {
        self.0.request(Change::select(side, e.id, e.marks, 0))?;
        self.wait("load", |s| s.live.lock().mix.board.decks[side].ready())
    }
    /// Every active DJ and the clock have the whole track.
    fn whole(&self, side: usize) -> Result<()> {
        self.wait("whole track", |s| {
            s.status.lock().group.as_ref().unwrap().decks[side]
                .as_ref()
                .is_some_and(|d| d.pages > 0 && d.prepared == d.pages)
        })
    }
}
fn open(relay: Relay) -> String {
    let invite = relay.invite();
    thread::spawn(move || relay.run(Duration::from_secs(2)));
    invite
}

#[test]
#[ignore = "real time: run with --ignored in release mode"]
fn a_guest_plays_its_own_flac_wav_and_mp3() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let songs = [
        song(dir.path(), "a.flac", flac)?,
        song(dir.path(), "b.wav", wav)?,
        song(dir.path(), "c.mp3", mp3)?,
    ];
    let invite = open(Relay::bind(Ipv4Addr::LOCALHOST, 0)?);
    let supplier = Dj::join(&invite, "Supplier", &songs.each_ref())?;
    let guest = Dj::far(&invite, "Guest", &songs.each_ref(), 40)?;
    let other = Dj::far(&invite, "Other", &[], 40)?;
    for (side, e) in songs.iter().enumerate() {
        let clip = decode(e)?;
        ensure!(
            clip.data.iter().flatten().any(|x| x.abs() > 0.01),
            "A silent file proves nothing"
        );
        let before = [&guest, &other].map(|d| d.view().received);
        supplier.load(side, e)?;
        supplier.whole(side)?;
        let [own, sent] = [&guest, &other].map(|d| d.view().received);
        let (own, sent) = (own - before[0], sent - before[1]);
        println!(
            "{}: a download is {sent} bytes, with an own copy {own}, saved {} ({:.0} %)",
            e.path.extension().unwrap().display(),
            sent - own,
            (sent - own) as f64 * 100. / sent as f64
        );
        assert_eq!(
            sent,
            weight(&clip),
            "the DJ without the file gets all of it"
        );
        assert!(own < sent, "nothing saved");
    }
    supplier.0.request(supplier.0.change(0, Op::Play, 0.))?;
    guest.wait("play", |s| s.live.lock().mix.board.decks[0].playing)?;
    thread::sleep(Duration::from_millis(400));
    for d in [&supplier, &guest, &other] {
        assert_eq!(d.view().misses, 0);
        assert_eq!(d.0.status.lock().reconnects, 0);
    }
    Ok(())
}

#[test]
#[ignore = "real time: run with --ignored in release mode"]
fn an_older_clock_sends_every_page_as_before() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = song(dir.path(), "a.flac", flac)?;
    let relay = Relay::bind(Ipv4Addr::LOCALHOST, 0)?.speaking(OWN_COPY_MINOR - 1);
    let invite = open(relay);
    let supplier = Dj::join(&invite, "Supplier", &[&e])?;
    let guest = Dj::join(&invite, "Guest", &[&e])?;
    assert_eq!(guest.view().network.minor, OWN_COPY_MINOR - 1);
    supplier.load(0, &e)?;
    supplier.whole(0)?;
    assert_eq!(guest.view().received, weight(&*decode(&e)?));
    Ok(())
}

// The clock moves to the DJ who plays an own copy while the supplier's pages
// are still arriving. A third DJ with the file tells the new clock again, and
// one without it gets the rest from there.
#[test]
#[ignore = "real time: run with --ignored in release mode"]
fn the_clock_moves_to_a_guest_with_its_own_copy() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = song(dir.path(), "a.flac", flac)?;
    let invite = open(Relay::bind(Ipv4Addr::LOCALHOST, 0)?);
    let supplier = Dj::join(&invite, "Supplier", &[&e])?;
    let guest = Dj::join(&invite, "Guest", &[&e])?;
    let third = Dj::join(&invite, "Third", &[&e])?;
    let other = Dj::join(&invite, "Other", &[])?;
    supplier.load(0, &e)?;
    supplier.0.request(supplier.0.change(0, Op::Play, 0.))?;
    guest.wait("play", |s| s.live.lock().mix.board.decks[0].playing)?;
    let target = guest.0.status.lock().role;
    supplier.0.lead(Lead::Offer { target })?;
    guest.wait("offer", |s| {
        s.status
            .lock()
            .group
            .as_ref()
            .unwrap()
            .timing
            .proposal
            .is_some()
    })?;
    let id = guest.view().timing.proposal.unwrap().id;
    guest.0.lead(Lead::Accept { id })?;
    for d in [&supplier, &guest, &third, &other] {
        d.wait("new clock", |s| {
            s.status.lock().group.as_ref().unwrap().timing.leader == Some(target)
        })?;
    }
    guest.whole(0)?;
    let full = weight(&*decode(&e)?);
    println!(
        "handoff: of {full} bytes the new leader got {}, a third DJ with the file {}, one without {}",
        guest.view().received,
        third.view().received,
        other.view().received
    );
    assert!(guest.view().received < full && third.view().received < full);
    // Pages on their way during the switch are sent again, as before.
    assert!(other.view().received >= full);
    // Anyone who joins now gets the track from the new leader.
    let code = guest.0.status.lock().invite.clone();
    let late = Dj::join(&code, "Late", &[])?;
    late.wait("whole track", |s| {
        s.status.lock().group.as_ref().unwrap().received == full
    })?;
    for d in [&supplier, &guest, &third, &other] {
        assert_eq!(d.view().misses, 0);
        assert_eq!(d.0.status.lock().reconnects, 0);
        assert!(d.0.live.lock().mix.board.decks[0].playing);
    }
    Ok(())
}

/// A guest whose worker is this test, with the track on deck 1, and what it
/// tells a clock of this version.
struct Desk {
    c: Box<Client>,
    link: SessionLink,
    sent: Receiver<socket::Bytes>,
    jobs: Receiver<Job>,
}
fn desk(e: &Entry, spec_audio: Option<Id>, clock: u16) -> Result<Desk> {
    let (c, mut link, _) = super::super::tests::guest()?;
    let mut c = Box::new(c);
    let mut peer = Build::default();
    peer.network.minor = clock;
    let (control, sent) = Port::queued(false, peer, 0)?;
    link.control = control;
    let (tx, jobs) = bounded(DECKS);
    c.own_jobs = Some(tx);
    c.lib = library(&[e]);
    let clip = decode(e)?;
    c.message(
        &link,
        Msg::Prepare(Spec {
            key: 7,
            id: e.id,
            frames: clip.frames(),
            peaks: vec![],
            audio: spec_audio,
        }),
    )?;
    let mut decks: Box<[Option<Loading>; DECKS]> = Default::default();
    decks[0] = Some(Loading {
        card: Card::from_entry(e.clone()),
        ..Default::default()
    });
    c.message(
        &link,
        Msg::Progress {
            decks,
            samples: vec![],
            transfers: vec![],
        },
    )?;
    Ok(Desk {
        c,
        link,
        sent,
        jobs,
    })
}
impl Desk {
    /// Do the waiting job, and return what the clock is told of it.
    fn finish(&mut self) -> Result<Option<Id>> {
        self.sent.try_iter().for_each(drop);
        let job = self.jobs.try_recv().context("No job")?;
        let result = work(&self.c.lib, &job);
        self.c
            .complete(&self.link, Done::Own(job.key, job.load, result))?;
        Ok(self.told()?.pop())
    }
    fn told(&self) -> Result<Vec<Id>> {
        let mut out = vec![];
        for b in self.sent.try_iter() {
            if let Msg::Decoded(7, id) = serde_json::from_slice(&b)? {
                out.push(id);
            }
        }
        Ok(out)
    }
}

#[test]
fn only_an_exact_copy_this_dj_may_show_replaces_the_download() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = song(dir.path(), "a.wav", wav)?;
    let clip = decode(&e)?;
    let audio = clip.fingerprint(&|| true)?;
    let now = OWN_COPY_MINOR;

    let others = [
        song(dir.path(), "b.flac", flac)?,
        song(dir.path(), "c.mp3", mp3)?,
    ];
    for e in &others {
        let audio = decode(e)?.fingerprint(&|| true)?;
        assert_eq!(desk(e, Some(audio), now)?.finish()?, Some(audio));
    }
    let mut d = desk(&e, Some(audio), now)?;
    assert_eq!(d.finish()?, Some(audio));
    let own = d.c.clips[&7].clone();
    assert!(own.remote() && (0..FRAMES).all(|i| own.frame(i) == clip.frame(i)));
    // A page still on its way is confirmed as usual, not taken for a change.
    let page = media::pack(7, 3, clip.page(3).unwrap());
    let digest = media::digest(&page);
    d.c.receive_page(&d.link, page, digest)?;
    // It is told once, and once more to the next clock.
    d.c.own_copies(&d.link)?;
    assert!(d.told()?.is_empty());
    d.c.resend_own();
    d.c.own_copies(&d.link)?;
    assert_eq!(d.told()?, [audio]);

    // The hash can also follow the description.
    let mut d = desk(&e, None, now)?;
    assert!(d.jobs.is_empty(), "an older supplier sends no hash");
    d.c.message(&d.link, Msg::Decoded(7, audio))?;
    assert_eq!(d.finish()?, Some(audio));

    let refused = |d: &mut Desk| -> Result<()> {
        assert_eq!(d.finish()?, None);
        assert!(d.c.clips[&7].page(0).is_none());
        d.c.own_copies(&d.link)?;
        assert!(d.jobs.is_empty(), "no second try");
        Ok(())
    };
    refused(&mut desk(&e, Some(Id([9; 32])), now)?)?; // a wrong hash
    let mut d = desk(&e, Some(audio), now)?; // no such file here
    d.c.lib.entries.write().clear();
    refused(&mut d)?;
    let mut d = desk(&e, Some(audio), now)?; // a private one
    d.c.lib = Library::default();
    d.c.lib.entries.write().insert(e.id, e.clone());
    d.c.lib.use_own_copies(|_| false);
    refused(&mut d)?;
    let mut d = desk(&e, Some(audio), now)?; // no rule to ask
    d.c.lib = Library::default();
    d.c.lib.entries.write().insert(e.id, e.clone());
    refused(&mut d)?;
    let mut d = desk(&e, Some(audio), now)?; // the file has changed
    std::fs::write(&e.path, b"RIFF")?;
    refused(&mut d)?;
    wav(&e.path)?;

    let d = desk(&e, Some(audio), now - 1)?; // a 0.7.12 clock
    assert!(d.jobs.is_empty());
    Ok(())
}

/// The clock tells everyone but the supplier. If the supplier takes over the
/// clock, the new one starts from this description.
#[test]
fn a_supplier_keeps_its_own_hash_for_a_clock_it_may_run() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = song(dir.path(), "a.wav", wav)?;
    let clip = decode(&e)?;
    let audio = clip.fingerprint(&|| true)?;
    let mut d = desk(&e, None, OWN_COPY_MINOR)?;
    d.c.sources.insert(7, clip);
    {
        let mut status = d.c.status.lock();
        status.group.as_mut().unwrap().people.push(Person {
            role: Actor::Dj(9),
            connected: true,
            ..Default::default()
        });
    }
    d.c.own_copies(&d.link)?;
    assert_eq!(d.finish()?, Some(audio));
    assert_eq!(d.c.specs[&7].audio, Some(audio));
    Ok(())
}

#[test]
fn leaving_or_changing_the_track_stops_the_decode() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = song(dir.path(), "a.wav", wav)?;
    let audio = decode(&e)?.fingerprint(&|| true)?;
    // Decode on another thread until it is well under way, then go.
    let interrupt = |go: &mut dyn FnMut(Desk) -> Option<Desk>| -> Result<Option<Desk>> {
        let d = desk(&e, Some(audio), OWN_COPY_MINOR)?;
        let job = d.jobs.try_recv()?;
        let (asked, started) = bounded(0);
        let (resume, wait) = bounded::<()>(0);
        let lib = library(&[&e]);
        let decode = thread::spawn(move || {
            let count = std::cell::Cell::new(0);
            lib.own_copy(job.load.id, &|| {
                count.set(count.get() + 1);
                if count.get() == 100 {
                    asked.send(()).unwrap();
                    let _ = wait.recv();
                }
                job.load.current()
            })
            .map(drop)
        });
        started.recv_timeout(Duration::from_secs(10))?;
        let left = go(d);
        drop(resume);
        let error = decode.join().unwrap().unwrap_err();
        assert_eq!(error.to_string(), "Selection changed");
        Ok(left)
    };
    assert!(
        interrupt(&mut |d| {
            drop(d);
            None
        })?
        .is_none()
    );
    let d = interrupt(&mut |mut d| {
        d.c.message(&d.link, Msg::Forget(7)).unwrap();
        Some(d)
    })?
    .unwrap();
    assert!(d.c.own.is_empty() && d.told()?.is_empty());
    Ok(())
}

#[test]
#[ignore = "real time: run with --ignored in release mode"]
fn the_room_goes_on_when_a_guest_leaves_mid_decode() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = song(dir.path(), "a.wav", wav)?;
    let invite = open(Relay::bind(Ipv4Addr::LOCALHOST, 0)?);
    let supplier = Dj::join(&invite, "Supplier", &[&e])?;
    let guest = Dj::join(&invite, "Guest", &[&e])?;
    supplier.load(0, &e)?;
    drop(guest);
    supplier.whole(0)?;
    supplier.0.request(supplier.0.change(0, Op::Play, 0.))?;
    supplier.wait("play", |s| s.live.lock().mix.board.decks[0].playing)
}
