//! Synthetic audio, fake video packets, and two sockets on loopback only.
use super::*;
use crossbeam_channel::{Sender, bounded};
use std::{
    io::{Read, Write},
    net::{Shutdown, TcpListener, TcpStream},
};
use wire::{Amf::*, Event, Reader};

// Minimal envelopes for the packet tests. No external encoder or display.
const CONFIG: &[u8] = &[
    1, 100, 0, 31, 255, 225, 0, 4, 0x67, 100, 0, 31, 1, 0, 2, 0x68, 1,
];
const KEY: &[u8] = &[0, 0, 0, 2, 0x65, 1];
const DELTA: &[u8] = &[0, 0, 0, 2, 0x41, 2];
const SIZE: Size = Size {
    width: 1280,
    height: 720,
    fps: 30,
    kbps: 3500,
};

fn listener() -> TcpListener {
    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    server.set_nonblocking(true).unwrap();
    server
}
/// A custom server on this computer. Every connection in a test is one.
fn local(port: u16) -> Target {
    target(Service::Custom, &format!("rtmp://127.0.0.1:{port}/live"))
}
fn target(service: Service, server: &str) -> Target {
    Target {
        service,
        address: Service::Custom.address(Some(server)).unwrap(),
        key: String::from("fixture").into(),
    }
}
fn stream_to(targets: Vec<Target>) -> (Broadcast, Sender<Block>) {
    let (tx, rx) = bounded(16);
    let stream = Broadcast::start(targets, rx, SIZE.width, SIZE.height, SIZE.fps, SIZE.kbps);
    (stream.unwrap(), tx)
}
fn start(server: &TcpListener) -> (Broadcast, Sender<Block>) {
    stream_to(vec![local(server.local_addr().unwrap().port())])
}
fn unsent() -> Broadcast {
    Broadcast {
        outputs: vec![Arc::default()],
    }
}
impl Broadcast {
    fn first(&self) -> Status {
        self.status().remove(0)
    }
}
#[track_caller]
fn wait(mut condition: impl FnMut() -> bool) {
    let until = Instant::now() + Duration::from_secs(6);
    while !condition() {
        assert!(
            Instant::now() < until,
            "timed out waiting for a local worker"
        );
        thread::sleep(Duration::from_millis(5));
    }
}
#[track_caller]
fn incoming(server: &TcpListener) -> TcpStream {
    let mut found = None;
    wait(|| {
        found = server.accept().ok();
        found.is_some()
    });
    let io = found.unwrap().0;
    io.set_nonblocking(false).unwrap();
    io.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
    io.set_write_timeout(Some(Duration::from_secs(3))).unwrap();
    io
}
fn answer(io: &mut TcpStream, items: &[wire::Amf<'_>]) {
    let data = wire::amf(items);
    assert!(data.len() <= 128);
    io.write_all(&wire::chunks(3, 20, 0, 0, &data)).unwrap();
}
/// The last keyframe as it goes out again without a page.
const HELD: &[u8] = &[0x17, 1, 0, 0, 0, 0, 0, 0, 2, 9, 0x10];
fn held(key: &[u8]) -> Vec<u8> {
    [HELD, key].concat()
}
struct Server {
    io: TcpStream,
    reader: Reader<TcpStream>,
}
impl Server {
    /// Everything up to the key, which is left unanswered.
    fn greet(listen: &TcpListener) -> Self {
        let mut io = incoming(listen);
        let mut hello = [0; 1537];
        io.read_exact(&mut hello).unwrap();
        assert_eq!(hello[0], 3);
        let mut response = [0; 3073];
        response[0] = 3;
        response[1537..].copy_from_slice(&hello[1..]);
        io.write_all(&response).unwrap();
        io.read_exact(&mut hello[1..]).unwrap();
        let mut reader = Reader::new(io.try_clone().unwrap());
        let (kind, body) = reader.message().unwrap();
        assert_eq!(kind, 20);
        assert!(body.starts_with(&wire::amf(&[Text("connect"), Number(1.)])));
        let has = |body: &[u8], text: &[u8]| body.windows(text.len()).any(|b| b == text);
        assert!(!has(&body, b"fixture"));
        assert!(has(
            &body,
            &wire::amf(&[Object(&[("app", Text("live"))])])[1..14]
        ));
        answer(&mut io, &[Text("_result"), Number(1.), Null, Null]);
        for (n, name) in [
            (2., "releaseStream"),
            (3., "FCPublish"),
            (4., "createStream"),
        ] {
            let (kind, body) = reader.message().unwrap();
            assert!(kind == 20 && body.starts_with(&wire::amf(&[Text(name), Number(n)])));
        }
        // An unrelated result must not choose the publishing stream.
        answer(&mut io, &[Text("_result"), Number(2.), Null, Number(1.)]);
        answer(&mut io, &[Text("_result"), Number(4.), Null, Number(9.)]);
        let (kind, body) = reader.message().unwrap();
        assert!(
            kind == 20
                && body.starts_with(&wire::amf(&[
                    Text("publish"),
                    Number(5.),
                    Null,
                    Text("fixture"),
                    Text("live")
                ]))
        );
        Self { io, reader }
    }
    fn accept(listen: &TcpListener, accept: bool) -> Self {
        let mut server = Self::greet(listen);
        let code = if accept {
            "NetStream.Publish.Start"
        } else {
            "NetStream.Publish.BadName"
        };
        answer(
            &mut server.io,
            &[
                Text("onStatus"),
                Number(0.),
                Null,
                Object(&[("code", Text(code)), ("description", Text("fixture"))]),
            ],
        );
        server
    }
    fn headers(&mut self, stream: &Broadcast, fps: u32) {
        let rate = stream.first().audio_kbps;
        assert!(matches!(rate, 192 | 256 | 320));
        let (kind, body) = self.reader.message().unwrap();
        assert_eq!(kind, 18);
        for (name, value) in [
            ("audiodatarate", rate),
            ("audiosamplerate", 48000),
            ("framerate", fps),
        ] {
            let expected = [name.as_bytes(), &wire::amf(&[Number(value.into())])].concat();
            assert!(body.windows(expected.len()).any(|bytes| bytes == expected));
        }
        assert!(body.starts_with(&wire::amf(&[Text("@setDataFrame"), Text("onMetaData")])));
        assert_eq!(
            self.reader.message().unwrap(),
            (8, vec![0xaf, 0, 0x11, 0x90])
        );
        assert_eq!(
            self.reader.message().unwrap(),
            (9, [&[0x17, 0, 0, 0, 0][..], CONFIG].concat())
        );
    }
    /// The next frame from the page. A busy computer can be late enough for
    /// the last one to go out again in between.
    #[track_caller]
    fn next_video(&mut self) -> Vec<u8> {
        loop {
            let data = self.next_picture();
            if !data.starts_with(HELD) {
                return data;
            }
        }
    }
    #[track_caller]
    fn next_picture(&mut self) -> Vec<u8> {
        // Six seconds of sound, as in wait().
        for _ in 0..300 {
            let (kind, data) = self.reader.message().unwrap();
            if kind == 9 {
                return data;
            }
        }
        panic!("no video packets");
    }
}

#[test]
fn stream_rate_always_identifies_one_frame_size() {
    for rate in [2500, 3000, 3500] {
        assert_eq!(video_size(rate), Some((1280, 720)));
    }
    assert_eq!(video_size(5000), Some((1920, 1080)));
    for rate in [0, 2999, 4000, 6000] {
        assert_eq!(video_size(rate), None);
    }
}

#[test]
fn a_stream_needs_a_bare_key_and_a_bounded_tap() {
    let try_key = |key: &str, rx| {
        let mut to = local(1);
        to.key = String::from(key).into();
        Broadcast::start(vec![to], rx, 1280, 720, 30, 3500).is_err()
    };
    for key in ["", "not a key", "rtmp://localhost/live"] {
        assert!(try_key(key, bounded(16).1));
    }
    assert!(try_key("fixture", crossbeam_channel::unbounded().1));
    assert!(Broadcast::start(Vec::new(), bounded(16).1, 1280, 720, 30, 3500).is_err());
}

#[test]
fn an_owned_frame_reaches_the_queue_without_a_second_allocation() {
    let stream = unsent();
    stream.outputs[0].inner.lock().queue.open = true;
    assert!(stream.video_config(CONFIG));
    let packet = KEY.to_vec();
    let original = packet.as_ptr();
    assert!(stream.video(1., true, packet));
    let mut inner = stream.outputs[0].inner.lock();
    let mut status = Status::default();
    let sent = inner
        .queue
        .pop(Instant::now() + Duration::from_millis(80), &mut status)
        .unwrap();
    assert_eq!(*sent.data, KEY);
    assert_eq!(sent.data.as_ptr(), original);
}

#[test]
fn a_stall_of_the_sound_worker_costs_no_picture() {
    let stream = unsent();
    let shared = &stream.outputs[0];
    assert!(stream.video_config(CONFIG));
    shared.inner.lock().queue.open = true;
    let start = Instant::now();
    let at = |ms| start + Duration::from_millis(ms);
    let [key, delta] = [KEY, DELTA].map(|data| Arc::new(data.to_vec()));
    shared.inner.lock().clock.audio(start);
    assert!(shared.video(at(0), 0., true, Some(&key)));
    // The sound stands still for half a second, then catches up at once.
    assert!(shared.video(at(500), 500., false, Some(&delta)));
    for _ in 0..50 {
        shared.inner.lock().clock.audio(at(510));
    }
    assert!(shared.video(at(533), 533., false, Some(&delta)));
    assert!(!stream.need_keyframe());
    let state = shared.inner.lock();
    assert_eq!(state.status.video_dropped, 0);
    assert!(state.queue.duration() > 0);
}

#[test]
fn malformed_and_truncated_inputs_cannot_set_a_video_clock_or_decoder() {
    let stream = unsent();
    for n in 0..CONFIG.len() {
        assert!(!stream.video_config(&CONFIG[..n]));
    }
    assert!(stream.video_config(CONFIG));
    for n in 0..KEY.len() {
        assert!(!stream.video(0., true, &KEY[..n]));
    }
    assert!(!stream.video(f64::INFINITY, true, KEY));
    assert!(!stream.video(f64::NAN, true, KEY));
    assert!(!stream.video(1., true, DELTA));
    assert!(!stream.video(2., false, KEY));
    assert!(stream.video(3., true, KEY));
    stream.stop();
    assert!(!stream.video(4., true, KEY));
}

#[test]
fn chunk_boundaries_and_extended_timestamps() {
    let body: Vec<u8> = (0..10_000).map(|i| (i % 251) as u8).collect();
    for ts in [5, 0xff_fffe, 0xff_ffff, 20_000_000] {
        let mut data = wire::chunks(2, 1, 0, 0, &(wire::CHUNK as u32).to_be_bytes());
        let bytes = wire::chunks(6, 9, 9, ts, &body);
        assert_eq!(&bytes[8..12], &9u32.to_le_bytes());
        if ts >= 0xff_ffff {
            assert_eq!(&bytes[12..16], &ts.to_be_bytes());
            assert_eq!(
                &bytes[17 + wire::CHUNK..21 + wire::CHUNK],
                &ts.to_be_bytes()
            );
        }
        data.extend(bytes);
        let mut reader = Reader::new(&data[..]);
        assert_eq!(reader.message().unwrap(), (9, body.clone()));
    }
}

#[test]
fn refuses_malformed_replies_and_checks_the_status_field() {
    for b in [&[][..], &[2], &[2, 0], &[2, 255, 255], &[0; 16]] {
        let data = wire::chunks(3, 20, 0, 0, b);
        assert_eq!(Reader::new(&data[..]).next(), Err(Fault::Invalid));
    }
    let body = wire::amf(&[
        Text("onStatus"),
        Number(0.),
        Null,
        Object(&[
            ("description", Text("NetStream.Publish.Start")),
            ("code", Text("other")),
        ]),
    ]);
    let raw = wire::chunks(3, 20, 0, 0, &body);
    assert_eq!(Reader::new(&raw[..]).next(), Ok(Event::Ignore));
    let raw = wire::chunks(2, 1, 0, 0, &[0; 4]);
    assert_eq!(Reader::new(&raw[..]).next(), Err(Fault::Invalid));
    let raw = wire::chunks(2, 5, 0, 0, &10u32.to_be_bytes());
    let mut reader = Reader::new(&raw[..]);
    assert_eq!(reader.next(), Ok(Event::Ignore));
    assert_eq!(reader.next(), Ok(Event::Ack(16)));
}

#[test]
fn reports_two_seconds_of_throughput_and_bounded_retry_delays() {
    let mut meter = Meter::default();
    let t = Instant::now();
    meter.add(t, 500_000);
    meter.add(t + Duration::from_secs(1), 375_000);
    assert_eq!(meter.kbps(t + Duration::from_millis(1999)), 3500);
    assert_eq!(meter.kbps(t + Duration::from_secs(2)), 1500);
    assert_eq!(meter.kbps(t + Duration::from_secs(3)), 0);
    assert_eq!(
        [0, 1, 2, 3, 99].map(|n| backoff(n).as_secs()),
        [1, 2, 5, 5, 5]
    );
}

#[test]
fn cancellation_interrupts_a_stalled_handshake_and_releases_the_tap() {
    let server = listener();
    let (stream, tx) = start(&server);
    assert!(stream.video_config(CONFIG));
    let mut socket = incoming(&server);
    socket.read_exact(&mut [0; 1537]).unwrap();
    let other = Arc::downgrade(&stream.outputs[0]);
    let t = Instant::now();
    stream.stop();
    assert_eq!(stream.first().state, "stopped");
    drop(stream);
    wait(|| other.upgrade().is_none());
    assert!(t.elapsed() < Duration::from_secs(1));
    assert!(tx.try_send([[0.; 2]; 480]).is_err());
}

#[test]
fn a_refused_stream_stops_and_does_not_echo_the_service_reply() {
    let server = listener();
    let (stream, _tx) = start(&server);
    assert!(stream.video_config(CONFIG));
    let _peer = Server::accept(&server, false);
    wait(|| stream.first().state == "failed");
    let status = stream.first();
    assert_eq!(status.retries, 0);
    assert!(!serde_json::to_string(&status).unwrap().contains("fixture"));
    assert_eq!(
        status.error.unwrap(),
        "Custom server refused the stream. Check the stream key."
    );
}

#[test]
fn a_service_that_hangs_up_on_the_key_says_so_until_it_has_worked_once() {
    let server = listener();
    let port = server.local_addr().unwrap().port();
    let (stream, _tx) = stream_to(vec![target(
        Service::Twitch,
        &format!("rtmp://127.0.0.1:{port}/live"),
    )]);
    assert!(stream.video_config(CONFIG));
    let peer = Server::greet(&server);
    peer.io.shutdown(Shutdown::Both).unwrap();
    wait(|| stream.first().state == "reconnecting");
    assert_eq!(
        stream.first().error.unwrap(),
        "Twitch closed the connection. Check the stream key."
    );
    let mut peer = Server::accept(&server, true);
    peer.headers(&stream, SIZE.fps);
    wait(|| stream.need_keyframe());
    assert!(stream.video(1., true, KEY));
    peer.next_video();
    wait(|| stream.first().state == "live");
    assert_eq!(stream.first().error, None);
    drop(peer);
    let peer = Server::greet(&server);
    peer.io.shutdown(Shutdown::Both).unwrap();
    wait(|| stream.first().retries == 3);
    assert_eq!(
        stream.first().error.unwrap(),
        "Could not send to Twitch. Trying again."
    );
}

#[test]
fn two_destinations_share_one_encode_and_fail_alone() {
    let servers = [listener(), listener(), listener()];
    let targets = [Service::Vrcdn, Service::Twitch, Service::Kick]
        .iter()
        .zip(&servers)
        .map(|(&service, server)| {
            let port = server.local_addr().unwrap().port();
            target(service, &format!("rtmp://127.0.0.1:{port}/live"))
        })
        .collect();
    let (stream, _tx) = stream_to(targets);
    assert!(stream.video_config(CONFIG));
    let mut club = Server::accept(&servers[0], true);
    let mut channel = Server::accept(&servers[1], true);
    let _refused = Server::accept(&servers[2], false);
    club.headers(&stream, SIZE.fps);
    channel.headers(&stream, SIZE.fps);
    let states = || stream.status().iter().map(|s| s.state).collect::<Vec<_>>();
    wait(|| states()[2] == "failed");
    let open = |n: usize| stream.outputs[n].inner.lock().queue.open;
    wait(|| open(0) && open(1));
    // Capture times have to keep up with the sound, as on the page.
    let page = Instant::now();
    let video = |key: bool| {
        thread::sleep(Duration::from_millis(33));
        let at = page.elapsed().as_secs_f64() * 1000.;
        assert!(stream.video(at, key, if key { KEY } else { DELTA }));
    };
    video(true);
    let frame = [&[0x17, 1, 0, 0, 0][..], KEY].concat();
    assert_eq!(club.next_video(), frame);
    assert_eq!(channel.next_video(), frame);
    wait(|| states() == ["live", "live", "failed"]);
    // Twitch drops. The club never misses a frame while it comes back.
    channel.io.shutdown(Shutdown::Both).unwrap();
    wait(|| states()[1] == "reconnecting");
    assert_eq!(overall(&stream.status()).state, "live");
    assert_eq!(overall(&stream.status()).error, None);
    let mut shown = 2;
    let mut channel = thread::scope(|scope| {
        let back = scope.spawn(|| Server::accept(&servers[1], true));
        while !back.is_finished() {
            let key = stream.need_keyframe();
            video(key);
            let next = [&[0x27, 1, 0, 0, 0][..], DELTA].concat();
            assert_eq!(club.next_video(), if key { frame.clone() } else { next });
            shown += 1;
        }
        back.join().unwrap()
    });
    channel.headers(&stream, SIZE.fps);
    wait(|| stream.need_keyframe());
    video(true);
    assert_eq!(channel.next_video(), frame);
    assert_eq!(club.next_video(), frame);
    wait(|| stream.first().video_sent >= shown);
    let [club, channel, refused] = &stream.status()[..] else {
        panic!("one status each");
    };
    assert_eq!((club.retries, club.video_dropped), (0, 0));
    assert_eq!((channel.retries, refused.retries), (1, 0));
    assert_eq!(
        refused.error.as_deref(),
        Some("Kick refused the stream. Check the stream key.")
    );
    stream.stop();
    assert_eq!(states(), ["stopped", "stopped", "failed"]);
}

/// A trusted certificate for one address, made for this test and signed by
/// itself.
fn identity(ip: [u8; 4]) -> Arc<rustls::ServerConfig> {
    use ed25519_dalek::{Signer, SigningKey};
    use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
    fn der(tag: u8, parts: &[&[u8]]) -> Vec<u8> {
        let body = parts.concat();
        let mut out = vec![tag];
        match body.len() {
            n @ 0..=127 => out.push(n as u8),
            n @ 128..=255 => out.extend([0x81, n as u8]),
            n => out.extend([0x82, (n >> 8) as u8, n as u8]),
        }
        [out, body].concat()
    }
    let key = SigningKey::from_bytes(&rand::random());
    let algorithm = der(0x30, &[&[6, 3, 0x2b, 0x65, 0x70]]);
    let common = der(0x30, &[&[6, 3, 0x55, 4, 3], &der(0x0c, &[b"test"])]);
    let name = der(0x30, &[&der(0x31, &[&common])]);
    let years = [b"200101000000Z", b"490101000000Z"].map(|at| der(0x17, &[at]));
    let public = der(3, &[&[0], key.verifying_key().as_bytes()]);
    let address = der(4, &[&der(0x30, &[&der(0x87, &[&ip])])]);
    let alternative = der(0x30, &[&[6, 3, 0x55, 0x1d, 0x11], &address]);
    let body = der(
        0x30,
        &[
            &der(0xa0, &[&[2, 1, 2]]),
            &[2, 1, 1],
            &algorithm,
            &name,
            &der(0x30, &[&years[0], &years[1]]),
            &name,
            &der(0x30, &[&algorithm, &public]),
            &der(0xa3, &[&der(0x30, &[&alternative])]),
        ],
    );
    let signature = der(3, &[&[0], &key.sign(&body).to_bytes()]);
    let certificate = CertificateDer::from(der(0x30, &[&body, &algorithm, &signature]));
    let secret = der(4, &[&der(4, &[key.as_bytes()])]);
    let private = PrivatePkcs8KeyDer::from(der(0x30, &[&[2, 1, 0], &algorithm, &secret]));
    *rtmp::TEST_ROOT.lock() = Some(certificate.clone());
    #[expect(deprecated, reason = "The room connections use the same provider")]
    let provider = rustls::crypto::ring::default_provider();
    Arc::new(
        rustls::ServerConfig::builder_with_provider(provider.into())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![certificate], private.into())
            .unwrap(),
    )
}

