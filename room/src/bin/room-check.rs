//! Timed independent desks with disjoint collections. Uses no sound device.
#[path = "room-check/handoff.rs"]
mod handoff;
#[path = "room-check/hosted.rs"]
mod hosted;
#[path = "room-check/jumps.rs"]
mod jumps;
#[path = "room-check/mic.rs"]
mod mic;
#[path = "room-check/press.rs"]
mod press;
#[path = "room-check/public.rs"]
mod public;
use anyhow::{Context, Result, bail, ensure};
use parking_lot::Mutex;
use selecta_engine::*;
use selecta_room::{
    Faults, Library, Session,
    stage::{Playout, Reason, Relay},
};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU8, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

fn playout() -> Playout {
    if matches!(
        std::env::args().nth(2).as_deref(),
        Some("hosted" | "public" | "listen-public" | "mic")
    ) && !std::env::args().any(|s| s == "--extra-buffer")
    {
        Playout::Internet
    } else if std::env::args().any(|s| s == "--short-buffer") {
        Playout::Short
    } else if std::env::args().any(|s| s == "--extra-buffer") {
        Playout::Extra
    } else {
        Playout::Standard
    }
}

#[derive(Default, Clone)]
struct Capture {
    // Freeze a comparison in constant time per chunk. A long cross-check
    // cannot hold up a client's next audio callback while it hashes the mix.
    portions: Vec<(u64, Arc<Vec<Stereo>>)>,
    /// Frames the device rightly hears otherwise: `FADE` after a silence or
    /// a change of mix, and a late join's settled mix until its exact one.
    apart: Vec<(u64, u64)>,
    exact: Option<u64>,
    first: Option<(u64, u128)>,
    first_cue: Option<(u64, u128)>,
    private: bool,
    attacks: Vec<(usize, u64, u128)>,
    late: u64,
}
impl Capture {
    fn samples(&mut self, at: u64, rendered: u128, block: &[Output]) {
        if self.first.is_none()
            && let Some(i) = block.iter().position(|s| s.master != [0.; 2])
        {
            self.first = Some((at + i as u64, rendered));
        }
        if self.first_cue.is_none()
            && let Some(i) = block.iter().position(|s| s.phones != [0.; 2])
        {
            self.first_cue = Some((at + i as u64, rendered));
        }
        let c = &mut self.portions;
        if !c.last().is_some_and(|(a, v)| {
            *a + v.len() as u64 == at
                && v.len() + block.len() <= v.capacity()
                && Arc::strong_count(v) == 1
        }) {
            c.push((at, Arc::new(Vec::with_capacity(HZ as usize))))
        }
        Arc::get_mut(&mut c.last_mut().unwrap().1)
            .unwrap()
            .extend(block.iter().map(|x| x.master));
    }
}

