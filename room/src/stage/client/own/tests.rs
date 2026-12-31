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
/// The same music with other tags: new bytes, so another track by its ID.
fn retag(e: &Entry, name: &str) -> Result<Entry> {
    let mut bytes = std::fs::read(&e.path)?;
    match &bytes[..4] {
        b"RIFF" => bytes.extend(b"LIST\x04\0\0\0INFO"),
        // After the stream description, which is the first and last block.
        b"fLaC" => {
            bytes[4] = 0;
            bytes.splice(42..42, *b"\x81\0\0\x04tags");
        }
        _ => drop(bytes.splice(0..0, *b"ID3\x04\0\0\0\0\0\x04tags")),
    }
    let path = e.path.with_file_name(name);
    std::fs::write(&path, bytes)?;
    let other = scan(&path)?;
    ensure!(other.id != e.id, "Not another file");
    Ok(other)
}
fn sound(e: &Entry) -> Option<String> {
    audio_id::sound(&e.path, e.id, &|| true).ok()
}
/// A library that has read the sound of its songs, and shows them all.
fn library(songs: &[&Entry]) -> Library {
    let lib = Library::default();
    for e in songs {
        lib.entries.write().insert(e.id, (*e).clone());
    }
    let known: Vec<_> = songs.iter().map(|e| ((*e).clone(), sound(e))).collect();
    let mine = known.clone();
    lib.use_own_copies(
        move |id| mine.iter().find(|(e, _)| e.id == id)?.1.clone(),
        move |card| {
            let same = |(e, s): &&(Entry, Option<String>)| {
                e.id == card.id || s.is_some() && *s == card.sound
            };
            known.iter().find(same).map(|(e, _)| e.clone())
        },
    );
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
            // Two locks in one statement would wait for each other.
            let message = self.0.status.lock().message.clone();
            ensure!(
                start.elapsed() < Duration::from_secs(40),
                "Timed out at {what}: {message} {:?}",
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

fn compare_transfers(supplier: &Dj, guest: &Dj, other: &Dj, side: usize, e: &Entry) -> Result<()> {
    let clip = decode(e)?;
    ensure!(
        clip.data.iter().flatten().any(|x| x.abs() > 0.01),
        "A silent file proves nothing"
    );
    let before = [guest, other].map(|d| d.view().received);
    supplier.load(side, e)?;
    supplier.whole(side)?;
    let [own, sent] = [guest, other].map(|d| d.view().received);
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
    assert!(own < sent / 2, "the download did not wait for the copy");
    for d in [supplier, guest, other] {
        assert!(d.view().clips[&e.id].wave() == clip.wave(), "same picture");
    }
    Ok(())
}

fn three_formats(dir: &Path) -> Result<[Entry; 3]> {
    Ok([
        song(dir, "a.flac", flac)?,
        song(dir, "b.wav", wav)?,
        song(dir, "c.mp3", mp3)?,
    ])
}

#[test]
#[ignore = "real time: run with --ignored in release mode"]
fn a_guest_plays_its_own_flac_wav_and_mp3() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let songs = three_formats(dir.path())?;
    let invite = open(Relay::bind(Ipv4Addr::LOCALHOST, 0)?);
    let supplier = Dj::join(&invite, "Supplier", &songs.each_ref())?;
    // The guest's copies have other tags.
    let copies = [
        retag(&songs[0], "a2.flac")?,
        retag(&songs[1], "b2.wav")?,
        retag(&songs[2], "c2.mp3")?,
    ];
    let guest = Dj::far(&invite, "Guest", &copies.each_ref(), 40)?;
    let other = Dj::far(&invite, "Other", &[], 40)?;
    for (side, e) in songs.iter().enumerate() {
        compare_transfers(&supplier, &guest, &other, side, e)?;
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

fn take_over(supplier: &Dj, guest: &Dj, third: &Dj, other: &Dj) -> Result<()> {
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
    for d in [supplier, guest, third, other] {
        d.wait("new clock", |s| {
            s.status.lock().group.as_ref().unwrap().timing.leader == Some(target)
        })?;
    }
    guest.whole(0)?;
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
    take_over(&supplier, &guest, &third, &other)?;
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

#[derive(Debug, PartialEq)]
enum Told {
    Maybe,
    Same(Id),
    No,
}
/// A guest whose worker is this test, with the track on deck 1, and what it
/// tells the clock.
struct Desk {
    c: Box<Client>,
    link: SessionLink,
    sent: Arc<socket::Outbox>,
    jobs: Receiver<Job>,
}
fn desk(e: &Entry, spec_audio: Option<Id>) -> Result<Desk> {
    let (c, mut link, _) = super::super::tests::guest()?;
    let mut c = Box::new(c);
    let (control, sent) = Port::queued(false, Build::default(), 0)?;
    link.control = control;
    let (tx, jobs) = bounded(DECKS);
    c.own_jobs = Some(tx);
    c.lib = library(&[e]);
    let clip = decode(e)?;
    let mut decks: Box<[Option<Loading>; DECKS]> = Default::default();
    let mut card = Card::from_entry(e.clone());
    card.sound = sound(e);
    decks[0] = Some(Loading {
        card,
        source: Actor::Dj(9),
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
    // The file is wanted as soon as the track is on a deck. Its description
    // follows once the supplier has decoded it.
    assert_eq!(jobs.len(), 1);
    c.message(
        &link,
        Msg::Prepare(Spec {
            key: 7,
            id: e.id,
            frames: clip.frames(),
            peaks: vec![],
            audio: spec_audio,
            grid: None,
            match_gain: None,
        }),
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
    fn finish(&mut self) -> Result<Vec<Told>> {
        self.sent.try_iter().for_each(drop);
        let job = self.jobs.try_recv().context("No job")?;
        let mut found = false;
        let result = work(&self.c.lib, &job, || found = true);
        if found {
            let step = Done::Own(job.load.clone(), Ok(Step::Found));
            self.c.complete(&self.link, step)?;
        }
        self.c.complete(&self.link, Done::Own(job.load, result))?;
        self.told()
    }
    fn told(&self) -> Result<Vec<Told>> {
        let mut out = vec![];
        for b in self.sent.try_iter() {
            match serde_json::from_slice(&b)? {
                Msg::Decoded(7, id) => out.push(Told::Same(id)),
                Msg::Checking(7, true) => out.push(Told::Maybe),
                Msg::Checking(7, false) => out.push(Told::No),
                _ => {}
            }
        }
        Ok(out)
    }
}

fn matching_formats(e: &Entry, others: &[Entry]) -> Result<()> {
    for (e, name) in others
        .iter()
        .chain([e])
        .zip(["b2.flac", "c2.mp3", "a2.wav"])
    {
        let audio = decode(e)?.fingerprint(&|| true)?;
        let told = [Told::Maybe, Told::Same(audio)];
        assert_eq!(desk(e, Some(audio))?.finish()?, told);
        // The same sound in another file.
        let copy = retag(e, name)?;
        let mut d = desk(e, Some(audio))?;
        d.c.lib = library(&[&copy]);
        assert_eq!(d.finish()?, told, "{name}");
        let own = d.c.clips[&7].clone();
        let clip = decode(e)?;
        assert!((0..clip.frames()).all(|i| own.frame(i) == clip.frame(i)));
    }
    Ok(())
}

fn clock_reports(e: &Entry, audio: Id, clip: &Clip) -> Result<()> {
    let mut d = desk(e, Some(audio))?;
    assert_eq!(d.finish()?, [Told::Maybe, Told::Same(audio)]);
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
    assert_eq!(d.told()?, [Told::Same(audio)]);

    // The hash can also follow the decode here, or never come.
    let mut d = desk(e, None)?;
    assert_eq!(d.finish()?, [Told::Maybe]);
    d.c.message(&d.link, Msg::Decoded(7, audio))?;
    assert_eq!(d.told()?, [Told::Same(audio)]);
    Ok(())
}

fn refused(d: &mut Desk, told: &[Told]) -> Result<()> {
    assert_eq!(d.finish()?, told);
    assert!(d.c.clips[&7].page(0).is_none());
    d.c.own_copies(&d.link)?;
    assert!(d.jobs.is_empty(), "no second try");
    Ok(())
}

fn private_copy(e: &Entry, audio: Id, failed: &[Told]) -> Result<()> {
    let mut d = desk(e, Some(audio))?; // a private one
    d.c.lib = Library::default();
    d.c.lib.entries.write().insert(e.id, e.clone());
    d.c.lib.use_own_copies(|_| None, |_| None);
    refused(&mut d, &[])?;
    let mut d = desk(e, Some(audio))?; // private once it is decoded
    let (own, asked) = (e.clone(), std::sync::atomic::AtomicBool::new(false));
    d.c.lib = Library::default();
    d.c.lib.use_own_copies(
        |_| None,
        move |_| (!asked.swap(true, Ordering::Relaxed)).then(|| own.clone()),
    );
    refused(&mut d, failed)?;
    let mut d = desk(e, Some(audio))?; // no rule to ask
    d.c.lib = Library::default();
    d.c.lib.entries.write().insert(e.id, e.clone());
    refused(&mut d, &[])?;
    Ok(())
}

fn unavailable_copies(e: &Entry, audio: Id, other: &Entry) -> Result<()> {
    let failed = [Told::Maybe, Told::No];
    refused(&mut desk(e, Some(Id([9; 32])))?, &failed)?; // another sound
    let mut d = desk(e, Some(audio))?; // no such file here
    d.c.lib = library(&[other]);
    refused(&mut d, &[])?;
    private_copy(e, audio, &failed)?;
    let mut d = desk(e, Some(audio))?; // the file has changed
    std::fs::write(&e.path, b"RIFF")?;
    refused(&mut d, &failed)?;
    wav(&e.path)?;
    Ok(())
}

#[test]
fn only_an_exact_copy_this_dj_may_show_replaces_the_download() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = song(dir.path(), "a.wav", wav)?;
    let clip = decode(&e)?;
    let audio = clip.fingerprint(&|| true)?;

    let others = [
        song(dir.path(), "b.flac", flac)?,
        song(dir.path(), "c.mp3", mp3)?,
    ];
    matching_formats(&e, &others)?;
    clock_reports(&e, audio, &clip)?;
    unavailable_copies(&e, audio, &others[0])
}

/// The clock tells everyone but the supplier. If the supplier takes over the
/// clock, the new one starts from this description.
#[test]
fn a_supplier_keeps_its_own_hash_for_a_clock_it_may_run() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = song(dir.path(), "a.wav", wav)?;
    let clip = decode(&e)?;
    let audio = clip.fingerprint(&|| true)?;
    let mut d = desk(&e, None)?;
    d.c.sources.insert(7, clip);
    d.c.own.clear();
    d.jobs.try_iter().for_each(drop);
    {
        let mut status = d.c.status.lock();
        let view = status.group.as_mut().unwrap();
        view.decks[0].as_mut().unwrap().source = d.c.role;
        status.group.as_mut().unwrap().people.push(Person {
            role: Actor::Dj(9),
            connected: true,
            ..Default::default()
        });
    }
    d.c.own_copies(&d.link)?;
    assert_eq!(d.finish()?, [Told::Same(audio)]);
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
        let d = desk(&e, Some(audio))?;
        let job = d.jobs.try_recv()?;
        let (asked, started) = bounded(0);
        let (resume, wait) = bounded::<()>(0);
        let lib = library(&[&e]);
        let decode = thread::spawn(move || {
            let count = std::cell::Cell::new(0);
            let Want::Find(card) = &job.want else {
                bail!("No file wanted")
            };
            let current = || {
                count.set(count.get() + 1);
                if count.get() == 100 {
                    asked.send(()).unwrap();
                    let _ = wait.recv();
                }
                job.load.current()
            };
            lib.own_copy(card, &current, || ()).map(drop)
        });
        started.recv_timeout(Duration::from_secs(60))?;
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
        let empty = Msg::Progress {
            decks: Default::default(),
            samples: vec![],
            transfers: vec![],
        };
        d.c.message(&d.link, empty).unwrap();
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

#[test]
fn a_distant_dj_sees_the_whole_waveform_long_before_the_whole_track() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let e = song(dir.path(), "a.wav", wav)?;
    let invite = open(Relay::bind(Ipv4Addr::LOCALHOST, 0)?);
    let supplier = Dj::join(&invite, "A", &[&e])?;
    let guest = Dj::far(&invite, "B", &[], 135)?;
    supplier.load(0, &e)?;
    let clip = || guest.view().clips.get(&e.id).cloned();
    guest.wait("waveform", |s| {
        let clip = s
            .status
            .lock()
            .group
            .as_ref()
            .unwrap()
            .clips
            .get(&e.id)
            .cloned();
        clip.is_some_and(|c| c.picture().whole)
    })?;
    let clip = clip().unwrap();
    let pages = clip.frames().div_ceil(PAGE);
    let here = (0..pages).filter(|&i| clip.page(i).is_some()).count();
    println!("{here} of {pages} pages when the waveform was complete");
    assert!(here < pages / 2, "{here} of {pages} pages were needed");
    assert_eq!(clip.wave(), decode(&e)?.wave());
    guest.whole(0)?;
    assert_eq!(clip.wave(), decode(&e)?.wave());
    Ok(())
}