/// Take TLS off one connection and pass it on to the plain test receiver.
fn unwrap_tls(secure: &TcpListener, plain: &TcpListener, id: Arc<rustls::ServerConfig>) {
    let outside = incoming(secure);
    let mut inside = TcpStream::connect(plain.local_addr().unwrap()).unwrap();
    outside.set_nonblocking(true).unwrap();
    inside.set_nonblocking(true).unwrap();
    let session = rustls::ServerConnection::new(id).unwrap();
    let mut outside = rustls::StreamOwned::new(session, outside);
    thread::spawn(move || {
        fn pass(from: &mut impl Read, to: &mut impl Write) -> std::io::Result<()> {
            let mut bytes = [0; 16384];
            match from.read(&mut bytes) {
                Ok(0) => return Err(std::io::ErrorKind::UnexpectedEof.into()),
                Ok(n) => to.write_all(&bytes[..n])?,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => (),
                Err(e) => return Err(e),
            }
            Ok(())
        }
        while pass(&mut outside, &mut inside).is_ok() && pass(&mut inside, &mut outside).is_ok() {
            thread::sleep(Duration::from_millis(1));
        }
    });
}

#[test]
fn rtmps_checks_the_server_before_sending_the_key_and_reconnects() {
    let (secure, plain) = (listener(), listener());
    let port = secure.local_addr().unwrap().port();
    let to = || target(Service::Twitch, &format!("rtmps://127.0.0.1:{port}/live"));
    let another = identity([127, 0, 0, 2]);
    let (stream, _tx) = stream_to(vec![to()]);
    assert!(stream.video_config(CONFIG));
    let mut session = rustls::ServerConnection::new(another).unwrap();
    let mut wrong = incoming(&secure);
    while session.complete_io(&mut wrong).is_ok_and(|n| n != (0, 0)) {}
    let mut told = Vec::new();
    let _ = session.reader().read_to_end(&mut told);
    assert!(told.is_empty());
    wait(|| stream.first().state == "reconnecting");
    drop((stream, wrong));

    let id = identity([127, 0, 0, 1]);
    let (stream, _tx) = stream_to(vec![to()]);
    assert!(stream.video_config(CONFIG));
    for n in 0..2 {
        unwrap_tls(&secure, &plain, id.clone());
        let mut peer = Server::accept(&plain, true);
        peer.headers(&stream, SIZE.fps);
        wait(|| stream.need_keyframe());
        let mut frame = vec![7; 60_000];
        frame[..5].copy_from_slice(&[0, 0, 0xea, 0x5c, 0x65]);
        if n == 1 {
            assert_eq!(peer.next_picture(), held(&frame));
        }
        assert!(stream.video(5. + n as f64, true, &frame));
        assert_eq!(peer.next_video()[5..], frame);
        wait(|| stream.first().state == "live");
        assert_eq!(stream.first().retries, n);
    }
    stream.stop();
}

