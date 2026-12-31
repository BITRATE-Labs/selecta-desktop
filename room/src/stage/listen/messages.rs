//! Control packets handled by the receive-only mixer.
use super::*;

impl Listener {
    pub(super) fn message(&mut self, msg: Msg, now: f64) -> Result<()> {
        match msg {
            Msg::Welcome(who, keys, playout) => {
                self.playout = playout;
                if who != self.role {
                    self.clips.clear();
                    self.specs.clear();
                }
                self.clips.retain(|k, _| keys.contains(k));
                self.specs.retain(|k, _| keys.contains(k));
                self.role = who;
                self.welcomed = true;
            }
            Msg::Live(_) if self.welcomed && !self.syncing => self.online = true,
            Msg::Roster {
                people,
                timing,
                settings,
                requests,
                ..
            } => {
                self.update_roster(people, settings, requests, timing.leader);
            }
            Msg::Progress { decks, .. } => self.decks = *decks,
            Msg::Ping(t) => self.send(&Msg::Pong(t), now)?,
            Msg::Pulse(t) => self.pulse(t, now)?,
            other => return self.playback_message(other, now),
        }
        Ok(())
    }

    fn update_roster(
        &mut self,
        people: Vec<Person>,
        settings: Settings,
        requests: Vec<Actor>,
        leader: Option<Actor>,
    ) {
        let rtt = people
            .iter()
            .find(|p| p.role == self.role)
            .map(|p| p.rtt_ms);
        self.people = people;
        if !settings.cursors_allowed() {
            self.pointers.clear();
        }
        self.settings = settings;
        self.requests = requests;
        self.leader = leader;
        if self.playout == Playout::Internet
            && let Some(ms) = rtt.filter(|ms| *ms > 0 || !self.route.remote())
        {
            let clock = self.live.clock.as_mut().unwrap();
            let target = self.playout.frames() - self.playout.transit(ms.into());
            clock.target = (3 * clock.target + target) / 4;
        }
    }

    fn pulse(&mut self, t: u64, now: f64) -> Result<()> {
        ensure!(t >= self.buffer_at, "Clock moved backwards");
        self.buffer_at = t;
        if !self.syncing {
            let clock = self.live.clock.as_mut().unwrap();
            if t > clock.through {
                clock.confirm(t, elapsed(now - self.last_pulse));
            }
        }
        self.last_pulse = now;
        Ok(())
    }

    fn playback_message(&mut self, msg: Msg, now: f64) -> Result<()> {
        match msg {
            Msg::Prepare(spec) => return self.prepare_track(spec, now),
            Msg::Forget(key) => {
                self.clips.remove(&key);
                self.live.mix.keep_samples(&[]);
                self.specs.remove(&key);
            }
            Msg::First(t) => {
                self.syncing = true;
                self.buffer_at = t;
                self.history.clear();
                self.spoken.clear();
                self.warm = None;
            }
            Msg::History(mut part) if self.syncing => self.history.append(&mut part),
            Msg::Spoken(mut part) if self.syncing => self.spoken.append(&mut part),
            Msg::CatchUp(t) if self.syncing => return self.catch_up(t),
            Msg::Voice(s) => return self.voice(s),
            Msg::Commit(m) => return self.commit(*m),
            other => return self.room_message(other, now),
        }
        Ok(())
    }

