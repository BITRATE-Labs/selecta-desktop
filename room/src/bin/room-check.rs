//! Timed independent desks with disjoint collections. Uses no sound device.
#[path = "room-check/handoff.rs"]
mod handoff;
#[path = "room-check/hosted.rs"]
mod hosted;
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
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

fn playout() -> Playout {
    if matches!(
        std::env::args().nth(2).as_deref(),
        Some("hosted" | "public" | "listen-public")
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
    first: Option<(u64, u128)>,
    first_cue: Option<(u64, u128)>,
    private: bool,
    attacks: Vec<(usize, u64, u128)>,
    late: u64,
}
struct Desk {
    room: Session,
    stop: Arc<AtomicBool>,
    audio: Arc<Mutex<Capture>>,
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
        let l = room.live.clone();
        let size = [192, 240, 96, 128, 320][id % 5];
        let t = thread::spawn(move || {
            selecta_room::scheduler::playback();
            let mut block = vec![Output::default(); size];
            let start = Instant::now();
            let mut count = 0;
            let mut starts = [0; selecta_engine::DECKS];
            while !sync.load(Ordering::Acquire) {
                let mut live = l.lock();
                let at = live.mix.frame;
                let d = live.mix.board.decks;
                live.render(&mut block);
                let rendered = epoch.elapsed().as_micros();
                let board = live.mix.board;
                let end = live.mix.frame;
                let late = live.mix.late;
                drop(live);
                if end > at {
                    let mut result = out.lock();
                    result.late = late;
                    if result.first.is_none()
                        && let Some(i) = block.iter().position(|s| s.master != [0.; 2])
                    {
                        result.first = Some((at + i as u64, rendered));
                    }
                    if result.first_cue.is_none()
                        && let Some(i) = block.iter().position(|s| s.phones != [0.; 2])
                    {
                        result.first_cue = Some((at + i as u64, rendered));
                    }
                    let c = &mut result.portions;
                    if !c.last().is_some_and(|(a, v)| {
                        *a + v.len() as u64 == at
                            && v.len() + size <= v.capacity()
                            && Arc::strong_count(v) == 1
                    }) {
                        c.push((at, Arc::new(Vec::with_capacity(HZ as usize))))
                    }
                    Arc::get_mut(&mut c.last_mut().unwrap().1)
                        .unwrap()
                        .extend(block.iter().map(|x| x.master));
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
                bail!(
                    "Timed out at {name} on {:?}. {} {:?}. frame {} positions {:?}",
                    m.role,
                    m.message,
                    m.group,
                    frame,
                    self.room.planned().decks.map(|d| (d.pos, d.rev, d.length))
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
fn pause(n: u64) {
    thread::sleep(Duration::from_millis(n))
}
fn compare(reference: &Desk, others: &[&Desk]) -> Result<serde_json::Value> {
    let mut answer = Vec::new();
    let r = reference.audio.lock().clone();
    for o in others {
        let st = o.room.status.lock().clone();
        let a = o.audio.lock().clone();
        let mut common = 0;
        let mut active = 0;
        let mut digest = Sha256::new();
        for (start, data) in &a.portions {
            for (t, voice) in &r.portions {
                let lo = (*start).max(*t);
                let hi = (start + data.len() as u64).min(t + voice.len() as u64);
                for n in lo..hi {
                    let x = data[(n - start) as usize];
                    let y = voice[(n - t) as usize];
                    ensure!(
                        x.map(f32::to_bits) == y.map(f32::to_bits),
                        "MIX DIFFERENCE at frame {n} on {:?} {x:?} vs {y:?}",
                        st.role
                    );
                    common += 1;
                    if x != [0.; 2] {
                        active += 1
                    }
                    digest.update(x[0].to_le_bytes());
                    digest.update(x[1].to_le_bytes());
                }
            }
        }
        let v = o.metrics();
        ensure!(
            active > 10000 && a.late == 0 && v.misses == 0,
            "No signal or missed event"
        );
        answer.push(json!({
            "who":st.role,"frames":common,"audible_frames":active,
            "sha256":hex::encode(digest.finalize()),"holds":v.gaps,"hold_frames":v.held,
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
        Some("listen") => return public::local(),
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
        extra_play_ms <= 48000,
        "The demo edit ends after the stress window"
    );
    let mut observers = Vec::new();
    for i in 0..extra {
        observers.push(Desk::open(&invite, i + 6, None, epoch)?)
    }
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
    a.room.submit(a.room.change(0, Op::Play, 0.), None, true)?;
    b.wait("play", |s| s.board().decks[0].playing)?;
    b.load(1, &songs[1])?;
    b.ready(1)?;
    b.room.live.lock().mix.phones.cue[1] = true;
    b.act(1, Op::Play, 0.)?;
    pause(300);
    ensure!(b.audio.lock().private, "Missing first cue");
    b.act(1, Op::Fader, 0.8)?;
    c.load(2, &songs[2])?;
    let middle = 3_000_000.;
    c.act(2, Op::Seek, middle)?;
    let blocked = c.act(2, Op::Play, 0.).is_err();
    ensure!(blocked, "Play accepted before audio was ready");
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
    e.load(3, &songs[3])?;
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
    let newcomer = Desk::open(&invite, 5, None, epoch)?;
    newcomer.wait("late mix", |s| {
        s.board().decks[..4].iter().all(|d| d.playing)
    })?;
    let refused = d.room.status.lock().blocked;
    a.room.offer_to(0, ids[0], 1, Some(newcomer.who()))?;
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
    a.wait("declined", |s| !s.board().decks[0].offered)?;
    ensure!(
        a.board().decks[0].owner == Some(a.who()) && a.board().decks[0].playing,
        "Decline disturbed playback"
    );
    a.room.offer_to(0, ids[0], 1, Some(newcomer.who()))?;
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
    newcomer.act(0, Op::Claim, 0.)?;
    b.wait("handoff", |s| {
        s.board().decks[0].owner == Some(newcomer.who())
    })?;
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
    let mut peers = vec![&a, &c, &d, &e, &newcomer];
    peers.extend(observers.iter());
    let early = compare(&b, &peers)?;
    let first = |s: &Desk| s.audio.lock().first.expect("No audible first attack");
    let onset = first(&b).0;
    let mut timings = Vec::new();
    for p in [&a, &b, &c, &d, &e].into_iter().chain(&observers) {
        let (n, t) = first(p);
        ensure!(n == onset, "First beat missing, expected {onset} got {n}");
        timings.push(t - press);
    }
    let skew = timings.iter().max().unwrap() - timings.iter().min().unwrap();
    ensure!(
        timings.iter().all(|&t| t < 100_000),
        "Play was too slow: {timings:?}"
    );
    drop(peers);
    drop(a);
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
    let mut remaining = vec![&c, &d, &e, &newcomer];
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
            &json!({"buffer_frames":playout().frames(),"participants":6+extra,"extra_play_ms":extra_play_ms,"source_files_per_dj":[1,1,1,0,1,0],
                "first_audible_frame":onset,"callback_spread_us":skew,"press_us":timings,
                "private_cue":true,"blocked_early":blocked,"seek":middle,"first_ready":progress,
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