#[test]
#[ignore = "timed callback rehearsal using Windows AAC"]
fn a_batched_master_delivers_all_of_its_samples_without_silence() {
    let server = listener();
    let (stream, tx) = start(&server);
    let block = [[0.25, -0.25]; 480];
    tx.try_send(block).unwrap();
    wait(|| stream.first().audio_kbps > 0);
    let before = stream.first().silence;
    let mut delivered = 1;
    for frames in [2048, 4096, 1536, 6144] {
        let start = Instant::now();
        let mut sent = 0;
        for callback in 1..=12 {
            let samples = callback * frames;
            let due = start + Duration::from_secs_f64(samples as f64 / 48000.);
            thread::sleep(due.saturating_duration_since(Instant::now()));
            while sent + 480 <= samples {
                tx.try_send(block).unwrap();
                delivered += 1;
                sent += 480;
            }
        }
        wait(|| tx.is_empty());
        println!(
            "buffer {frames}, {delivered} real blocks, {} silent",
            stream.first().silence - before
        );
    }
    let silent = stream.first().silence;
    drop(tx);
    wait(|| stream.first().silence > silent);
    stream.stop();
    assert_eq!(silent, before);
}

#[test]
fn a_lower_frame_rate_reaches_the_mux_with_the_same_audio_format() {
    let server = listener();
    let (_tx, rx) = bounded(16);
    let port = server.local_addr().unwrap().port();
    let stream = Broadcast::start(vec![local(port)], rx, 1280, 720, 15, 3000).unwrap();
    assert!(stream.video_config(CONFIG));
    let mut peer = Server::accept(&server, true);
    peer.headers(&stream, 15);
    stream.stop();
}

