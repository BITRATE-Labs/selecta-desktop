//! The audience mic with several members: how late everyone hears a voice, and
//! that all of them mix, and record, the same. Runs on loopback, or through a
//! local `wrangler dev` relay when SELECTA_ROOMS_LOCAL points at one.
use super::*;
use selecta_engine::take::{History, Player, Recorder};

pub(super) fn tone(n: u64) -> f32 {
    (n as f32 * std::f32::consts::TAU * 300. / 48_000.).sin() * 0.3
}
impl Desk {
    fn say(&self, voice: u8) {
        self.voice.store(voice, Ordering::Release);
    }
    fn on_air(&self) -> Option<Actor> {
        self.board().mic.map(|m| m.who)
    }
}

fn demos(root: &std::path::Path) -> Result<Vec<Entry>> {
    selecta_engine::demo::generate(&root.join("Crate"))?;
    let library = Library::default();
    let ids = library.demos(&root.join("Crate"))?;
    ids.iter().take(2).map(|id| library.lookup(*id)).collect()
}

fn far(ms: u64) -> Faults {
    Faults {
        delay: Duration::from_millis(ms),
        ..Faults::default()
    }
}

pub(super) fn run(root: &std::path::Path) -> Result<()> {
    let hosted = std::env::var_os("SELECTA_ROOMS_LOCAL").is_some();
    let songs = demos(root)?;
    let relay = open_relay(hosted)?;
    let (home, invite) = (relay.bootstrap(), relay.invite());
    let clock = thread::spawn(move || relay.run(Duration::from_secs(2)));
    let epoch = Instant::now();
    // The leader, a speaker, a DJ 40 ms away and one next door.
    let leader = Desk::with_network(&home, 0, Some(&songs[0]), epoch, far(0))?;
    let speaker = Desk::with_network(&invite, 1, Some(&songs[1]), epoch, far(20))?;
    let distant = Desk::with_network(&invite, 2, None, epoch, far(40))?;
    let near = Desk::with_network(&invite, 3, None, epoch, far(0))?;
    let all = [&leader, &speaker, &distant, &near];
    pause(1500);
    check_voice(all, epoch)?;
    let takes = record_talkover(root, all, &songs[0])?;
    let late = late_join(&invite, epoch, &speaker)?;
    check_disconnects(&leader, &speaker)?;
    let result = compare(&leader, &[&speaker, &distant, &near, &late])?;
    println!("{}", serde_json::to_string_pretty(&result)?);
    compare_recordings(&leader, &distant, &takes, &songs[0])?;
    drop((leader, speaker, distant, near, late));
    let _ = clock.join();
    Ok(())
}

fn open_relay(hosted: bool) -> Result<Relay> {
    let relay = if hosted {
        Relay::coded()?
    } else {
        Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?
    };
    Ok(relay.with_playout(playout()))
}

fn check_voice(all: [&Desk; 4], epoch: Instant) -> Result<()> {
    let [leader, speaker, _, near] = all;
    // Alone, so that the first sound anybody hears is the voice.
    speaker.say(1);
    speaker.act(0, Op::Mic, 1.)?;
    for d in all {
        d.wait("on air", |d| d.on_air() == Some(speaker.who()))?;
    }
    pause(300);
    let spoke = epoch.elapsed().as_micros();
    speaker.say(2);
    let mut delays = vec![];
    for d in all {
        d.wait("a voice", |d| d.audio.lock().first.is_some())?;
        delays.push((d.audio.lock().first.unwrap().1 - spoke) as f64 / 1000.);
    }
    println!("heard after, ms: leader, speaker, distant, near {delays:?}");
    let onset = leader.audio.lock().first.unwrap().0;
    for d in all {
        ensure!(d.audio.lock().first.unwrap().0 == onset, "Another frame");
    }
    ensure!(delays.iter().all(|ms| *ms < 400.), "Too late");

    // One mic for the room. Another DJ may turn it off, not take it over.
    let refused = near.room.status.lock().blocked;
    near.act(0, Op::Mic, 1.)?;
    near.wait("refused", |d| d.room.status.lock().blocked > refused)?;
    near.act(0, Op::Mic, 0.)?;
    leader.wait("turned off", |d| d.on_air().is_none())?;
    Ok(())
}

