//! Validate a complete batch, apply it in order and return the planned values.
use super::*;

enum Plan {
    Change(Box<Change>),
    Named(Value, Option<String>),
}

fn named_target(cmd: &str, a: &Value) -> Option<String> {
    let side = a["side"].as_u64().map(|s| s as usize);
    match (cmd, a["op"].as_str(), side) {
        ("phones", Some("cue"), Some(i)) if i < 26 => {
            Some(format!("{}.cue", (b'a' + i as u8) as char))
        }
        ("phones", Some("master"), _) => Some("mix.mastercue".into()),
        ("phones", Some("blend"), _) => Some("mix.blend".into()),
        ("midi_view", _, Some(i)) if i < 26 => {
            Some(format!("{}.quantize", (b'a' + i as u8) as char))
        }
        _ => None,
    }
}
fn check_playback(a: &Value, m: &Change, trial: &Board) -> Result<()> {
    if let Some(playing) = a["expected_playing"].as_bool() {
        ensure!(
            trial.decks[m.side].playing == playing,
            "Playback changed before the move"
        );
        if m.op == Op::AlignPoint {
            let point = m.align.context("Choose an alignment point")?;
            let leader = trial
                .decks
                .get(point.leader)
                .context("Choose a reference deck")?;
            let follower = &trial.decks[m.side];
            // Without this the DJ agreed to start against a playing deck.
            let rolling = a["expected_reference"].as_bool().unwrap_or(true);
            ensure!(
                leader.playing == rolling && (m.overview_snap.is_some() || leader.pos < point.at),
                "The deck or alignment point changed"
            );
            // Starting a deck is heard at these levels. Moving one that
            // already plays changes no level.
            if !follower.playing {
                let expected: [f32; 4] = field(a, "expected_mix")?;
                ensure!(
                    [leader.fader, leader.low, follower.fader, follower.low] == expected,
                    "A fader or bass level changed"
                );
            }
        }
    }
    Ok(())
}
fn kept(m: &Change, board: &Board) -> bool {
    m.op == Op::Unload && (board.decks[m.side].id, board.decks[m.side].rev) == (m.id, m.rev)
}

/// Whether this batch already asked the deck to stop.
fn paused(plans: &[Plan], results: &[Value], side: usize) -> bool {
    plans.iter().zip(results).any(|(plan, result)| {
        result["accepted"] == true
            && matches!(plan, Plan::Change(m) if m.side == side && matches!(m.op, Op::Pause | Op::ReturnCue))
    })
}

fn with_agent<T>(operation: impl FnOnce() -> T) -> T {
    struct Reset(bool);
    impl Drop for Reset {
        fn drop(&mut self) {
            ACTING.set(self.0);
        }
    }
    let _reset = Reset(ACTING.replace(true));
    operation()
}

fn check_revision(s: &Session, revision: u64) -> Result<()> {
    let solo = {
        let status = s.status.lock();
        status.role == Actor::Solo && status.group.is_none()
    };
    ensure!(
        solo && s.live.lock().schedule.status().revision == revision,
        "The live set changed"
    );
    Ok(())
}

impl Desk {
    /// Run one action as the UI would, marked as the agent's for the flash.
    pub(super) fn agent_act(self: &Arc<Self>, request: Value) -> Result<Value> {
        with_agent(|| {
            let computers = request["cmd"] == "computers";
            let marker_edit = request["cmd"] == "cues"
                && matches!(request["action"].as_str(), Some("put" | "note"));
            let mut answer = self.dispatch(request)?;
            // Undo belongs to the editor. Concurrent private notes can occur
            // in either state of a returned batch, even on a rename.
            if marker_edit {
                return Ok(Value::Null);
            }
            if let Some(catalog) = answer.get_mut("catalog").and_then(Value::as_object_mut) {
                catalog.remove("notes");
                catalog.remove("shelf");
            }
            // A pairing code is for the DJ's eyes only.
            if computers && let Some(offer) = answer["offer"].as_object_mut() {
                offer.remove("code");
            }
            Ok(answer)
        })
    }

    /// Keep the same mode lock as Stop until the command has been submitted.
    /// A batch can straddle a cancellation even after passing initial checks.
    pub(super) fn agent_change(
        self: &Arc<Self>,
        m: &Change,
        revision: Option<u64>,
    ) -> Result<Value> {
        let Some(revision) = revision else {
            return self.agent_act(json!({"cmd":"control","change":m}));
        };
        with_agent(|| {
            let mode = self.mode.lock();
            let session = mode.session()?;
            check_revision(session, revision)?;
            if m.op == Op::Play {
                self.pressed();
            }
            self.submit_control(session, *m, None)?;
            Ok(Value::Null)
        })
    }

