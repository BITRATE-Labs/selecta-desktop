//! Paced, sample-addressed automation. The clock and witness replace the audio device only.
use anyhow::{Context, Result, bail, ensure};
use selecta_engine::{
    take::{History, Recorder, Screen},
    *,
};
use selecta_room::*;
use std::{
    env,
    fs::{self, File},
    io::{BufWriter, Write},
    net::Ipv4Addr,
    path::{Path, PathBuf},
    process::Command,
    sync::Arc,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

fn wait(label: &str, timeout: f64, mut test: impl FnMut() -> bool) -> Result<()> {
    let t = Instant::now();
    while !test() {
        if t.elapsed().as_secs_f64() > timeout {
            bail!("Timed out at {label}")
        }
        thread::sleep(Duration::from_millis(3));
    }
    Ok(())
}
fn now() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis()
}

struct Score {
    s: Arc<Session>,
    role: Actor,
    ids: Vec<Id>,
}
impl Score {
    fn owns(&self, i: usize) -> bool {
        self.role == Actor::Solo || i == usize::from(self.role == Actor::Friend)
    }
    fn set(&self, side: usize, op: Op, v: f64, t: u64) -> Result<()> {
        if self.owns(side) {
            self.s.submit(self.s.change(side, op, v), Some(t), false)?
        }
        Ok(())
    }
    fn cue_pair(&self, cycle: usize, t: u64) -> Result<()> {
        if cycle > 0 {
            self.set(0, Op::Pause, 0., t)?;
        }
        let first = 2 * (cycle % 2);
        for i in 0..2 {
            if self.owns(i) {
                self.s.submit(
                    Change::select(
                        i,
                        self.ids[first + i],
                        demo::marks(first + i),
                        cycle as u64 + 1,
                    ),
                    Some(t),
                    false,
                )?;
            }
        }
        wait("both local edits", 6., || {
            let d = self.s.planned().decks;
            (0..2).all(|i| {
                d[i].id == self.ids[first + i] && d[i].ready() && d[i].rev == cycle as u64 + 1
            })
        })?;
        // In this scripted score only, commit the first strip before
        // submitting the second strip's moves for the SAME sample. Otherwise
        // two correct runs can disagree on intermediate, zero-length states.
        self.set(0, Op::Fader, 1., t)?;
        self.set(0, Op::Low, 1., t)?;
        self.set(0, Op::Play, 1., t)?;
        if self.role == Actor::Friend {
            wait("first strip prepared", 4., || {
                self.s.planned().decks[0].playing
            })?;
        }
        self.set(1, Op::Fader, 0., t)?;
        self.set(1, Op::Low, 0., t)?;
        wait("prepare both strips", 4., || {
            let p = self.s.planned();
            p.decks[0].playing && p.decks[1].low == 0. && p.decks[1].fader == 0.
        })?;
        Ok(())
    }
    fn bass_first(&self, level: f64, at: u64) -> Result<()> {
        self.set(0, Op::Low, level, at)?;
        if self.role == Actor::Friend {
            wait("same-frame bass commitment", 4., || {
                f64::from(self.s.planned().decks[0].low) == level
            })?;
        }
        Ok(())
    }
    fn score(&self, cycles: usize, speed: f64) -> Result<()> {
        for cycle in 0..cycles {
            let base = (cycle * 72) as f64;
            for bar in [0, 16, 32, 40, 44, 48] {
                if cycle == 0 && bar == 0 {
                    continue;
                }
                let at = bars(base + bar as f64);
                let lead = bars(5.);
                wait("score clock", 35. / speed + 10., || {
                    self.s.live.lock().mix.frame + lead >= at
                })?;
                let frame = self.s.live.lock().mix.frame;
                ensure!(frame < at, "Missed bar {} at {frame}", base + bar as f64);
                match bar {
                    0 => self.cue_pair(cycle, at)?,
                    16 => self.set(1, Op::Play, 1., at)?,
                    32 => {
                        self.bass_first(0., at)?;
                        self.set(1, Op::Fader, 1., at)?;
                        self.set(1, Op::Low, 1., at)?;
                    }
                    40 => self.set(1, Op::Fader, 0., at)?,
                    44 => self.set(1, Op::Fader, 1., at)?,
                    48 => {
                        self.bass_first(1., at)?;
                        self.set(1, Op::Pause, 0., at)?;
                    }
                    _ => unreachable!(),
                }
            }
            println!(
                "{:?} cycle {} scheduled. {} frames",
                self.role,
                cycle + 1,
                self.s.live.lock().mix.frame
            );
        }
        Ok(())
    }
}

