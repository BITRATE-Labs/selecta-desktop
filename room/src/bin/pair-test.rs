//! A separate process per endpoint, including separate decoders and audio clocks.
use anyhow::{Context, Result, bail, ensure};
use selecta_engine::*;
use selecta_room::*;
use std::{
    fs,
    net::Ipv4Addr,
    path::PathBuf,
    process::{Child, Command},
    thread,
    time::{Duration, Instant},
};

struct Check {
    session: Session,
    clock: Instant,
    log: Vec<String>,
    root: PathBuf,
    first: [bool; 2],
    role: Actor,
}
impl Check {
    fn mark(&mut self, what: &str) {
        let frame = self.session.live.lock().mix.frame;
        self.log.push(format!(
            "{:.3}s  frame {frame}  beat {:.4}  {what}",
            self.clock.elapsed().as_secs_f64(),
            frame as f64 / beat(174.)
        ));
    }
    fn pump(&mut self) -> Result<()> {
        let due = (self.clock.elapsed().as_secs_f64() * HZ) as u64;
        let mut out = [Output::default(); BLOCK];
        loop {
            let mut live = self.session.live.lock();
            if live.mix.frame + BLOCK as u64 > due {
                break;
            }
            let at = live.mix.frame;
            let before = live.mix.board;
            live.render(&mut out);
            for (i, d) in before.decks[..2].iter().enumerate() {
                let after = live.mix.board.decks[i];
                if d.playing {
                    ensure!(after.playing, "Audio stopped unexpectedly at frame {at}");
                    ensure!(
                        after.pos == d.pos + BLOCK as f64,
                        "Deck discontinuity at frame {at}"
                    );
                }
                if !d.playing && after.playing {
                    let index = BLOCK - (after.pos - after.marks.cue) as usize;
                    let clip = live.mix.clips[i].as_ref().unwrap();
                    let expected = clip.data[after.marks.cue as usize];
                    ensure!(
                        index < BLOCK && after.starts == 1 && !self.first[i],
                        "Duplicate start"
                    );
                    let actual = if i == 0 { out[index].a } else { out[index].b };
                    ensure!(
                        actual == expected && expected[0].abs() > 0.001,
                        "Missing first kick {i} at {}",
                        at + index as u64
                    );
                    self.first[i] = true;
                    self.log.push(format!(
                        "first sample {} frame {} {:?} exact",
                        i,
                        at + index as u64,
                        actual
                    ));
                }
            }
        }
        thread::sleep(Duration::from_millis(2));
        Ok(())
    }
    fn wait(&mut self, why: &str, mut until: impl FnMut(&Session) -> bool) -> Result<()> {
        let start = Instant::now();
        while !until(&self.session) {
            self.pump()?;
            if start.elapsed() > Duration::from_secs(12) {
                bail!(
                    "Timed out waiting for {why}: {}",
                    self.session.status.lock().message
                )
            }
        }
        self.mark(why);
        Ok(())
    }
    fn hold(&mut self, ms: u64) -> Result<()> {
        let start = Instant::now();
        while start.elapsed() < Duration::from_millis(ms) {
            self.pump()?
        }
        Ok(())
    }
    fn reject(&mut self, c: Change, reason: &str) -> Result<()> {
        let before = self.session.status.lock().notice;
        self.session.request(c)?;
        self.wait(reason, |s| s.status.lock().notice > before)?;
        let msg = self.session.status.lock().message.clone();
        self.mark(&msg);
        ensure!(msg.contains(reason), "Expected {reason}, got {msg}");
        Ok(())
    }
    fn run(&mut self, ids: &[Id], mut child: Option<Child>) -> Result<()> {
        self.wait("authenticated", |s| s.status.lock().online)?;
        ensure!(
            self.session.status.lock().role == self.role,
            "Unexpected local participant"
        );
        if self.role == Actor::Friend {
            self.session
                .request(Change::select(0, ids[0], demo::marks(0), 1))?;
            self.wait("exact A ready", |s| {
                s.live.lock().mix.board.decks[0].ready()
            })?;
            self.session
                .submit(self.session.change(0, Op::Play, 0.), None, true)?;
            self.wait("friend started A", |s| {
                s.live.lock().mix.board.decks[0].playing
            })?;
            // Leave a separate observation interval for the host’s handoff
            // refusal. Neither event should obscure a simultaneous edit error.
            self.hold(250)?;
            self.session
                .request(Change::select(1, ids[1], demo::marks(1), 1))?;
            self.wait("different edit rejected", |s| {
                s.status.lock().loading_error[1]
                    .as_ref()
                    .is_some_and(|(id, rev, msg)| {
                        *id == ids[1]
                            && *rev == 1
                            && msg.contains("exact edit")
                            && msg.contains("other computer")
                    })
            })?;
            self.hold(200)?;
            self.reject(self.session.change(1, Op::Play, 0.), "isn't ready")?;
            self.session
                .request(Change::select(1, ids[2], demo::marks(2), 2))?;
            self.wait("slow selection", |s| s.planned().decks[1].rev == 2)?;
            self.session
                .request(Change::select(1, ids[3], demo::marks(3), 3))?;
            self.wait("replacement selected", |s| s.planned().decks[1].rev == 3)?;
            self.reject(
                self.session.change(1, Op::Seek, bars(16.) as f64),
                "isn't ready",
            )?;
            self.reject(self.session.change(1, Op::Play, 0.), "isn't ready")?;
            self.wait("replacement ready", |s| {
                s.live.lock().mix.board.decks[1].ready()
            })?;
            self.reject(
                self.session.change(1, Op::Seek, bars(100.) as f64),
                "Outside the prepared",
            )?;
            self.hold(1250)?;
            let d = self.session.live.lock().mix.board.decks[1];
            ensure!(
                d.id == ids[3] && !d.playing && d.starts == 0,
                "Stale load or deferred Play"
            );
            self.session
                .request(self.session.change(1, Op::Fader, 1.))?;
            self.session
                .submit(self.session.change(1, Op::Play, 0.), None, true)?;
            self.wait("fresh press started B", |s| {
                s.live.lock().mix.board.decks[1].playing
            })?;
            self.hold(180)?;
            self.mark("interrupt socket");
            self.session.interrupt();
            self.wait("disconnected", |s| !s.status.lock().online)?;
            self.wait("restored without invitation", |s| {
                let status = s.status.lock();
                status.online && status.reconnects >= 1
            })?;
            self.hold(300)?;
            self.session
                .request(self.session.change(0, Op::Offer, 1.))?;
            self.wait("live A handed off", |s| {
                s.live.lock().mix.board.decks[0].owner == Some(Actor::Host)
            })?;
            self.hold(300)?;
        } else {
            self.wait("A playing", |s| s.live.lock().mix.board.decks[0].playing)?;
            self.reject(self.session.change(0, Op::Claim, 0.), "offer this deck")?;
            self.wait("host identifies missing copy", |s| {
                s.status.lock().loading_error[1]
                    .as_ref()
                    .is_some_and(|(id, rev, msg)| {
                        *id == ids[1] && *rev == 1 && msg.contains("on this computer")
                    })
            })?;
            self.wait("old selection superseded", |s| {
                s.planned().decks[1].rev == 3
            })?;
            self.wait("live B after fresh press", |s| {
                s.live.lock().mix.board.decks[1].playing
            })?;
            self.wait("reconnected", |s| s.status.lock().reconnects >= 1)?;
            self.wait("handoff offered", |s| {
                s.live.lock().mix.board.decks[0].offered
            })?;
            self.session
                .request(self.session.change(0, Op::Claim, 1.))?;
            self.wait("accepted A", |s| {
                s.live.lock().mix.board.decks[0].owner == Some(Actor::Host)
            })?;
            self.wait("friend process finished", |_| {
                child.as_mut().unwrap().try_wait().ok().flatten().is_some()
            })?;
            ensure!(
                child.as_mut().unwrap().wait()?.success(),
                "Friend check failed"
            );
            ensure!(
                self.session.status.lock().stale >= 3,
                "Expected retries and stale completion"
            );
        }
        let d = self.session.live.lock().mix.board.decks;
        ensure!(d[0].id == ids[0] && d[1].id == ids[3], "Wrong edit");
        ensure!(
            d[..2].iter().all(|d| d.playing && d.starts == 1)
                && d[2..].iter().all(|d| !d.playing && d.starts == 0)
                && self.first == [true, true],
            "Unexpected start count"
        );
        let stale = self.session.status.lock().stale;
        let late = self.session.live.lock().mix.late;
        self.mark(&format!(
            "PASS. rejected stale {stale}, late commits {late}"
        ));
        ensure!(late == 0, "Late commit");
        Ok(())
    }
}
fn main() -> Result<()> {
    let args: Vec<_> = std::env::args_os().collect();
    let dir = PathBuf::from(args.get(1).context("crate path")?);
    let root = PathBuf::from(args.get(2).context("report path")?);
    fs::create_dir_all(&root)?;
    let lib = Library::default();
    let ids = lib.demos(&dir)?;
    let friend = args.len() > 3;
    let faults = Faults {
        slow: Some(ids[2]),
        delay: Duration::from_millis(if friend { 47 } else { 13 }),
        ..Faults::default()
    };
    let (session, child) = if friend {
        (
            Session::join(lib, &args[3].to_string_lossy(), faults)?,
            None,
        )
    } else {
        let title = lib.entries.write().remove(&ids[1]).unwrap().title;
        lib.entries.write().get_mut(&ids[2]).unwrap().title = title;
        // Both sides have the same title but different, independently decoded bytes.
        ensure!(ids[1] != ids[2], "Fixtures should be different edits");
        let host = Session::host(lib, Ipv4Addr::LOCALHOST, 0, faults)?;
        let child = Command::new(std::env::current_exe()?)
            .arg(&dir)
            .arg(&root)
            .arg(&host.status.lock().invite)
            .spawn()?;
        (host, Some(child))
    };
    let role = session.status.lock().role;
    let mut c = Check {
        session,
        role,
        clock: Instant::now(),
        root,
        first: [false; 2],
        log: vec![format!(
            "Process {}. {role:?}. Delay {:?}. Slow load +850ms, replacement +380ms. Rerun Scripts/pair.ps1",
            std::process::id(),
            faults.delay
        )],
    };
    let result = c.run(&ids, child);
    if let Err(e) = &result {
        c.mark(&format!("FAIL {e}"))
    }
    fs::write(c.root.join(format!("{role:?}.txt")), c.log.join("\n"))?;
    result
}