#[test]
fn loopback_reconnects_with_fresh_headers_and_a_keyframe_while_audio_keeps_going() {
    let server = listener();
    let (stream, tx) = start(&server);
    assert!(stream.video_config(CONFIG));
    for n in 0..2 {
        let mut peer = Server::accept(&server, true);
        peer.headers(&stream, SIZE.fps);
        if n == 1 {
            assert_eq!(peer.next_picture(), held(KEY));
        }
        wait(|| stream.need_keyframe());
        assert!(stream.video(5., false, DELTA));
        assert!(stream.need_keyframe());
        assert!(stream.video(38., true, KEY));
        assert_eq!(peer.next_video(), [&[0x17, 1, 0, 0, 0][..], KEY].concat());
        wait(|| stream.first().state == "live");
        assert!(stream.video(71., false, DELTA));
        assert_eq!(peer.next_video(), [&[0x27, 1, 0, 0, 0][..], DELTA].concat());
        let ping = [0, 6, 0, 0, 0, 7];
        peer.io.write_all(&wire::chunks(2, 4, 0, 0, &ping)).unwrap();
        let (mut audio, mut pong) = (false, false);
        for _ in 0..100 {
            let (kind, data) = peer.reader.message().unwrap();
            audio |= kind == 8 && data.starts_with(&[0xaf, 1]);
            pong |= kind == 4 && data == [0, 7, 0, 0, 0, 7];
            if audio && pong {
                break;
            }
        }
        assert!(audio && pong);
        assert!(stream.first().sent > 0 && stream.first().kbps > 0);
        if n == 0 {
            peer.io.shutdown(Shutdown::Both).unwrap();
            wait(|| stream.first().state == "reconnecting");
            assert!(stream.first().retry_ms > 0);
            assert!(stream.video(100., false, DELTA));
            tx.try_send([[0.1; 2]; 480]).unwrap();
        } else {
            let status = stream.first();
            assert_eq!(status.retries, 1);
            assert!(status.video_sent >= 5);
            assert!(status.video_dropped >= 3 && status.silence > 0 && status.live_ms >= 900);
            stream.stop();
        }
    }
    assert_eq!(stream.first().state, "stopped");
}