// Independent tee downstream of the callback. The analyzer only reads these two
// stereo outputs, local source WAVs and the exported meter rows.
fn pump(s: Arc<Session>, path: PathBuf, total: u64, speed: f64, start: u128) -> Result<()> {
    let file = File::create(path)?;
    let mut writer = BufWriter::with_capacity(1024 * 1024, file);
    let mut buf = [Output::default(); BLOCK];
    let mut bytes = [0u8; BLOCK * 16];
    wait("start epoch", 10., || now() >= start)?;
    let began = Instant::now();
    let mut frame = 0;
    while frame < total {
        let t = frame as f64 / HZ / speed;
        let remain = t - began.elapsed().as_secs_f64();
        if remain > 0. {
            thread::sleep(Duration::from_secs_f64(remain))
        }
        let n = BLOCK.min((total - frame) as usize);
        {
            let mut live = s.live.lock();
            live.render(&mut buf[..n]);
            let m = &live.mix;
            if frame % (BLOCK as u64 * 4) == 0 {
                let screen = Screen {
                    at: m.frame,
                    sampled: m.frame,
                    board: m.board,
                    phones: m.phones,
                    levels: m.levels,
                };
                live.recorder.as_mut().unwrap().screen(screen);
                live.mix.levels = Default::default();
            }
        }
        for (b, o) in bytes.as_chunks_mut::<16>().0.iter_mut().zip(&buf[..n]) {
            for (slot, val) in b
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(o.master.into_iter().chain(o.phones))
            {
                slot.copy_from_slice(&val.to_le_bytes());
            }
        }
        writer.write_all(&bytes[..16 * n])?;
        frame += n as u64;
    }
    writer.flush()?;
    println!(
        "clock elapsed {:.4}s at {}x",
        began.elapsed().as_secs_f64(),
        speed
    );
    Ok(())
}

