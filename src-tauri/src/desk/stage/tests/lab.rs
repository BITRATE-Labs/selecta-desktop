//! A real output for Tests/spout-output.py: the Stage server, the built page
//! and the sender, told what to do in lines on standard input.
use super::*;
use std::io::BufRead;

/// Numbers each finished picture in 64 cells along its top edge.
const STAMP: &str = r#"(() => {
  let clear = location.search.includes("clear=1");
  window.addEventListener("DOMContentLoaded", () => {
    window.chrome?.webview?.addEventListener("message", ({data}) => {
      if (typeof data === "string" && data.startsWith("render ")) clear = data.endsWith(" 1");
    });
  });
  const raf = requestAnimationFrame.bind(window), P = CanvasRenderingContext2D.prototype;
  let main, dirty = false, n = 0;
  for (const k of ["fillRect", "drawImage"]) {
    const f = P[k];
    P[k] = function (...a) { if (this.canvas.isConnected) { main = this; dirty = true; } return f.apply(this, a); };
  }
  window.requestAnimationFrame = (f) => raf((t) => {
    const stamp = Date.now(); dirty = false; f(t);
    if (!dirty || clear) return;
    n++;
    const g = main, bits = (BigInt(n & 0xfffff) << 44n) | ((BigInt(stamp) & 0xffffffffffn) << 4n) | 10n;
    g.save(); g.resetTransform(); g.globalAlpha = 1; g.globalCompositeOperation = "source-over"; g.filter = "none";
    g.fillStyle = "black"; g.beginPath(); g.rect(0, 0, 512, 16); g.fill();
    g.fillStyle = "white"; g.beginPath();
    for (let i = 0; i < 64; i++) if ((bits >> BigInt(63 - i)) & 1n) g.rect(i * 8, 0, 8, 16);
    g.fill(); g.restore();
  });
})();"#;

#[test]
#[ignore = "draws on the graphics card, run by Tests/spout-output.py"]
fn sends_until_told_to_quit() {
    let env = |k: &str| std::env::var(k).expect(k);
    let (dist, root) = (
        PathBuf::from(env("SELECTA_DIST")),
        PathBuf::from(env("SELECTA_SPOUT_LAB")),
    );
    let assets: Assets = Arc::new(move |path: &str| {
        let text = |s: String, mime: &str| Some((s.into_bytes(), mime.to_owned()));
        match path {
            "assets/stamp.js" => text(STAMP.into(), "text/javascript"),
            "stage.html" => text(
                fs::read_to_string(dist.join(path))
                    .ok()?
                    .replace("<head>", "<head><script src=\"assets/stamp.js\"></script>"),
                "text/html",
            ),
            _ => Some((fs::read(dist.join(path)).ok()?, "text/javascript".into())),
        }
    });
    let fake = Arc::new(Fake::new(&root));
    let mut link = Link::start(&root, Arc::downgrade(&fake), assets, Default::default()).unwrap();
    // Never freed, as the senders write to it.
    let shown: &mut [Vec<u8>; 2] = Box::leak(Box::default());
    let mut sound = None;
    println!("ready");
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let v: Value = serde_json::from_str(&line).unwrap();
        let output = |venue: &Value| link.outputs.iter().find(|o| *venue == o.plan.venue);
        let answer = match v["do"].as_str() {
            Some("quit") => break,
            Some("visuals") => fake
                .store
                .command(&root, &v["visuals"])
                .map(|_| Value::Null),
            Some("output") => link.output(&root, &v).map(|()| Value::Null),
            Some("preview") => VENUES
                .iter()
                .position(|name| v["venue"] == *name)
                .context("Unknown venue")
                .and_then(|venue| link.warm(&root, venue))
                .map(|id| json!(id)),
            Some("dismiss") => Ok(json!(link.release(&root, v["id"].as_u64().unwrap()))),
            Some("cast") => cast(&mut link, &root, &mut sound, &v),
            Some("share") => {
                let needs = VENUES.map(|venue| {
                    if v["venue"] == venue {
                        Need::Used
                    } else {
                        Need::Nobody
                    }
                });
                link.send(&root, needs, v["rate"].as_u64().unwrap_or(30) as u32, false);
                Ok(Value::Null)
            }
            Some("report_cast") => Ok(json!({"stream":link.direct.as_ref().map(|s|s.report()),
                "spout":link.sent(),"pages":link.outputs.len()})),
            Some("lose") => {
                output(&v["venue"]).unwrap().lose();
                Ok(Value::Null)
            }
            Some("lose_both") => {
                output(&v["venue"]).unwrap().lose_both();
                Ok(Value::Null)
            }
            // The number of the newest small picture. `keep` also writes what
            // Selecta's window would read.
            Some("small") => {
                let o = output(&v["venue"]).unwrap();
                let memory = &mut shown[o.plan.index()];
                if memory.is_empty() {
                    memory.resize(16 + 2 * 960 * 540 * 4, 0);
                    unsafe { spout::show_in(o.plan.index(), memory.as_mut_ptr()) };
                }
                o.look(60);
                if v["keep"] == true {
                    fs::write(root.join("small"), &*memory).unwrap();
                }
                Ok(json!(unsafe {
                    memory.as_ptr().cast::<u32>().read_volatile()
                }))
            }
            _ => Ok(json!(
                link.outputs
                    .iter()
                    .map(spout::Output::report)
                    .collect::<Vec<_>>()
            )),
        };
        println!(
            "{}",
            answer.unwrap_or_else(|e| json!({"error": e.to_string()}))
        );
    }
}