/// How far a picture can be ahead of the last sound packet, in milliseconds:
/// the time a late callback is waited for, and four AAC frames in the encoder.
const LATE: u32 = TAP_BLOCKS as u32 * 10 + 4 * 1024 / 48;

#[test]
fn the_sound_goes_on_with_a_still_picture_until_another_page_draws() {
    let server = listener();
    let (stream, tx) = start(&server);
    thread::spawn(move || {
        let began = Instant::now();
        for tick in 1.. {
            let due = began + Duration::from_millis(tick * 10);
            thread::sleep(due.saturating_duration_since(Instant::now()));
            if let Err(crossbeam_channel::TrySendError::Disconnected(_)) =
                tx.try_send([[0.25, -0.25]; 480])
            {
                break;
            }
        }
    });
    assert!(stream.video_config(CONFIG));
    let mut peer = Server::accept(&server, true);
    peer.headers(&stream, SIZE.fps);
    wait(|| stream.need_keyframe());
    assert!(stream.video(90_000., true, KEY));
    assert!(stream.video(90_033., false, DELTA));
    // Every sound packet follows the one before it, whatever the picture does.
    let mut sound: Option<u32> = None;
    let mut picture = |peer: &mut Server| {
        for _ in 0..200 {
            let (kind, data) = peer.reader.message().unwrap();
            let at = peer.reader.at;
            if kind == 9 {
                let heard = sound.unwrap_or(at);
                assert!(at.abs_diff(heard) <= LATE, "picture {at}, sound {heard}");
                return (at, data);
            }
            assert_eq!((kind, data[0]), (8, 0xaf));
            if let Some(before) = sound.replace(at) {
                // Sound from before the first picture starts at zero with it.
                let least = if before == 0 { 0 } else { 21 };
                assert!((least..=22).contains(&(at - before)), "{before} to {at}");
            }
        }
        panic!("no picture");
    };
    assert_eq!(picture(&mut peer).1[5..], *KEY);
    let (mut last, data) = picture(&mut peer);
    assert_eq!(data[5..], *DELTA);
    // The page is gone.
    for _ in 0..3 {
        let (at, data) = picture(&mut peer);
        assert_eq!(data, held(KEY));
        // A stalled computer loses sound time, never the order.
        assert!(at > last && at - last < 2000, "{last} to {at}");
        last = at;
    }
    assert_eq!((stream.first().state, stream.first().retries), ("live", 0));
    // The new one has a clock and an encoder of its own.
    let mut next = CONFIG.to_vec();
    next[3] = 40;
    assert!(stream.video_config(&next));
    assert!(stream.need_keyframe());
    assert!(stream.video(0., false, DELTA));
    assert!(stream.video(33., true, KEY));
    assert_eq!(picture(&mut peer).1[5..], next);
    let (at, data) = picture(&mut peer);
    assert_eq!(data[5..], *KEY);
    assert!(at > last);
    let status = stream.first();
    assert_eq!(
        (status.state, status.retries, status.audio_dropped),
        ("live", 0, 0)
    );
}