fn record_talkover(root: &std::path::Path, all: [&Desk; 4], song: &Entry) -> Result<[PathBuf; 2]> {
    let [leader, speaker, distant, _] = all;
    // Talkover on the music, recorded here and there, once that voice is gone.
    pause(500);
    let takes = [root.join("leader"), root.join("distant")];
    for (d, path) in [leader, distant].into_iter().zip(&takes) {
        let mut live = d.room.live.lock();
        let rec = Recorder::start(path.clone(), true, true, d.who(), &live.mix)?;
        live.recorder = Some(rec);
    }
    leader.load(0, song)?;
    leader.ready(0)?;
    // How often the sound waits for the room, with the music alone and with a
    // voice on top. A busy computer or relay has both.
    let holds = || all.map(|d| d.metrics().gaps);
    leader.act(0, Op::Play, 0.)?;
    pause(1000);
    let start = holds();
    pause(6000);
    let music = holds();
    speaker.act(0, Op::Mic, 2.)?;
    pause(6000);
    let voice = holds();
    let rise = |a: [u64; 4], b: [u64; 4]| std::array::from_fn::<_, 4, _>(|i| b[i] - a[i]);
    println!(
        "waits in 6 s: music {:?}, with a voice {:?}",
        rise(start, music),
        rise(music, voice)
    );
    Ok(takes)
}

fn late_join(invite: &str, epoch: Instant, speaker: &Desk) -> Result<Desk> {
    // The path stands still for a while, and the clock drops what comes late.
    speaker.room.delay_receiver(Duration::from_millis(250))?;
    pause(2000);
    let late = Desk::with_network(invite, 4, None, epoch, far(0))?;
    late.wait("exact mix", |s| s.room.live.lock().exact.is_some())?;
    pause(1500);
    Ok(late)
}

fn check_disconnects(leader: &Desk, speaker: &Desk) -> Result<()> {
    // The device goes away. Nobody has to turn anything off.
    speaker.say(0);
    let gone = Instant::now();
    leader.wait("closed by itself", |d| d.on_air().is_none())?;
    println!(
        "closed {} ms after the last sound",
        gone.elapsed().as_millis()
    );
    ensure!(gone.elapsed() < Duration::from_secs(4), "Left open");
    ensure!(
        leader.room.status.lock().message.contains("No sound from"),
        "Nobody was told"
    );
    speaker.say(2);
    speaker.act(0, Op::Mic, 2.)?;
    leader.wait("on air again", |d| d.on_air().is_some())?;
    pause(1000);
    speaker.room.interrupt();
    let gone = Instant::now();
    leader.wait("closed on a lost link", |d| d.on_air().is_none())?;
    println!("closed {} ms after the link", gone.elapsed().as_millis());
    speaker.wait("back", |d| {
        let s = d.room.status.lock();
        s.reconnects > 0 && s.online
    })?;
    pause(1500);
    ensure!(speaker.on_air().is_none(), "The mic came back by itself");
    Ok(())
}

fn compare_recordings(
    leader: &Desk,
    distant: &Desk,
    takes: &[PathBuf; 2],
    song: &Entry,
) -> Result<()> {
    let mut wavs = vec![];
    for (d, path) in [leader, distant].into_iter().zip(takes) {
        let rec = d.room.live.lock().recorder.take();
        rec.context("No recording")?.close()?;
        let samples: Vec<f32> = hound::WavReader::open(path.join("master.wav"))?
            .samples()
            .collect::<Result<_, _>>()?;
        let history = History::open(path)?;
        let from = history.info.room_frame.context("No room frame")?;
        wavs.push((from, samples, history));
    }
    let at = wavs[0].0.max(wavs[1].0);
    let [a, b] = [0, 1].map(|i| &wavs[i].1[(at - wavs[i].0) as usize * 2..]);
    let n = a.len().min(b.len());
    // A lost connection leaves silence in the one recording.
    let (alike, dropped) = (a[..n] == b[..n], distant.room.status.lock().reconnects);
    ensure!(alike || dropped > 0, "The recordings differ");
    println!(
        "{:.1} s of two recordings, the same: {alike}. The distant DJ reconnected {dropped} times",
        n as f64 / 2. / HZ
    );
    let (_, wav, history) = wavs.swap_remove(0);
    let clip = decode(song)?;
    let clips = [(song.id, clip)].into_iter().collect();
    let mut player = Player::new(Arc::new(history), clips);
    player.playing = true;
    let mut out = vec![Output::default(); wav.len() / 2];
    player.render(&mut out);
    let far = out
        .iter()
        .flat_map(|o| o.master)
        .zip(&wav)
        .map(|(x, y)| (x - y).abs())
        .fold(0f32, f32::max);
    println!("the replay differs from its WAV by {far} at most");
    ensure!(far < 1e-6, "The replay is another mix");
    Ok(())
}