fn run(args: &[String]) -> Result<()> {
    let lib = Library::default();
    let ids = lib.demos(Path::new(&args[1]))?;
    let root = PathBuf::from(&args[2]);
    fs::create_dir_all(&root)?;
    let solo = match args[3].as_str() {
        "solo" => true,
        "room" => false,
        _ => bail!("Select solo or room"),
    };
    let total_bars: usize = args[4].parse()?;
    ensure!(
        matches!(total_bars, 48 | 870 | 150),
        "Use 48, 150 or 870 bars"
    );
    let cycles = if total_bars == 48 { 1 } else { total_bars / 72 };
    let speed: f64 = args[5].parse()?;
    ensure!((1.0..=24.).contains(&speed), "Use 1 to 24x");
    let guest = args.len() > 6;
    let faults = Faults {
        scripted: true,
        delay: Duration::from_millis(if guest { 31 } else { 9 }),
        ..Faults::default()
    };
    let mut child = None;
    let room = if solo {
        Session::timed_solo(lib.clone())
    } else if guest {
        Session::join(lib.clone(), &args[6], faults)?
    } else {
        let room = Session::host(lib.clone(), Ipv4Addr::LOCALHOST, 0, faults)?;
        child = Some(
            Command::new(env::current_exe()?)
                .args(&args[1..])
                .arg(&room.status.lock().invite)
                .spawn()?,
        );
        room
    };
    let s = Arc::new(room);
    for id in &ids {
        lib.load(*id)?;
    }
    let role = s.status.lock().role;
    let name = format!("{role:?}");
    let dir = root.join(&name);
    let witness = root.join(format!("{name}.f32"));
    wait("private invitation", 20., || s.status.lock().online)?;
    {
        let mut live = s.live.lock();
        live.mix.phones.cue[1] = true;
        live.recorder = Some(Recorder::start(dir.clone(), true, true, role, &live.mix)?);
    }
    let score = Score {
        s: s.clone(),
        role,
        ids,
    };
    score.cue_pair(0, 0)?;
    let flag = root.join("epoch.txt");
    let ready = root.join("ready.txt");
    let start = if guest {
        fs::write(&ready, "ready")?;
        wait("host epoch", 12., || flag.exists())?;
        thread::sleep(Duration::from_millis(20));
        fs::read_to_string(&flag)?.parse()?
    } else {
        if child.is_some() {
            wait("friend ready", 12., || ready.exists())?;
        }
        let start = now() + 1500;
        fs::write(flag, start.to_string())?;
        start
    };
    let total = bars(total_bars as f64);
    let audio = s.clone();
    let handle = thread::spawn(move || pump(audio, witness, total, speed, start));
    let result = score.score(cycles, speed);
    if let Err(e) = result {
        let frame = s.live.lock().mix.frame;
        bail!(
            "{e}: frame {frame}, beat {:.5}, {}",
            frame as f64 / beat(174.),
            s.status.lock().message
        )
    }
    handle.join().unwrap()?;
    let rec = {
        let mut live = s.live.lock();
        live.at_boundary();
        ensure!(
            !live.mix.board.decks[1].playing,
            "Missing B stop at the last boundary"
        );
        live.recorder.take().unwrap()
    };
    let info = rec.close()?;
    let status = s.status.lock().clone();
    let late = s.live.lock().mix.late;
    ensure!(
        late == 0 && info.frames == total && status.blocked == 0,
        "Late {late} at {}. {}",
        info.frames,
        status.message
    );
    let history = History::open(&dir)?;
    let entries: Vec<_> = history.entries.iter().filter(|p| p.side == 1).collect();
    ensure!(
        entries.len() == cycles * 2,
        "Unexpected B entries {}",
        entries.len()
    );
    for cycle in 0..cycles {
        let base = (cycle * 72) as f64;
        for (j, (a, b)) in [(32., 40.), (44., 48.)].into_iter().enumerate() {
            let p = entries[cycle * 2 + j];
            ensure!(
                p.start == bars(base + a) && p.end == bars(base + b),
                "Bad passage at bar {base}"
            );
        }
    }
    let on_air: u64 = entries.iter().map(|p| p.end - p.start).sum();
    let log = serde_json::json!({"pid":std::process::id(),"clock_multiplier":speed,"role":role,"bars":total_bars,"frames":total,"B_frames":on_air,"B_entries":entries,"changes":history.events.len(),"late":late,"delay_ms":if solo{0}else{faults.delay.as_millis()},"display":"simulated 25 Hz"});
    fs::write(dir.join("run.json"), serde_json::to_vec_pretty(&log)?)?;
    if total_bars == 48 {
        history.export(&dir.join("timeline.csv"))?;
    }
    if guest {
        wait("host checked", 30., || root.join("finished.txt").exists())?;
    }
    if let Some(mut c) = child {
        fs::write(root.join("finished.txt"), "both clocks stopped")?;
        ensure!(c.wait()?.success(), "Other process failed");
    }
    println!(
        "PASS {role:?}, {total} frames. B rendered {} entries.",
        entries.len()
    );
    Ok(())
}
fn main() -> Result<()> {
    let args: Vec<_> = env::args().collect();
    args.get(5)
        .context("rehearse <crate> <fresh run directory> <solo|room> <48|150|870> <speed>")?;
    run(&args)
}