    fn room_message(&mut self, msg: Msg, now: f64) -> Result<()> {
        match msg {
            Msg::Notice(text) => {
                self.notice = text;
                self.notices += 1;
            }
            Msg::Update(_) => {}
            Msg::AskAs(scope) => {
                let id = roles::handle(scope);
                self.send(&Msg::Manage(Manage::Handle { id }), now)?;
            }
            // The code changed (a DJ was removed). A listener who joined
            // with the code follows the room to the new one.
            Msg::Admission(ticket) if self.coded => {
                let mut id = [0; 32];
                hex::decode_to_slice(edge::lookup(ticket), &mut id)?;
                self.route.room = Some(id);
                self.route.admission = ticket;
                self.route.key = edge::listen_key(ticket);
            }
            Msg::Ended(reason) => {
                self.ended = Some(reason);
                bail!("{}", reason.text());
            }
            // The clock sends listeners away before it moves. A DJ accepted
            // from the browser still holds no clock, so it rejoins.
            Msg::Bridge(_) => bail!("The room clock is moving. Reconnecting"),
            // As the desktop: ids count reactions seen on this computer.
            Msg::Reacted(role, kind) => Reacted::push(&mut self.reactions, role, kind, None),
            Msg::ReactedOn(role, kind, deck) => {
                Reacted::push(&mut self.reactions, role, kind, Some(deck))
            }
            Msg::Pointers(points) => self.display_pointers(points, now),
            // Deck offers, ballots and supplier traffic are for
            // DJs with a desk. A listener has nothing to do with them.
            _ => {}
        }
        Ok(())
    }

    fn prepare_track(&mut self, spec: Spec, now: f64) -> Result<()> {
        ensure!(
            (1..=MAX_FRAMES).contains(&spec.frames) && spec.peaks.len() <= 8192,
            "Invalid track overview"
        );
        let (key, id, frames) = (spec.key, spec.id, spec.frames);
        if self
            .clips
            .get(&key)
            .is_none_or(|c| c.id != id || c.frames() != frames)
        {
            let clip = Clip::paged(id, frames, spec.peaks.clone())?;
            self.clips.insert(key, Arc::new(clip));
        }
        self.specs.insert(key, spec);
        // "Send me this track" is the 64-bit desktop's usize::MAX - 1.
        // A wasm32 usize cannot hold it, so write that number directly.
        let mut want = serde_json::to_value(Msg::Have(key, 0, id))?;
        want["Have"][1] = (u64::MAX - 1).into();
        self.seal(CONTROL, &serde_json::to_vec(&want)?, now)
    }

    fn catch_up(&mut self, t: u64) -> Result<()> {
        let history = std::mem::take(&mut self.history);
        let mut w = rejoin::Warm::new(history, t);
        // A long set would take seconds to fetch and replay on the
        // audio thread.
        if !self.exact {
            w.skip(PREROLL, &self.clips)?;
        }
        self.spoken.drain(..).for_each(|s| w.mix.hear(s));
        self.warm = Some(w);
        Ok(())
    }

    fn voice(&mut self, s: Spoken) -> Result<()> {
        match &mut self.warm {
            Some(w) => w.mix.hear(s),
            None if self.syncing => self.spoken.push(s),
            None => {
                ensure!(s.at >= self.live.mix.frame, InterruptionKind::ControlOrder);
                self.live.hear(s)
            }
        }
        Ok(())
    }

    fn commit(&mut self, m: Move) -> Result<()> {
        let p = rejoin::prepare(&m, &self.clips);
        if self.syncing {
            p.validate()?;
            match &mut self.warm {
                Some(w) => w.history.push_back(m),
                None => self.history.push(m),
            }
        } else {
            let mix = &mut self.live.mix;
            ensure!(
                mix.accepted_sequence() + 1 == p.event.seq && p.event.at >= mix.frame,
                InterruptionKind::ControlOrder
            );
            rejoin::bind(mix, &p.event.board.sampler, &self.clips)?;
            mix.queue(p)?;
        }
        Ok(())
    }

    fn display_pointers(&mut self, points: Vec<(Actor, Pointer)>, now: f64) {
        if !self.settings.cursors_allowed() {
            return;
        }
        for (role, point) in points {
            if !point.valid()
                || !self.people.iter().any(|p| {
                    p.role == role && p.connected && p.live && p.access != Access::Listener
                })
            {
                continue;
            }
            if point.target == 0 {
                self.pointers.remove(&role);
            } else {
                self.pointers.insert(role, (point, now));
            }
        }
    }
}