struct Desk {
    room: Session,
    stop: Arc<AtomicBool>,
    audio: Arc<Mutex<Capture>>,
    /// A microphone: 0 = none, 1 = silent, 2 = a tone.
    voice: Arc<AtomicU8>,
    thread: Option<thread::JoinHandle<()>>,
}
impl Drop for Desk {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(h) = self.thread.take() {
            let _ = h.join();
        }
    }
}
impl Desk {
    fn open(code: &str, id: usize, edit: Option<&Entry>, epoch: Instant) -> Result<Self> {
        let faults = Faults {
            delay: Duration::from_millis([1, 7, 13, 4, 2][id % 5]),
            slow: edit.filter(|_| id == 2).map(|e| e.id),
            ..Faults::default()
        };
        Self::with_network(code, id, edit, epoch, faults)
    }
    fn with_network(
        code: &str,
        id: usize,
        edit: Option<&Entry>,
        epoch: Instant,
        faults: Faults,
    ) -> Result<Self> {
        let lib = Library::default();
        if let Some(e) = edit {
            lib.entries.write().insert(e.id, e.clone());
        }
        let room = Session::room(lib, code, &format!("Player {id}"), faults)?;
        let stop = Arc::new(AtomicBool::new(false));
        let sync = stop.clone();
        let audio = Arc::new(Mutex::new(Capture::default()));
        let out = audio.clone();
        let voice = Arc::new(AtomicU8::new(0));
        let mic = voice.clone();
        let l = room.live.clone();
        let size = [192, 240, 96, 128, 320][id % 5];
        let t = thread::spawn(move || {
            selecta_room::scheduler::playback();
            let mut block = vec![Output::default(); size];
            let mut frames = vec![ExternalFrame::default(); size];
            let mut spoken = 0;
            let start = Instant::now();
            let mut count = 0;
            let mut starts = [0; selecta_engine::DECKS];
            // Where the last block with sound ended, unless a silence followed.
            let mut heard = None;
            while !sync.load(Ordering::Acquire) {
                let say = mic.load(Ordering::Acquire);
                for frame in &mut frames {
                    frame.mic = [if say == 2 { mic::tone(spoken) } else { 0. }; 2];
                    spoken += 1;
                }
                let mut live = l.lock();
                let at = live.mix.frame;
                let d = live.mix.board.decks;
                live.render_local(
                    &mut block,
                    LineFeed {
                        frames: &frames,
                        mic: say > 0,
                        controls: LocalControls {
                            mic: 1,
                            mic_level: 1.,
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                );
                let rendered = epoch.elapsed().as_micros();
                let board = live.mix.board;
                let end = live.mix.frame;
                let late = live.mix.late;
                let exact = live.exact;
                drop(live);
                if end == at {
                    heard = None;
                }
                if end > at {
                    let mut result = out.lock();
                    result.late = late;
                    if heard != Some(at) || result.exact != exact {
                        result.apart.push((at, at + FADE));
                    }
                    heard = Some(end);
                    result.exact = exact;
                    if exact.is_none() {
                        match result.apart.last_mut() {
                            Some((_, to)) if *to >= at => *to = end.max(*to),
                            _ => result.apart.push((at, end)),
                        }
                    }
                    result.samples(at, rendered, &block);
                    if board.decks[1].playing
                        && d[1].playing
                        && d[1].fader == 0.
                        && board.decks[1].fader == 0.
                        && block.iter().any(|s| s.phones[0].abs() > 0.001)
                    {
                        assert!(block.iter().all(|s| s.b == [0.; 2]));
                        result.private = true;
                    }
                    for (i, s) in starts.iter_mut().enumerate() {
                        if *s != board.decks[i].starts {
                            if board.decks[i].starts > *s {
                                result.attacks.push((i, at, epoch.elapsed().as_micros()));
                            }
                            *s = board.decks[i].starts;
                        }
                    }
                }
                count += size;
                thread::sleep(
                    Duration::from_secs_f64(count as f64 / HZ).saturating_sub(start.elapsed()),
                )
            }
        });
        let d = Self {
            room,
            stop,
            audio,
            voice,
            thread: Some(t),
        };
        d.wait("join", |x| x.room.status.lock().online)?;
        let frames = playout().frames();
        ensure!(
            {
                let measured = d.room.live.lock().clock.as_ref().unwrap().target;
                (frames - playout().transit(80)..=frames).contains(&measured)
            },
            "Wrong room playout buffer"
        );
        ensure!(
            d.room.status.lock().lead_ms == frames as f64 / 48.,
            "Wrong lead shown in room"
        );
        Ok(d)
    }
    fn metrics(&self) -> selecta_room::stage::View {
        let mut view = self.room.status.lock().group.clone().unwrap();
        let live = self.room.live.lock();
        let clock = live.clock.as_ref().unwrap();
        view.gaps = clock.gaps;
        view.held = clock.held;
        view.during_play = clock.during_play;
        view.waits = clock.waits.into_iter().filter(|w| w.frames != 0).collect();
        view
    }
    fn who(&self) -> Actor {
        self.room.status.lock().role
    }
    fn board(&self) -> Board {
        self.room.live.lock().mix.board
    }
    fn wait(&self, name: &str, ready: impl Fn(&Self) -> bool) -> Result<()> {
        let t = Instant::now();
        while !ready(self) {
            if t.elapsed() > Duration::from_secs(15) {
                let m = self.room.status.lock().clone();
                let frame = self.room.live.lock().mix.frame;
                // A View includes every downloaded sample. Keep a timeout
                // readable even after a long set with several remote decks.
                let state = m
                    .group
                    .as_ref()
                    .map(|group| (&group.phase, group.people.len(), group.received, group.gaps));
                bail!(
                    "Timed out at {name} on {:?}. {} (phase, people, bytes, gaps) {:?}. frame {} (position, revision, length, offer, pass) {:?}",
                    m.role,
                    m.message,
                    state,
                    frame,
                    self.room
                        .planned()
                        .decks
                        .map(|d| (d.pos, d.rev, d.length, d.offered, d.pass_id))
                )
            }
            pause(5)
        }
        Ok(())
    }
    fn load(&self, i: usize, e: &Entry) -> Result<()> {
        self.room.request(Change::select(i, e.id, e.marks, 0))?;
        self.wait("selection", |s| s.board().decks[i].id == e.id)?;
        Ok(())
    }
    fn act(&self, i: usize, op: Op, x: f64) -> Result<()> {
        self.room.request(self.room.change(i, op, x))
    }
    fn ready(&self, i: usize) -> Result<()> {
        self.wait("buffer", |s| {
            let d = s.board().decks[i];
            d.ready()
                && s.room.status.lock().group.as_ref().unwrap().decks[i]
                    .as_ref()
                    .is_some_and(|x| !x.waiting)
        })
    }
}
const LONG_SET_MS: u64 = 25_000;
fn pause(n: u64) {
    thread::sleep(Duration::from_millis(n))
}
/// The device fades in over 5 ms, after the recorder (`Ramp`).
const FADE: u64 = 240;
struct Same {
    frames: u64,
    audible: u64,
    digest: String,
}
/// Every frame both devices played must match bit for bit.
fn same(a: &Capture, r: &Capture) -> Result<Same> {
    let mut frames = 0;
    let mut audible = 0;
    let mut digest = Sha256::new();
    let apart = |c: &Capture, n: u64| {
        let i = c.apart.partition_point(|(from, _)| *from <= n);
        // A fade can begin inside the one before.
        c.apart[i.saturating_sub(2)..i]
            .iter()
            .any(|(_, to)| n < *to)
    };
    for (start, data) in &a.portions {
        for (t, voice) in &r.portions {
            let lo = (*start).max(*t);
            let hi = (start + data.len() as u64).min(t + voice.len() as u64);
            for n in lo..hi {
                if apart(a, n) || apart(r, n) {
                    continue;
                }
                let x = data[(n - start) as usize];
                let y = voice[(n - t) as usize];
                ensure!(
                    x.map(f32::to_bits) == y.map(f32::to_bits),
                    "MIX DIFFERENCE at frame {n}: {x:?} vs {y:?}"
                );
                frames += 1;
                if x != [0.; 2] {
                    audible += 1
                }
                digest.update(x[0].to_le_bytes());
                digest.update(x[1].to_le_bytes());
            }
        }
    }
    Ok(Same {
        frames,
        audible,
        digest: hex::encode(digest.finalize()),
    })
}
fn compare(reference: &Desk, others: &[&Desk]) -> Result<serde_json::Value> {
    let mut answer = Vec::new();
    let r = reference.audio.lock().clone();
    for o in others {
        let st = o.room.status.lock().clone();
        let a = o.audio.lock().clone();
        ensure!(
            a.exact.is_some() && r.exact.is_some(),
            "{:?} never had the room's exact mix",
            st.role
        );
        let same = same(&a, &r).with_context(|| format!("On {:?}", st.role))?;
        let v = o.metrics();
        ensure!(
            same.audible > 10000 && a.late == 0 && v.misses == 0,
            "No signal or missed event"
        );
        answer.push(json!({
            "who":st.role,"frames":same.frames,"audible_frames":same.audible,
            "sha256":same.digest,"apart":a.apart,"holds":v.gaps,"hold_frames":v.held,
            "waits":v.waits,"during_play":v.during_play,"late":a.late,"unprepared":v.misses,
            "chunks":a.portions.len(),"reconnects":st.reconnects,
            "received":v.received,"sent":v.sent,"attacks":a.attacks
        }));
    }
    Ok(json!(answer))
}
fn main() -> Result<()> {
    let root = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .context("Choose a generated demo crate")?,
    );
    match std::env::args().nth(2).as_deref() {
        Some("hosted") => return hosted::run(root),
        Some("jumps") => return jumps::run(root),
        Some("listen") => return public::local(),
        Some("mic") => return mic::run(&root),
        Some("public") => return public::host(),
        Some("listen-public") => {
            return public::guest(&std::env::args().nth(3).context("Name the room")?);
        }
        _ => {}
    }
    let library = Library::default();
    let ids = library.demos(&root)?;
    let mut songs = ids
        .iter()
        .map(|id| library.lookup(*id))
        .collect::<Result<Vec<_>>>()?;
    if std::env::args().nth(2).as_deref() == Some("presses") {
        return press::run(&songs[1]);
    }
    if std::env::args().nth(2).as_deref() == Some("handoff") {
        return handoff::run(&songs);
    }
    songs[0].title = "Same title".into();
    songs[1].title = "Same title".into();
    rehearse(&songs, &ids)
}

struct Desks {
    invite: String,
    epoch: Instant,
    a: Desk,
    b: Desk,
    c: Desk,
    d: Desk,
    e: Desk,
    observers: Vec<Desk>,
    extra_play_ms: u64,
}

fn open_desks(songs: &[Entry]) -> Result<Desks> {
    let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?.with_playout(playout());
    let invite = relay.invite();
    thread::spawn(move || {
        if let Err(e) = relay.run(Duration::from_secs(1)) {
            eprintln!("relay: {e:#}")
        }
    });
    let epoch = Instant::now();
    let a = Desk::open(&invite, 0, Some(&songs[0]), epoch)?;
    let b = Desk::open(&invite, 1, Some(&songs[1]), epoch)?;
    let c = Desk::open(&invite, 2, Some(&songs[2]), epoch)?;
    let d = Desk::open(&invite, 3, None, epoch)?;
    let e = Desk::open(&invite, 4, Some(&songs[3]), epoch)?;
    let extra = std::env::args()
        .nth(2)
        .and_then(|x| x.parse::<usize>().ok())
        .unwrap_or(0);
    let extra_play_ms = std::env::args()
        .nth(3)
        .map(|s| s.parse::<u64>())
        .transpose()?
        .unwrap_or(0);
    ensure!(
        extra_play_ms <= 36000,
        "The demo edit ends after the stress window"
    );
    let mut observers = Vec::new();
    for i in 0..extra {
        observers.push(Desk::open(&invite, i + 6, None, epoch)?)
    }
    Ok(Desks {
        invite,
        epoch,
        a,
        b,
        c,
        d,
        e,
        observers,
        extra_play_ms,
    })
}

struct Start {
    press: u128,
    started: Instant,
    middle: f64,
    progress: selecta_room::stage::Loading,
}

impl Desks {
    fn start(&self, songs: &[Entry], ids: &[Id]) -> Result<Start> {
        let (press, started) = self.start_pair(songs, ids)?;
        let (middle, progress) = play_middle(&self.c, &self.d, &songs[2])?;
        mix_four(&self.a, &self.b, &self.e, &songs[3])?;
        Ok(Start {
            press,
            started,
            middle,
            progress,
        })
    }