    /// Named commands, loads and account changes never come from model arguments.
    /// Each move must still refer to exactly the deck the DJ approved.
    pub(in crate::desk) fn assistant_moves(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let actions = v["actions"].as_array().context("Choose a move")?;
        ensure!(
            (1..=ACTIONS).contains(&actions.len()),
            "Check the number of moves"
        );
        for a in actions {
            ensure!(
                a.get("cmd").is_none()
                    && field::<Id>(a, "id")? != Id::default()
                    && a["rev"].is_u64()
                    && a["expected_playing"].is_boolean()
                    && !a["hot_cue"].as_bool().unwrap_or(false)
                    && !a["mute_on_load"].as_bool().unwrap_or(false)
                    && matches!(
                        a["op"].as_str(),
                        Some(
                            "play"
                                | "pause"
                                | "return_cue"
                                | "seek"
                                | "sync"
                                | "align_point"
                                | "fader"
                                | "low"
                                | "mid"
                                | "high"
                                | "trim"
                                | "pitch"
                                | "reset_pitch"
                                | "unload"
                        )
                    ),
                "Unsupported assistant move"
            );
        }
        let plans = self.agent_plans(actions, Level::Play)?;
        // A live request can be waiting for access when the DJ takes over.
        // Stop invalidates its mixer revision, including between transitions.

        let revision = v
            .get("revision")
            .map(|v| v.as_u64().context("The live set changed"))
            .transpose()?;
        if let Some(revision) = revision {
            check_revision(self.mode.lock().session()?, revision)?;
        }
        self.apply_actions(&plans, None, revision).map(|(v, _)| v)
    }