#[test]
fn a_refusal_after_a_drop_is_tried_again_and_needs_no_page() {
    let server = listener();
    let (stream, _tx) = start(&server);
    assert!(stream.video_config(CONFIG));
    let mut peer = Server::accept(&server, true);
    peer.headers(&stream, SIZE.fps);
    wait(|| stream.need_keyframe());
    assert!(stream.video(5., true, KEY));
    peer.next_video();
    wait(|| stream.first().state == "live");
    drop(peer);
    let _refused = Server::accept(&server, false);
    wait(|| stream.first().retries == 2);
    assert_eq!(stream.first().state, "reconnecting");
    assert_eq!(
        stream.first().error.unwrap(),
        "Could not send to Custom server. Trying again."
    );
    let mut peer = Server::accept(&server, true);
    peer.headers(&stream, SIZE.fps);
    assert_eq!(peer.next_picture(), held(KEY));
    wait(|| stream.first().state == "live");
    assert_eq!(stream.first().error, None);
}

#[test]
fn changing_encoder_while_live_restarts_only_video_with_the_new_setup() {
    let server = listener();
    let (stream, _tx) = start(&server);
    assert!(stream.video_config(CONFIG));
    let mut peer = Server::accept(&server, true);
    peer.headers(&stream, SIZE.fps);
    wait(|| stream.need_keyframe());
    assert!(stream.video(20_000., true, KEY));
    assert_eq!(peer.next_video()[1], 1);
    let mut next = CONFIG.to_vec();
    next[3] = 40;
    assert!(stream.video_config(&next));
    assert!(stream.video(0., false, DELTA));
    assert!(stream.need_keyframe());
    assert!(stream.video(33., true, KEY));
    assert_eq!(peer.next_video(), [&[0x17, 0, 0, 0, 0][..], &next].concat());
    assert_eq!(peer.next_video(), [&[0x17, 1, 0, 0, 0][..], KEY].concat());
    assert_eq!(stream.first().retries, 0);
    stream.stop();
    assert!(!stream.need_keyframe());
    assert!(!stream.video(66., true, KEY));
    for _ in 0..20 {
        if peer.reader.message().is_err() {
            return;
        }
    }
    panic!("the sender kept writing after Stop");
}

