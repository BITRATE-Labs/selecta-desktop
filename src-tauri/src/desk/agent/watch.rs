//! Read-only views, event waits and the deck clock.
use super::*;

fn musical(d: &Deck, p: &selecta_desk::catalog::PhraseLines) -> Value {
    if !d.ready() || d.has_grid == Some(false) {
        return Value::Null;
    }
    let step = beat(d.marks.bpm);
    let n = ((d.pos - d.marks.grid) / step).floor() as i64;
    // Half a beat of tolerance, for a marker beside the grid.
    let phrase = p
        .lines
        .partition_point(|&at| at as f64 <= d.pos + step / 2.);
    let start = (p.id == d.id && phrase > 0).then(|| p.lines[phrase - 1] as f64);
    json!({
        "beat": n.rem_euclid(4) + 1,
        "bar": n.div_euclid(4) + 1,
        "beats": n + 1,
        "phrase": start.map(|_| phrase),
        "bar_in_phrase": start.map(|at| ((d.pos - at) / step + 0.5).floor() as i64 / 4 + 1),
    })
}

impl Desk {
    /// Everything an agent reads. Levels are copied, never drained: they are
    /// the partial accumulation since the UI's last read, so peaks can be low.
    pub(in crate::desk) fn agent_state(&self) -> Result<Value> {
        // Settings come from the planned board (what the screen shows and the
        // next audio block plays); position and playing from what sounds now.
        let (frame, board, levels, phones, rec, status, plan) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let status = s.status.lock().clone();
            let plan = s.planned();
            let live = s.live.lock();
            let rec = live.recorder.as_ref().map(|r| {
                json!({"seconds": live.mix.frame.saturating_sub(r.origin) as f64 / HZ, "failed": r.failed})
            });
            (
                live.mix.frame,
                live.mix.board,
                live.mix.levels,
                live.mix.phones,
                rec,
                status,
                plan,
            )
        };
        let stems = self.stems.view(&board);
        let channels = levels.channels();
        let songs: Vec<Value> = {
            let data = self.data.lock();
            let entries = self.lib.entries.read();
            board
                .decks
                .iter()
                .map(|d| {
                    if d.id == Id::default() {
                        return Value::Null;
                    }
                    let e = entries.get(&d.id);
                    json!({
                        "id": d.id,
                        "title": e.map(|e| e.title.as_str()),
                        "artist": e.map(|e| e.artist.as_str()),
                        "key": e.map(|e| e.key.as_str()),
                        "private": data.catalog.protected(d.id),
                    })
                })
                .collect()
        };
        let lines = self.phrase_lines.lock().clone();
        let decks: Vec<Value> = board
            .decks
            .iter()
            .enumerate()
            .map(|(i, d)| {
                let p = &plan.decks[i];
                let tempo = board.tempo(i);
                json!({
                    "deck": i + 1,
                    "track": songs[i],
                    "ready": d.ready(),
                    "playing": d.playing,
                    "held": d.holding,
                    "position": {"seconds": d.pos / HZ, "frames": d.pos, "length_seconds": d.length as f64 / HZ},
                    "clock": musical(d, &lines[i]),
                    "bpm": tempo,
                    "track_bpm": tempo.map(|_| d.marks.bpm),
                    "speed": if d.ready() { board.speed(i) } else { 0. },
                    "pitch": p.pitch,
                    "range": p.range,
                    "sync": p.sync,
                    "loose": d.loose,
                    "leader": p.sync.then_some(p.leader + 1),
                    "master": plan.tempo_master == Some(i),
                    "key_lock": p.lock,
                    "key_shift": d.semitones(),
                    "loop": d.looping().then(|| json!({"in": d.loop_in / HZ, "out": d.loop_out / HZ})),
                    "mixer": {
                        "trim": p.trim, "high": p.high, "mid": p.mid, "low": p.low,
                        "color": p.color, "fader": p.fader, "assign": p.assign,
                        "part_eq": p.part_eq, "headphone_cue": phones.cue.get(i),
                    },
                    "parts": {"drums": p.parts & 1 != 0, "vocal": p.parts & 2 != 0, "inst": selecta_engine::parts::overlaps(p.parts,4),"bass":selecta_engine::parts::overlaps(p.parts,8),"other":selecta_engine::parts::overlaps(p.parts,16)},
                    "stems": stems["decks"][i],
                    "drop": d.ready().then(|| json!({
                        "seconds": board.until_drop(i).map(|f| f / HZ),
                        "bars": tempo.map(|_| (d.marks.drop - d.pos) / (4. * beat(d.marks.bpm))),
                    })),
                    "level": channels.get(i),
                    "owner": d.owner,
                })
            })
            .collect();
        Ok(json!({
            "frame": frame,
            "seconds": frame as f64 / HZ,
            "decks": decks,
            "crossfader": plan.cross,
            "master": plan.master,
            "color_fx": plan.fx.name(),
            "beat_fx": {
                "effect": plan.beat_fx.name(),
                "target": plan.beat_fx.destination(),
                "beats": plan.beat_fx.beats(),
                "depth": plan.beat_fx.depth,
                "on": plan.beat_fx.on,
            },
            "output": plan.output,
            "headphones": phones,
            "levels": {"master": levels.master, "phones": levels.phones, "note": "Partial peaks since the screen last read them"},
            "recording": rec,
            "microphone": self.audio.mic_view(self.mic_mode(&status, &plan) > 0),
            "room": {"role": status.role, "online": status.online, "shared": status.group.is_some()},
            "health": self.health.report(),
            "visuals": self.visuals_status.lock().status(),
            "visuals_output": *self.visuals_output.lock(),
            "agent": {"level": self.agent.level()},
        }))
    }

    pub(super) fn agent_library(&self, q: &str, limit: Option<u64>) -> Result<Value> {
        let limit = limit.unwrap_or(25).clamp(1, 200) as usize;
        let terms: Vec<String> = q.split_whitespace().map(str::to_lowercase).collect();
        let rows: Vec<Entry> = self
            .lib
            .list()
            .into_iter()
            .filter(|e| {
                let hay = format!("{} {} {}", e.title, e.artist, e.key).to_lowercase();
                terms.iter().all(|t| hay.contains(t.as_str()))
            })
            .take(limit)
            .collect();
        let data = self.data.lock();
        let tracks: Vec<Value> = rows
            .iter()
            .map(|e| {
                json!({
                    "id": e.id, "title": e.title, "artist": e.artist, "key": e.key,
                    "bpm": e.has_tempo().then_some(e.marks.bpm),
                    "has_grid": e.has_grid,
                    "private": data.catalog.protected(e.id),
                })
            })
            .collect();
        Ok(json!({ "tracks": tracks }))
    }

    /// One track: row, marks, cues. With `?analysis`, also the measured grid
    /// and cue suggestions, only for a track loaded on a deck, and without
    /// saving anything (the `analysis` command may adopt a grid; this never does).
    pub(super) fn agent_track(&self, id: &str, analysis: bool) -> Result<Value> {
        let id: Id =
            serde_json::from_value(Value::String(id.into())).context("Unknown track id")?;
        let e = self.lib.lookup(id)?;
        let (hot, local, imported, private) = {
            let data = self.data.lock();
            let c = &data.catalog;
            let mut imported: Vec<_> = c.visible_cues(id).cloned().collect();
            let own = c.local.get(&id).map_or(0, |n| n.cues.len());
            let local = imported.split_off(imported.len() - own);
            (
                (0..16)
                    .filter_map(|s| c.point(id, s).cloned())
                    .collect::<Vec<_>>(),
                local,
                imported,
                c.protected(id),
            )
        };
        let mut out = json!({
            "id": id, "title": e.title, "artist": e.artist, "key": e.key,
            "tagged": e.tagged, "has_grid": e.has_grid, "private": private,
            "marks": e.marks,
            "cues": {"hot": hot, "local": local, "imported": imported},
        });
        if !e.has_tempo() {
            out["marks"]["bpm"] = Value::Null;
        }
        if analysis {
            let loaded = {
                let mode = self.mode.lock();
                let s = mode.session()?;
                let live = s.live.lock();
                live.mix
                    .board
                    .decks
                    .iter()
                    .position(|d| d.id == id && d.ready())
                    .and_then(|i| Some((live.mix.clips[i].clone()?, live.mix.board.decks[i].marks)))
            };
            out["analysis"] = match loaded {
                Some((clip, marks)) if clip.id == id && !clip.data.is_empty() => {
                    let draft = self.lib.measure(&clip);
                    let (known, inputs) = {
                        let data = self.data.lock();
                        (
                            selecta_desk::catalog::on_grid(
                                marks,
                                &e,
                                data.catalog.local.get(&id),
                                false,
                            ),
                            data.catalog.phrase_inputs(id),
                        )
                    };
                    selecta_desk::catalog::analysis(&clip, marks, known, draft, inputs)
                }
                _ => json!({"error": "Load this track on a deck to measure it"}),
            };
        }
        Ok(out)
    }

    pub(super) fn agent_events(
        &self,
        after: u64,
        wait: Option<u64>,
        shared: &Shared,
    ) -> (Value, String) {
        let until = Instant::now() + Duration::from_millis(wait.unwrap_or(0).min(30_000));
        let mut log = self.agent.log.lock();
        loop {
            let fresh: Vec<Event> = log
                .ring
                .iter()
                .filter(|e| e.seq > after)
                .take(256)
                .cloned()
                .collect();
            let now = Instant::now();
            if !fresh.is_empty() || now >= until || shared.stop.load(Ordering::Acquire) {
                let oldest = log.ring.front().map_or(log.seq + 1, |e| e.seq);
                let summary = format!("{} events", fresh.len());
                return (
                    json!({"events": fresh, "last": log.seq, "missed": after + 1 < oldest && after < log.seq}),
                    summary,
                );
            }
            self.agent
                .wake
                .wait_for(&mut log, (until - now).min(Duration::from_millis(250)));
        }
    }

    fn deck_reached(arg: &Value, clock: &Value, d: &Deck) -> Result<bool> {
        let reached = |key: &str, have: Value| {
            arg[key]
                .as_f64()
                .is_some_and(|want| have.as_f64().is_some_and(|h| h >= want))
        };
        ensure!(
            ["bar", "beat", "pos"].iter().any(|k| arg[k].is_number()),
            "deck_at needs bar, beat or pos"
        );
        Ok(reached("bar", clock["bar"].clone())
            || reached("beat", clock["beats"].clone())
            || reached("pos", json!(d.pos / HZ)))
    }

    fn wait_condition(v: &Value) -> Result<(&str, &Value, usize)> {
        let (kind, arg) = v["until"]
            .as_object()
            .and_then(|o| o.iter().next())
            .context("Send {\"until\": {\"deck_ready\": {\"deck\": 1}}, \"timeout_ms\": 5000}")?;
        ensure!(
            matches!(
                kind.as_str(),
                "deck_ready" | "deck_at" | "stems_ready" | "frame"
            ),
            "until is one of deck_ready, deck_at, stems_ready, frame"
        );
        let deck = arg["deck"].as_u64().map(|n| n as usize);
        ensure!(
            kind == "frame" || deck.is_some_and(|n| n >= 1),
            "Missing deck (1-based)"
        );
        let i = deck.unwrap_or(1) - 1;
        Ok((kind, arg, i))
    }

    pub(super) fn agent_wait(&self, v: &Value, shared: &Shared) -> Result<(Value, String)> {
        let timeout = v["timeout_ms"].as_u64().unwrap_or(10_000);
        ensure!(timeout <= 60_000, "timeout_ms is at most 60000");
        let (kind, arg, i) = Self::wait_condition(v)?;
        let start = Instant::now();
        loop {
            let (frame, board, plan) = {
                let mode = self.mode.lock();
                let live = mode.session()?.live.lock();
                (live.mix.frame, live.mix.board, live.mix.forecast().2)
            };
            let d = *board.decks.get(i).context("Unknown deck")?;
            let clock = musical(&d, &self.phrase_lines.lock()[i]);
            let met = match kind {
                // A load just accepted is in the plan before it is on the
                // deck: the track it replaces must not count as ready.
                "deck_ready" => d.ready() && (plan.decks[i].id, plan.decks[i].rev) == (d.id, d.rev),
                "deck_at" => Self::deck_reached(arg, &clock, &d)?,
                "stems_ready" => {
                    let s = &self.stems.view(&board)["decks"][i];
                    s["ready"].as_array().is_some_and(|r| !r.is_empty()) && s["preparing"] == false
                }
                _ => arg.as_u64().is_some_and(|n| frame >= n),
            };
            let waited = start.elapsed().as_millis() as u64;
            if met || waited >= timeout || shared.stop.load(Ordering::Acquire) {
                return Ok((
                    json!({
                        "met": met,
                        "waited_ms": waited,
                        "frame": frame,
                        "deck": {"deck": i + 1, "ready": d.ready(), "playing": d.playing, "seconds": d.pos / HZ, "clock": clock},
                    }),
                    format!("{kind} {}", if met { "met" } else { "timeout" }),
                ));
            }
            thread::sleep(Duration::from_millis(20));
        }
    }
}