    pub(super) fn agent_do(self: &Arc<Self>, v: &Value) -> Result<(Value, String)> {
        let actions = v["actions"]
            .as_array()
            .context("Send {\"actions\": [...]}")?;
        ensure!(!actions.is_empty(), "No actions");
        ensure!(
            actions.len() <= ACTIONS,
            "Too many actions: at most {ACTIONS} per request"
        );
        let tint = match v["tint"].as_str() {
            Some(t) => {
                ensure!(tint_ok(t), "tint must look like #rrggbb");
                Some(t)
            }
            None => None,
        };
        let level = self.agent.level();
        let plans = self.agent_plans(actions, level)?;
        self.apply_actions(&plans, tint, None)
    }
    // Parse and check everything first: refuse the whole request on a
    // refusal, a bad field or a change the engine would reject.
    fn agent_plans(&self, actions: &[Value], level: Level) -> Result<Vec<Plan>> {
        let (mut trial, role) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let role = s.status.lock().role;
            (s.planned(), role)
        };
        let mut plans = vec![];
        for (n, a) in actions.iter().enumerate() {
            let fail = |e: anyhow::Error| anyhow!("Action {}: {e:#}. Nothing was done.", n + 1);
            if let Some(cmd) = a["cmd"].as_str() {
                let request = named(cmd, a, level).map_err(fail)?;
                let target = named_target(cmd, a);
                plans.push(Plan::Named(request, target));
                continue;
            }
            plans.push(self.engine_plan(a, level, n, &mut trial, role)?);
        }
        Ok(plans)
    }

    fn engine_plan(
        &self,
        a: &Value,
        level: Level,
        n: usize,
        trial: &mut Board,
        role: Actor,
    ) -> Result<Plan> {
        let fail = |e: anyhow::Error| anyhow!("Action {}: {e:#}. Nothing was done.", n + 1);
        let mut m: Change = serde_json::from_value(a.clone())
            .map_err(|e| fail(anyhow!("not an engine change ({e})")))?;
        m.input = InputSource::Unknown;
        if let Some(why) = not_for_agents(m.op, level) {
            return Err(fail(anyhow!("{:?} {why}", m.op)));
        }
        ensure!(m.side < trial.decks.len(), "Action {}: unknown deck", n + 1);
        check_playback(a, &m, trial)?;
        if m.op != Op::Select && m.id == Id::default() {
            m = m.on(&trial.decks[m.side]);
        }
        if m.replaces_partner() && m.partner.is_none() {
            m = m.paired(&trial.decks[m.partner_side()]);
        }
        let mut probe = m;
        if m.op == Op::Select {
            probe.rev = trial.decks[m.side].rev + 1;
            if probe.marks.is_none() {
                probe.marks = Some(self.lib.lookup(m.id).map_err(fail)?.marks);
            }
        }
        trial.apply(role, probe).map_err(fail)?;
        Ok(Plan::Change(Box::new(m)))
    }

    fn accepted_sequence(&self) -> Result<u64> {
        let mode = self.mode.lock();
        let live = mode.session()?.live.lock();
        Ok(live.mix.accepted_sequence())
    }
    // Apply in order through the UI's own path; stop at the first failure.
    fn apply_actions(
        self: &Arc<Self>,
        plans: &[Plan],
        tint: Option<&str>,
        revision: Option<u64>,
    ) -> Result<(Value, String)> {
        let before = self.accepted_sequence()?;
        let mut results = vec![];
        let mut ops = vec![];
        let mut failed = false;
        let mut changed = 0;
        for plan in plans {
            if failed {
                results.push(json!({"accepted": false, "error": "Not attempted"}));
                continue;
            }
            let (outcome, target) = match plan {
                Plan::Change(m) => {
                    // A deck that plays is not ejected, and the pause before
                    // this reaches the plan later: from a room after its answer.
                    if m.op == Op::Unload && paused(plans, &results, m.side) {
                        self.wait_for_plan(Duration::from_secs(2), |b| !b.decks[m.side].playing)?;
                    }
                    ops.push(format!("{:?}", m.op));
                    (
                        self.agent_change(m, revision),
                        flash_target(m.op, m.side, m.value),
                    )
                }
                Plan::Named(r, t) => {
                    ops.push(r["cmd"].as_str().unwrap_or_default().to_owned());
                    (self.agent_act(r.clone()), t.clone())
                }
            };
            match outcome {
                Ok(answer) => {
                    self.agent.flash(target, tint);
                    changed += usize::from(matches!(plan, Plan::Change(_)));
                    results.push(json!({"accepted": true, "value": answer}));
                }
                Err(e) => {
                    failed = true;
                    results.push(json!({"accepted": false, "error": format!("{e:#}")}));
                }
            }
        }
        self.wait_for_actions(before + changed as u64, plans, &results)?;
        failed |= self.action_values(plans, &mut results)?;
        Ok((
            json!({"ok": !failed, "results": results}),
            format!("{} actions: {}", plans.len(), ops.join(", ")),
        ))
    }

    fn wait_for_actions(&self, expected: u64, plans: &[Plan], results: &[Value]) -> Result<()> {
        // The coordinator queues accepted changes on its own thread. Read
        // back once they are all in the plan (or after a second).
        let from = Instant::now();
        while self.accepted_sequence()? < expected && from.elapsed() < Duration::from_secs(1) {
            thread::sleep(Duration::from_millis(2));
        }
        // Other DJs' moves count in that number too, and the room clock has
        // the last word on an eject: wait for the deck itself.
        let left = Duration::from_secs(2).saturating_sub(from.elapsed());
        self.wait_for_plan(left, |board| {
            !plans.iter().zip(results).any(|(plan, result)| {
                result["accepted"] == true && matches!(plan, Plan::Change(m) if kept(m, board))
            })
        })
    }

    /// Until the plan is as expected, or the time is up.
    fn wait_for_plan(&self, time: Duration, done: impl Fn(&Board) -> bool) -> Result<()> {
        let from = Instant::now();
        while !done(&self.mode.lock().session()?.planned()) && from.elapsed() < time {
            thread::sleep(Duration::from_millis(5));
        }
        Ok(())
    }

    fn action_values(&self, plans: &[Plan], results: &mut [Value]) -> Result<bool> {
        let mut failed = false;
        let (board, phones) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let phones = s.live.lock().mix.phones;
            (s.planned(), phones)
        };
        let named_value = |r: &Value, result: &mut Value| match r["cmd"].as_str() {
            Some("phones") => json!(phones),
            Some("midi_view") => json!(self.pads.lock().quant),
            Some("dual") => json!(self.pads.lock().dual),
            // The feed address carries its token.
            Some("obs") => {
                let mut x = result["value"].take();
                if let Some(o) = x.as_object_mut() {
                    o.remove("url");
                }
                x
            }
            // Any other command answers for itself.
            _ => result["value"].take(),
        };
        for (plan, result) in plans.iter().zip(results) {
            if result["accepted"] != true {
                continue;
            }
            if let Plan::Change(m) = plan
                && kept(m, &board)
            {
                failed = true;
                *result = json!({"accepted": false, "error": "The room has not ejected this deck. Read /state before retrying"});
                continue;
            }
            result["value"] = match plan {
                Plan::Change(m) => readback(m, &board),
                Plan::Named(r, _) => named_value(r, result),
            };
        }
        Ok(failed)
    }

    pub(super) fn agent_load(self: &Arc<Self>, v: &Value) -> Result<(Value, String)> {
        let id: Id = field(v, "id")?;
        let (side, before) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let decks = s.planned().decks;
            let count = decks.len();
            let side = match v["deck"].as_u64() {
                Some(n) => {
                    ensure!(
                        n >= 1 && (n as usize) <= count,
                        "Choose a deck from 1 to {count}"
                    );
                    n as usize - 1
                }
                None => self.first_free_deck(s)?.0,
            };
            (side, decks[side].rev)
        };
        let mut m = Change::new(side, Op::Select, 0.);
        m.id = id;
        m.empty_only = v["deck"].is_null();
        self.agent_act(json!({"cmd": "control", "change": m}))?;
        // The selection is numbered and queued; it reaches the plan shortly.
        // The deck may already hold this track: only a new revision counts.
        let until = Instant::now() + Duration::from_secs(2);
        let d = loop {
            let d = self.mode.lock().session()?.planned().decks[side];
            if (d.id == id && d.rev != before) || Instant::now() > until {
                break d;
            }
            thread::sleep(Duration::from_millis(5));
        };
        ensure!(
            d.id == id && d.rev != before,
            "The deck changed before the track loaded"
        );
        self.agent.flash(
            flash_target(Op::Select, side, 0.),
            v["tint"].as_str().filter(|t| tint_ok(t)),
        );
        Ok((
            json!({"deck": side + 1, "rev": d.rev, "ready": d.ready()}),
            format!("deck {}", side + 1),
        ))
    }
}