#[test]
fn stopping_during_retry_does_not_affect_a_second_sender() {
    let a = listener();
    let b = listener();
    let (first, _a) = start(&a);
    let (second, _b) = start(&b);
    first.video_config(CONFIG);
    second.video_config(CONFIG);
    drop(incoming(&a));
    let mut peer = Server::accept(&b, true);
    peer.headers(&second, SIZE.fps);
    wait(|| first.first().retry_ms > 0);
    let weak = Arc::downgrade(&first.outputs[0]);
    drop(first);
    wait(|| weak.upgrade().is_none());
    assert!(second.video(0., true, KEY));
    assert_eq!(peer.next_video()[1], 1);
    assert_eq!(second.first().retries, 0);
    assert!(a.accept().is_err());
}

#[test]
fn stopping_a_backpressured_socket_releases_workers_and_never_blocks_the_tap() {
    let server = listener();
    let (stream, tx) = start(&server);
    stream.video_config(CONFIG);
    let mut peer = Server::accept(&server, true);
    peer.headers(&stream, SIZE.fps);
    wait(|| stream.need_keyframe());
    // Stop reading. Send enough to fill both TCP buffers and the send queue.
    let mut frame = vec![0; 1024 * 1024];
    let n = (frame.len() - 4) as u32;
    frame[..4].copy_from_slice(&n.to_be_bytes());
    frame[4] = 0x65;
    for i in 0..32 {
        assert!(stream.video(i as f64, true, &frame));
        let _ = tx.try_send([[0.; 2]; 480]);
    }
    wait(|| stream.first().video_dropped > 0);
    let weak = Arc::downgrade(&stream.outputs[0]);
    let t = Instant::now();
    stream.stop();
    drop(stream);
    wait(|| weak.upgrade().is_none());
    assert!(t.elapsed() < Duration::from_secs(1));
}

