//! Two desks in a real private room. The second one is behind a link that
//! carries 2.7 MB/s each way and answers after 77 ms. Every kind of move is
//! pressed before its audio is there.
use super::*;
use selecta_room::stage::{DeckCues, Manage};
use std::{
    io::{Read, Write},
    net::{Shutdown, TcpListener, TcpStream},
    sync::mpsc,
};

const BYTES_PER_SECOND: f64 = 2_700_000.;
const ONE_WAY: Duration = Duration::from_micros(38_500);
const BPM: f64 = 174.;
const SECONDS: usize = 300;

/// A port that leads to `to` over the slow link.
fn slow(to: u16) -> Result<u16> {
    let door = TcpListener::bind("127.0.0.1:0")?;
    let port = door.local_addr()?.port();
    let free = [(); 2].map(|()| Arc::new(Mutex::new(Instant::now())));
    thread::spawn(move || {
        for near in door.incoming().flatten() {
            let Ok(far) = TcpStream::connect(("127.0.0.1", to)) else {
                return;
            };
            for ((from, into), free) in [(&near, &far), (&far, &near)].into_iter().zip(&free) {
                let (Ok(mut from), Ok(mut into)) = (from.try_clone(), into.try_clone()) else {
                    return;
                };
                let _ = into.set_nodelay(true);
                let free = free.clone();
                let (tx, rx) = mpsc::channel::<(Instant, Vec<u8>)>();
                thread::spawn(move || {
                    let mut buffer = vec![0; 8192];
                    while let Ok(n @ 1..) = from.read(&mut buffer) {
                        let mut free = free.lock();
                        *free = (*free).max(Instant::now())
                            + Duration::from_secs_f64(n as f64 / BYTES_PER_SECOND);
                        let _ = tx.send((*free + ONE_WAY, buffer[..n].to_vec()));
                    }
                });
                thread::spawn(move || {
                    for (due, bytes) in rx {
                        thread::sleep(due.saturating_duration_since(Instant::now()));
                        if into.write_all(&bytes).is_err() {
                            break;
                        }
                    }
                    let _ = into.shutdown(Shutdown::Both);
                });
            }
        }
    });
    Ok(port)
}