fn cast(link: &mut Link, root: &Path, sound: &mut Option<LabSound>, v: &Value) -> Result<Value> {
    let Some(port) = v["port"].as_u64() else {
        link.broadcast(root, None)?;
        *sound = None;
        return Ok(Value::Null);
    };
    ensure!(sound.is_none(), "Stop the previous test stream first");
    let (picture, tap) = direct::Picture::local(
        v["venue"].as_str().unwrap(),
        v["kbps"].as_u64().unwrap() as u32,
        port.try_into().unwrap(),
    );
    let frames = v["frames"].as_u64().unwrap_or(BLOCK as u64);
    ensure!((1..=8192).contains(&frames), "Invalid test callback size");
    link.broadcast(root, Some(picture))?;
    *sound = Some(mix(tap, frames as usize));
    Ok(Value::Null)
}

struct LabSound {
    exit: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Drop for LabSound {
    fn drop(&mut self) {
        self.exit.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            worker.join().unwrap();
        }
    }
}

fn test_mix() -> Live {
    let mut live = Live::default();
    obs::tests::deck(&mut live, 0, [0.25, -0.5]);
    obs::tests::deck(&mut live, 1, [0.75, 0.75]);
    // A callback can straddle the end of the clip. Loop inside the mixer
    // so the rest of that buffer contains audio too.
    let deck = &mut live.mix.board.decks[0];
    deck.loop_out = deck.length as f64;
    live
}

#[test]
fn the_test_mix_continues_across_a_track_end_inside_a_callback() {
    let mut live = test_mix();
    let deck = &mut live.mix.board.decks[0];
    deck.pos = deck.length as f64 - 3840.;
    let mut out = vec![Output::default(); 6144];
    live.render(&mut out);
    assert_eq!(live.mix.board.decks[0].pos, 2304.);
    assert!(out[4800..].iter().any(|s| s.master[0].abs() > 0.001));
}

fn mix(tap: Box<MasterSend>, frames: usize) -> LabSound {
    let exit = Arc::new(AtomicBool::new(false));
    let done = exit.clone();
    let worker = thread::spawn(move || {
        let mut live = test_mix();
        live.stream_send = Some(tap);
        let mut out = vec![Output::default(); frames];
        let period = Duration::from_secs_f64(frames as f64 / f64::from(RATE));
        let mut next = Instant::now();
        while !done.load(Ordering::Acquire) {
            live.render(&mut out);
            next += period;
            thread::sleep(next.saturating_duration_since(Instant::now()));
        }
    });
    LabSound {
        exit,
        worker: Some(worker),
    }
}