// Optional interoperability check. Supply one second of synthetic 720p30
// FLV with a one-second GOP, no B-frames, and an RTMP receiver on loopback.
#[test]
#[ignore = "needs a synthetic AVC fixture and a local RTMP receiver"]
fn send_synthetic_avc_to_local_receiver() {
    let port = std::env::var("SELECTA_TEST_RTMP_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let fixture = std::fs::read(std::env::var_os("SELECTA_TEST_AVC").unwrap()).unwrap();
    assert_eq!(&fixture[..3], b"FLV");
    let (tx, rx) = bounded(16);
    let stream = Broadcast::start(vec![local(port)], rx, 1280, 720, 30, 3500).unwrap();
    let mut rest = &fixture[13..];
    let mut frames = Vec::new();
    while !rest.is_empty() {
        let len = u32::from_be_bytes([0, rest[1], rest[2], rest[3]]) as usize;
        let data = &rest[11..11 + len];
        if rest[0] == 9 {
            match data[1] {
                0 => assert!(stream.video_config(&data[5..])),
                1 => frames.push((data[0] == 0x17, &data[5..])),
                _ => (),
            }
        }
        rest = &rest[11 + len + 4..];
    }
    assert_eq!(frames.len(), 30);
    wait(|| stream.need_keyframe());
    let start = Instant::now();
    let mut next = 0;
    // Supply the next GOP boundary as well. A recording muxer needs
    // that timestamp to set the final frame duration of the sixth GOP.
    for block in 0..=600 {
        let at = start + Duration::from_millis(block * 10);
        thread::sleep(at.saturating_duration_since(Instant::now()));
        let mut pcm = [[0.; 2]; 480];
        for (n, stereo) in pcm.iter_mut().enumerate() {
            let sample = ((block * 480 + n as u64) as f64 * std::f64::consts::TAU * 1000. / 48000.)
                .sin() as f32;
            *stereo = [0.5 * sample, 0.25 * sample];
        }
        tx.try_send(pcm).unwrap();
        if (block as usize) * 3 >= next * 10 {
            let (key, data) = frames[next % 30];
            assert!(stream.video(next as f64 * 1000. / 30., key, data));
            next += 1;
        }
    }
    wait(|| stream.first().video_sent == 181);
    let status = stream.first();
    assert_eq!(status.video_dropped, 0);
    assert_eq!(status.audio_dropped, 0);
    assert_eq!(status.retries, 0);
    assert!(status.sent > 1_000_000);
    assert!(status.kbps > 1000);
    stream.stop();
}

#[test]
fn interleaved_replies_preserve_an_incomplete_chunk_and_an_abort_releases_it() {
    let data = vec![13; wire::CHUNK + 23];
    let video = wire::chunks(6, 9, 1, 7, &data);
    let split = 12 + wire::CHUNK;
    let mut bytes = wire::chunks(2, 1, 0, 0, &(wire::CHUNK as u32).to_be_bytes());
    bytes.extend(&video[..split]);
    bytes.extend(wire::chunks(
        3,
        20,
        0,
        0,
        &wire::amf(&[Text("_result"), Number(1.)]),
    ));
    bytes.extend(&video[split..]);
    bytes.extend(&video[..split]);
    bytes.extend(wire::chunks(2, 2, 0, 0, &6u32.to_be_bytes()));
    bytes.extend(wire::chunks(6, 9, 1, 9, KEY));
    let mut reader = Reader::new(&bytes[..]);
    assert_eq!(reader.next(), Ok(Event::Connected));
    assert_eq!(reader.message(), Ok((9, data)));
    assert_eq!(reader.message(), Ok((9, KEY.to_vec())));
}

#[test]
fn the_outer_status_code_alone_decides_whether_publishing_started() {
    let nested = Object(&[("code", Text("NetStream.Publish.Start"))]);
    let body = wire::amf(&[
        Text("onStatus"),
        Number(0.),
        Null,
        Object(&[("info", nested), ("code", Text("NetStream.Publish.Denied"))]),
    ]);
    let bytes = wire::chunks(3, 20, 0, 0, &body);
    assert_eq!(Reader::new(&bytes[..]).next(), Err(Fault::Refused));
    for id in [0., 1.5, f64::NAN, u32::MAX as f64 + 1.] {
        let body = wire::amf(&[Text("_result"), Number(4.), Null, Number(id)]);
        let bytes = wire::chunks(3, 20, 0, 0, &body);
        assert_eq!(Reader::new(&bytes[..]).next(), Err(Fault::Invalid));
    }
}

#[test]
fn a_lost_connection_cannot_publish_a_partial_message() {
    let size = wire::chunks(2, 1, 0, 0, &(wire::CHUNK as u32).to_be_bytes());
    let body = vec![23; wire::CHUNK + 77];
    let video = wire::chunks(6, 9, 3, 0x100_0000, &body);
    let next = 16 + wire::CHUNK;
    for end in [
        0,
        1,
        11,
        15,
        16,
        next - 1,
        next,
        next + 1,
        next + 4,
        video.len() - 1,
    ] {
        let mut reader = Reader::new(size.as_slice().chain(&video[..end]));
        assert_eq!(reader.message(), Err(Fault::Closed));
    }
    let mut reader = Reader::new(size.as_slice().chain(video.as_slice()));
    assert_eq!(reader.message(), Ok((9, body)));
}

#[test]
fn decoder_config_requires_both_sets_and_preserves_high_profile_extensions() {
    let mut bytes = CONFIG[..6].to_vec();
    bytes[5] = 0xe2;
    for _ in 0..2 {
        bytes.extend_from_slice(&CONFIG[6..12]);
    }
    bytes.push(2);
    for _ in 0..2 {
        bytes.extend_from_slice(&CONFIG[13..]);
    }
    for end in 0..bytes.len() {
        assert!(!media::valid_config(&bytes[..end]));
    }
    assert!(media::valid_config(&bytes));
    bytes.extend_from_slice(&[0xfd, 0xf8, 0xf8, 0]);
    assert!(media::valid_config(&bytes));
    for index in [8, 14, 21, 25] {
        let mut bad = bytes.clone();
        bad[index] = 0;
        assert!(!media::valid_config(&bad));
    }
}

#[test]
fn reused_media_buffer_keeps_exact_tag_and_payload_across_chunk_boundaries() {
    let size = wire::chunks(2, 1, 0, 0, &(wire::CHUNK as u32).to_be_bytes());
    let payload: Vec<_> = (0..32_768).map(|i| i as u8).collect();
    let mut bytes = Vec::new();
    wire::write_chunks(&mut bytes, 6, 9, 3, 0, &[0x17, 1, 0, 0, 0], &payload);
    let buffer = bytes.as_ptr();
    for (csid, kind, tag) in [(5, 8, &[0xaf, 1][..]), (6, 9, &[0x27, 1, 0, 0, 0][..])] {
        for ts in [0xff_fffe, 0xff_ffff] {
            for n in [16_385, 8_193, 8_192, 4_097, 4_096, 4_095, 6] {
                let data = &payload[..n - tag.len()];
                wire::write_chunks(&mut bytes, csid, kind, 3, ts, tag, data);
                assert_eq!(bytes.as_ptr(), buffer);
                let extra = if ts >= 0xff_ffff { 4 } else { 0 };
                assert_eq!(
                    bytes.len(),
                    12 + extra + n + (n - 1) / wire::CHUNK * (1 + extra)
                );
                let mut reader = Reader::new(size.as_slice().chain(bytes.as_slice()));
                assert_eq!(reader.message(), Ok((kind, [tag, data].concat())));
            }
        }
    }
}