/// Five minutes at 44.1 kHz, so the room sends 32-bit pages.
fn track(root: &std::path::Path, n: usize) -> Result<Entry> {
    std::fs::create_dir_all(root)?;
    let path = root.join(format!("slow-link-{n}.wav"));
    let frames = SECONDS * 44_100;
    let mut wav = Vec::with_capacity(44 + frames * 4);
    wav.extend(b"RIFF");
    wav.extend((36 + frames as u32 * 4).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x02\0");
    wav.extend(44_100u32.to_le_bytes());
    wav.extend(176_400u32.to_le_bytes());
    wav.extend(b"\x04\0\x10\0data");
    wav.extend((frames as u32 * 4).to_le_bytes());
    for i in 0..frames {
        let t = i as f64 / 44_100.;
        let x = (t * (110. * (n + 1) as f64 + t)).sin() * 9000. * (1. - (t * BPM / 60.) % 1.);
        wav.extend((x as i16).to_le_bytes());
        wav.extend((x as i16 / 2).to_le_bytes());
    }
    std::fs::write(&path, wav)?;
    let mut song = scan(&path)?;
    song.marks = Marks {
        bpm: BPM,
        ..Marks::default()
    };
    song.has_grid = true;
    song.tagged = true;
    Ok(song)
}

/// Milliseconds until the move happened, or None if the room refused it.
fn press(desk: &Desk, m: Change) -> Result<Option<(u128, bool)>> {
    let status = || desk.room.status.lock().clone();
    let blocked = status().blocked;
    let before = desk.room.planned();
    let began = Instant::now();
    desk.room.request(m.on(&before.decks[m.side]))?;
    let mut waited = false;
    while began.elapsed() < Duration::from_secs(4) {
        let s = status();
        waited |= s.group.as_ref().unwrap().decks[m.side]
            .as_ref()
            .is_some_and(|d| d.pending_seek.is_some());
        // A second further or back than playing on would be.
        let gone = desk.room.planned().decks[m.side].pos - before.decks[m.side].pos;
        if (gone / HZ - began.elapsed().as_secs_f64()).abs() > 1. {
            return Ok(Some((began.elapsed().as_millis(), waited)));
        }
        if s.blocked > blocked {
            return Ok(None);
        }
        pause(1);
    }
    bail!("{:?} never happened", m.op)
}

fn fresh(desk: &Desk, side: usize, song: &Entry, cues: &[usize]) -> Result<()> {
    if desk.board().decks[side].id != Id::default() {
        if desk.board().decks[side].playing {
            desk.act(side, Op::Pause, 0.)?;
        }
        desk.act(side, Op::Unload, 0.)?;
        desk.wait("empty deck", |s| s.board().decks[side].id == Id::default())?;
    }
    desk.load(side, song)?;
    let d = desk.room.planned().decks[side];
    desk.room.manage(Manage::DeckCues {
        side,
        id: d.id,
        rev: d.rev,
        points: DeckCues {
            saved: (0..)
                .zip(cues)
                .map(|(n, &at)| (at, Some(n), None))
                .collect(),
            ..DeckCues::default()
        },
    })?;
    desk.ready(side)?;
    // The window sends the first eight positions it knows.
    let mut known = vec![0];
    known.extend(cues);
    known.truncate(8);
    desk.room.buffer_hints(side, d.id, d.rev, &known);
    desk.act(side, Op::Play, 0.)?;
    desk.wait("playing", |s| s.board().decks[side].playing)
}

fn stop_pair(desk: &Desk, other: &Desk) -> Result<()> {
    if desk.board().decks[0].playing {
        other.act(0, Op::Pause, 0.)?;
        other.act(0, Op::Unload, 0.)?;
        other.act(2, Op::Pause, 0.)?;
        desk.wait("stopped", |s| s.board().decks.iter().all(|d| !d.playing))?;
        desk.act(2, Op::Unload, 0.)?;
    }
    Ok(())
}

type HotCue = (u64, Option<(u128, bool)>);

fn hot_cues(desk: &Desk, song: &Entry) -> Result<Vec<HotCue>> {
    let frames = SECONDS * RATE as usize;
    // Eight hot cues over the whole track, pressed in a mixed order.
    let cues: Vec<_> = (0..8).map(|n| (n * 2 + 1) * frames / 16).collect();
    let mut hot = vec![];
    for (round, delay) in [0, 500, 1000, 2000, 3000, 4000].into_iter().enumerate() {
        fresh(desk, 0, song, &cues)?;
        pause(delay);
        for n in 0..4 {
            let at = cues[(n * 3 + round) % 8] as f64;
            let m = Change::new(0, Op::Seek, at);
            hot.push((delay, press(desk, m)?));
            pause(150);
        }
    }
    Ok(hot)
}

fn jumps(
    desk: &Desk,
    song: &Entry,
    other: &Desk,
    theirs: &Entry,
) -> Result<Vec<serde_json::Value>> {
    let mut moves = vec![];
    let mut try_move = |name: &str, m: Change| -> Result<()> {
        let result = press(desk, m)?;
        moves.push(json!({"move":name,"happened_after_ms":result.map(|r| r.0),"waited":result.is_some_and(|r| r.1)}));
        Ok(())
    };
    let far = (200. * RATE as f64 / beat(BPM)).floor();
    for (name, op, x) in [
        ("beat jump", Op::BeatJump, far.min(512.)),
        ("phrase jump", Op::Jump, 100.),
    ] {
        fresh(desk, 0, song, &[])?;
        try_move(name, Change::new(0, op, x))?;
    }
    fresh(desk, 0, song, &[])?;
    let mut saved = Change::new(0, Op::CueLoop, (far / 2.).floor() * beat(BPM));
    saved.loop_end = Some((saved.value + 4. * beat(BPM)) as u64);
    try_move("saved loop", saved)?;
    try_move(
        "beat jump out of the loop",
        Change::new(0, Op::BeatJump, 128.),
    )?;
    fresh(desk, 0, song, &[])?;
    fresh(other, 2, theirs, &[])?;
    let pair = Change::new(0, Op::BeatJump, 256.).paired(&desk.room.planned().decks[2]);
    try_move("linked beat jump", pair)?;
    Ok(moves)
}

pub(super) fn run(root: PathBuf) -> Result<()> {
    let songs = [track(&root, 0)?, track(&root, 1)?];
    let mut rows = vec![];
    let relay = Relay::bind(std::net::Ipv4Addr::LOCALHOST, 0)?.with_playout(playout());
    let code = relay.invite();
    thread::spawn(move || relay.run(Duration::from_secs(1)));
    let port = code.split([':', '/']).nth(2).context("No port")?;
    let far = code.replacen(port, &slow(port.parse()?)?.to_string(), 1);
    let epoch = Instant::now();
    let near = Desk::with_network(&code, 0, Some(&songs[0]), epoch, Faults::default())?;
    let slow = Desk::with_network(&far, 1, Some(&songs[1]), epoch, Faults::default())?;
    let desks = [(&near, &songs[0]), (&slow, &songs[1])];
    for (supplier, [(desk, song), (other, theirs)]) in [
        ("near", desks),
        ("behind the slow link", [desks[1], desks[0]]),
    ] {
        stop_pair(desk, other)?;
        let hot = hot_cues(desk, song)?;
        let moves = jumps(desk, song, other, theirs)?;
        pause(1500);
        let [a, b] =
            [&near, &slow].map(|d| d.board().decks.map(|d| (d.rev, d.playing, d.loop_out)));
        ensure!(a == b, "Different decks");
        rows.push(json!({
            "supplier":supplier,
            "hot_cues":hot.iter().map(|(t, r)| json!([t, r.map(|r| r.0), r.map(|r| r.1)])).collect::<Vec<_>>(),
            "hot_cues_that_waited":hot.iter().filter(|(_, r)| r.is_none_or(|r| r.1)).count(),
            "hot_cues_pressed":hot.len(),
            "moves":moves,
            "comparison":compare(&near, &[&slow])?[0]["audible_frames"],
        }));
    }
    println!("{}", serde_json::to_string_pretty(&rows)?);
    Ok(())
}