    fn start_pair(&self, songs: &[Entry], ids: &[Id]) -> Result<(u128, Instant)> {
        let Self {
            a,
            b,
            d,
            e,
            epoch,
            observers,
            ..
        } = self;
        let extra = observers.len();
        a.wait("roster", |s| {
            s.room.status.lock().group.as_ref().unwrap().people.len() == 5 + extra
        })?;
        e.room.prefetch(Some(ids[3]), Reason::Hover)?;
        b.room.prefetch(Some(ids[1]), Reason::Next)?;
        d.wait("preload", |s| {
            s.room.status.lock().group.as_ref().unwrap().received > 0
        })?;
        ensure!(d.board().decks.iter().all(|d| !d.ready()), "Auto-load");
        a.load(0, &songs[0])?;
        a.ready(0)?;
        let press = epoch.elapsed().as_micros();
        let started = Instant::now();
        a.room.submit(a.room.change(0, Op::Play, 0.), None, true)?;
        b.wait("play", |s| s.board().decks[0].playing)?;
        b.load(1, &songs[1])?;
        b.ready(1)?;
        b.room.live.lock().mix.phones.cue[1] = true;
        b.act(1, Op::Play, 0.)?;
        pause(300);
        ensure!(b.audio.lock().private, "Missing first cue");
        b.act(1, Op::Fader, 0.8)?;
        Ok((press, started))
    }
}

fn play_middle(c: &Desk, d: &Desk, song: &Entry) -> Result<(f64, selecta_room::stage::Loading)> {
    c.load(2, song)?;
    let middle = 3_000_000.;
    c.act(2, Op::Seek, middle)?;
    c.ready(2)?;
    ensure!(
        c.board().decks[2].pos == middle && !c.board().decks[2].playing,
        "premature start or lost seek"
    );
    d.wait("remote middle", |s| s.board().decks[2].pos == middle)?;
    let progress = d.room.status.lock().group.as_ref().unwrap().decks[2]
        .as_ref()
        .unwrap()
        .clone();
    ensure!(
        progress.available[0] > 0
            && progress.available[0] < (middle as usize)
            && progress.available[1] > middle as usize,
        "Prepared wrong region: {progress:?}"
    );
    c.act(2, Op::Fader, 0.4)?;
    c.act(2, Op::Play, 0.)?;
    Ok((middle, progress))
}

fn mix_four(a: &Desk, b: &Desk, e: &Desk, song: &Entry) -> Result<()> {
    e.load(3, song)?;
    e.ready(3)?;
    e.act(3, Op::Fader, 0.4)?;
    e.act(3, Op::Play, 0.)?;
    a.wait("four playing", |s| {
        s.board().decks[..4].iter().all(|d| d.playing)
    })?;
    b.act(1, Op::Low, 0.)?;
    a.act(0, Op::Pitch, 2.)?;
    a.act(0, Op::Lock, 1.)?;
    a.act(0, Op::Loop, 1.)?;
    Ok(())
}

fn offer_twice(a: &Desk, d: &Desk, newcomer: &Desk, id: Id) -> Result<()> {
    let refused = d.room.status.lock().blocked;
    a.room.offer_to(0, id, 1, Some(newcomer.who()))?;
    d.wait("offered", |s| s.board().decks[0].offered)?;
    d.act(0, Op::Claim, 0.)?;
    d.wait("not offered to you", |s| {
        s.room.status.lock().blocked > refused
    })?;
    newcomer.wait("targeted handoff", |s| {
        s.board().decks[0].recipient == Some(newcomer.who())
    })?;
    let stale = newcomer.room.change(0, Op::Claim, 0.);
    newcomer.act(0, Op::Decline, 0.)?;
    // The owner's callback may still show the state before the first
    // offer. Wait for the decline itself before making the second one.
    a.wait("declined", |s| {
        let deck = s.board().decks[0];
        !deck.offered && deck.pass_id == stale.pass_id.wrapping_add(1)
    })?;
    ensure!(
        a.board().decks[0].owner == Some(a.who()) && a.board().decks[0].playing,
        "Decline disturbed playback"
    );
    a.room.offer_to(0, id, 1, Some(newcomer.who()))?;
    newcomer.wait("second offer", |s| {
        s.board().decks[0].offered && s.board().decks[0].pass_id != stale.pass_id
    })?;
    let count = newcomer.room.status.lock().blocked;
    newcomer.room.request(stale)?;
    newcomer.wait("old accept rejected", |s| {
        s.room.status.lock().blocked > count
    })?;
    ensure!(
        newcomer.board().decks[0].owner == Some(a.who()),
        "Old press accepted a new handoff"
    );
    Ok(())
}

fn change_hands(
    invite: &str,
    epoch: Instant,
    a: &Desk,
    b: &Desk,
    d: &Desk,
    id: Id,
) -> Result<Desk> {
    let newcomer = Desk::open(invite, 5, None, epoch)?;
    newcomer.wait("late mix", |s| {
        s.board().decks[..4].iter().all(|d| d.playing)
    })?;
    offer_twice(a, d, &newcomer, id)?;
    newcomer.act(0, Op::Claim, 0.)?;
    b.wait("handoff", |s| {
        s.board().decks[0].owner == Some(newcomer.who())
    })?;
    Ok(newcomer)
}

fn reconnect(b: &Desk, d: &Desk, started: Instant, extra_play_ms: u64) -> Result<()> {
    // Past `rejoin::SETTLE`, with key lock at another tempo and Auto gain on:
    // a mix that starts again from a board no longer matches.
    ensure!(b.board().output.rider, "Auto gain is off");
    pause((LONG_SET_MS + 200).saturating_sub(started.elapsed().as_millis() as u64));
    d.room.interrupt();
    b.act(1, Op::BeatJump, 1.)?;
    d.wait("restored", |s| {
        let m = s.room.status.lock();
        m.reconnects > 0 && m.online
    })?;
    pause(900 + extra_play_ms);
    ensure!(
        b.board().decks[..4]
            .iter()
            .all(|d| d.starts == 1 && d.playing),
        "Duplicate play or unexpected stop"
    );
    Ok(())
}

fn first_beat(
    players: [&Desk; 5],
    observers: &[Desk],
    press: u128,
) -> Result<(u64, u128, Vec<u128>)> {
    let first = |s: &Desk| s.audio.lock().first.expect("No audible first attack");
    let onset = first(players[1]).0;
    let mut timings = Vec::new();
    for p in players.into_iter().chain(observers) {
        let (n, t) = first(p);
        ensure!(n == onset, "First beat missing, expected {onset} got {n}");
        timings.push(t - press);
    }
    let skew = timings.iter().max().unwrap() - timings.iter().min().unwrap();
    ensure!(
        timings.iter().all(|&t| t < 100_000),
        "Play was too slow: {timings:?}"
    );
    Ok((onset, skew, timings))
}

fn founder_left(b: &Desk, newcomer: &Desk, extra: usize) -> Result<()> {
    newcomer.wait("founder left", |s| {
        s.room.status.lock().group.as_ref().unwrap().people.len() == 5 + extra
    })?;
    let pos = b.board().decks[1].pos;
    newcomer.act(0, Op::Low, 0.)?;
    b.wait("new owner move", |s| s.board().decks[0].low == 0.)?;
    pause(500);
    ensure!(
        b.board().decks[1].pos > pos && b.board().decks[0].playing,
        "Stopped on founder departure"
    );
    Ok(())
}

fn rehearse(songs: &[Entry], ids: &[Id]) -> Result<()> {
    let desks = open_desks(songs)?;
    let Start {
        press,
        started,
        middle,
        progress,
    } = desks.start(songs, ids)?;
    let Desks {
        invite,
        epoch,
        a,
        b,
        c,
        d,
        e,
        observers,
        extra_play_ms,
    } = desks;
    let extra = observers.len();
    let newcomer = change_hands(&invite, epoch, &a, &b, &d, ids[0])?;
    reconnect(&b, &d, started, extra_play_ms)?;
    let mut peers = vec![&a, &c, &d, &e, &newcomer];
    peers.extend(observers.iter());
    let early = compare(&b, &peers)?;
    let (onset, skew, timings) = first_beat([&a, &b, &c, &d, &e], &observers, press)?;
    drop(peers);
    drop(a);
    founder_left(&b, &newcomer, extra)?;
    // This one replays the whole set behind its settled mix.
    let late = Desk::open(&invite, 100, None, epoch)?;
    late.wait("exact mix", |s| s.room.live.lock().exact.is_some())?;
    pause(900);
    let mut remaining = vec![&c, &d, &e, &newcomer, &late];
    remaining.extend(observers.iter());
    let after = compare(&b, &remaining)?;
    let comparison = b.metrics();
    let checked = early
        .as_array()
        .unwrap()
        .iter()
        .chain(after.as_array().unwrap())
        .all(|p| p["during_play"] == 0);
    let valid = checked
        && comparison.during_play == 0
        && comparison.misses == 0
        && b.audio.lock().late == 0;
    println!(
        "{}",
        serde_json::to_string_pretty(
            &json!({"buffer_frames":playout().frames(),"participants":7+extra,"extra_play_ms":extra_play_ms,"source_files_per_dj":[1,1,1,0,1,0],
                "first_audible_frame":onset,"callback_spread_us":skew,"press_us":timings,
                "private_cue":true,"seek":middle,"first_ready":progress,
                "before_departure":early,"after_departure":after,"ok":valid,
                "comparison":{"who":b.who(),"holds":comparison.gaps,"waits":comparison.waits,
                    "during_play":comparison.during_play,"unprepared":comparison.misses,"late":b.audio.lock().late}})
        )?
    );
    ensure!(
        valid,
        "A client stalled during playback. Check the clock waits in the report"
    );
    Ok(())
}

#[cfg(test)]
#[path = "room-check/studio.rs"]
mod studio;

// What the comparison skips must not hide a real difference.
#[cfg(test)]
#[test]
fn the_comparison_catches_a_shifted_sample_and_a_tenth_of_a_decibel() {
    let sound = |n: u64| [(n as f32 * 0.05).sin() * 0.5; 2];
    let capture = |f: &dyn Fn(u64) -> Stereo| Capture {
        portions: vec![(1000, Arc::new((1000..49_000).map(f).collect()))],
        apart: vec![(1000, 1000 + FADE), (20_000, 20_000 + FADE)],
        exact: Some(1000),
        ..Default::default()
    };
    let room = capture(&sound);
    // The fades alone pass, and nothing else is skipped.
    let faded = |n: u64| match n {
        1000..1240 | 20_000..20_240 => [0.; 2],
        _ => sound(n),
    };
    assert_eq!(same(&capture(&faded), &room).unwrap().frames, 48_000 - 480);
    let quieter = 10f32.powf(-0.1 / 20.);
    let from = |start: u64, change: &dyn Fn(u64) -> Stereo| {
        same(
            &capture(&|n| if n < start { sound(n) } else { change(n) }),
            &room,
        )
    };
    for start in [1000, 1240, 48_990] {
        assert!(from(start, &|n| sound(n + 1)).is_err(), "shift at {start}");
        assert!(from(start, &|n| sound(n).map(|x| x * quieter)).is_err());
    }
    // One sample, one bit.
    let bit = |n| sound(n).map(|x| f32::from_bits(x.to_bits() ^ u32::from(n == 1240)));
    assert!(same(&capture(&bit), &room).is_err());
}
