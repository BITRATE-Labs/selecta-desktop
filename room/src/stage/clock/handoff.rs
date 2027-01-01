//! Planned change of leader. The current clock carries the set while every
//! DJ opens a second connection. A barrier on the ordered control lane
//! drains old requests. Only the chosen peer gets the final clock state.
use super::*;
use crate::stage::bridge::{Edit, Seat, Seed, State};
use rejoin::Clips;

#[derive(Default)]
pub(super) struct Turn {
    pub timing: Leadership,
    pub standby: Option<Epoch>,
    pub finished: bool,
    expires: u64,
    plan: Option<Plan>,
}
struct Plan {
    seats: Vec<Seat>,
    edits: Vec<Edit>,
    tracks: [Option<Key>; DECKS],
    connected: HashSet<Actor>,
    listening: bool,
}
fn wire(m: Bridge) -> Msg {
    Msg::Bridge(Box::new(m))
}

impl Clock {
    pub(super) fn moving(&self) -> bool {
        self.turn.plan.is_some()
    }
    fn expire_handoff(&mut self) {
        if self.turn.timing.proposal.is_some() && self.now >= self.turn.expires {
            self.interrupt("Leadership handoff timed out");
        }
    }
    pub(super) fn progress_handoff(&mut self) {
        self.expire_handoff();
        // A cancel arriving just after the final acknowledgement must not
        // start the switch (and disconnect listeners) before it is handled.
        if self
            .turn
            .timing
            .proposal
            .is_some_and(|p| p.step == Step::Connecting)
            && self.turn.plan.is_none()
            && !self.backfilling()
        {
            // begin_move reports any problem to the room.
            let _ = self.begin_move();
        }
    }
    fn backfilling(&self) -> bool {
        // Listeners don't come along.
        self.participants
            .values()
            .any(|p| p.active() && p.person.access != Access::Listener && !p.backfill.is_empty())
    }
    pub(super) fn interrupt(&mut self, note: &str) {
        if let Some(proposal) = self.turn.timing.proposal.take() {
            self.turn.plan = None;
            self.broadcast(&wire(Bridge::Abort(proposal.id)), false);
            self.update(note)
        }
    }
    pub(super) fn lead(&mut self, who: Actor, cmd: Lead) -> Result<()> {
        ensure!(!self.turn.timing.hosted, "Selecta keeps time for this room");
        self.expire_handoff();
        ensure!(self.live(who), "Reconnect to the room first");
        let t = self.turn.timing;
        match cmd {
            Lead::Offer { target } => {
                ensure!(
                    t.leader == Some(who)
                        || (t.leader.is_none() && self.access(who) == Access::Owner),
                    "Only the current leader can pass the clock"
                );
                ensure!(
                    target != who && self.live(target) && self.access(target) != Access::Listener,
                    "Choose another connected DJ"
                );
                ensure!(
                    t.proposal.is_none(),
                    "There is already a handoff in progress"
                );
                self.offer_clock(who, target)?;
            }
            Lead::HostHere => {
                ensure!(
                    t.leader.is_none() && t.proposal.is_none(),
                    "The room already has a leader"
                );
                self.offer_clock(who, who)?;
                self.begin_move()?;
            }
            Lead::Accept { id } | Lead::Decline { id } | Lead::Cancel { id } => {
                let p = t
                    .proposal
                    .filter(|p| p.id == id)
                    .context("That handoff has ended")?;
                if matches!(cmd, Lead::Cancel { .. }) {
                    ensure!(
                        p.from == who || p.target == who,
                        "Only the DJs passing the clock can cancel"
                    );
                    self.interrupt("Handoff cancelled.");
                } else {
                    ensure!(
                        p.target == who && p.step == Step::Offered,
                        "This offer is no longer available"
                    );
                    if matches!(cmd, Lead::Accept { .. }) {
                        self.begin_move()?;
                    } else {
                        self.interrupt("Leadership declined")
                    }
                }
            }
        }
        Ok(())
    }
    fn offer_clock(&mut self, from: Actor, target: Actor) -> Result<()> {
        ensure!(self.members.poll.is_none(), "Finish the room vote first");
        ensure!(self.board.mic.is_none(), "Turn off the audience mic first");
        let id = u64::from_le_bytes(random()) & ((1 << 52) - 1);
        self.turn.timing.proposal = Some(Proposal {
            id,
            from,
            target,
            step: Step::Offered,
        });
        self.turn.expires = self.now + 45 * u64::from(RATE);
        self.roster_changed = true;
        Ok(())
    }
    fn begin_move(&mut self) -> Result<()> {
        // The new clock must be able to supply every played page. Keep the
        // old clock and its listeners until those pages are acknowledged.
        if self.backfilling() {
            self.turn.timing.proposal.as_mut().unwrap().step = Step::Connecting;
            self.turn.expires = self.now + 60 * u64::from(RATE);
            self.update("Waiting for earlier audio before passing the clock.");
            return Ok(());
        }
        let result = self.plan();
        if let Err(e) = &result {
            self.interrupt(&e.to_string());
        }
        result
    }
    fn plan(&mut self) -> Result<()> {
        // The next clock has a new code and an unlisted room. Listeners
        // return through the public list once the new leader lists it.
        let listeners: Vec<_> = self
            .participants
            .iter()
            .filter(|(_, p)| p.person.access == Access::Listener)
            .map(|(&a, p)| (a, p.pair))
            .collect();
        // Sending them away is part of this move, not a change that cancels it.
        let proposal = self.turn.timing.proposal.take();
        for (who, pair) in listeners {
            let p = self.participants.get_mut(&who).unwrap();
            self.members
                .finish(std::mem::take(&mut p.ports), Exit::Expired);
            match pair {
                Some(pair) => self.disconnect(pair, true),
                None => self.depart(who),
            }
        }
        self.turn.timing.proposal = proposal;
        self.settings.listing = None;
        self.clear_owner_permissions();
        ensure!(
            self.participants
                .values()
                .all(|p| p.person.live && p.person.connected),
            "Wait for all DJs to be in sync"
        );
        ensure!(self.members.poll.is_none(), "Wait for the vote to finish");
        let edits = self.describe_audio()?;
        let seats: Vec<_> = self
            .participants
            .values()
            .map(|p| Seat {
                token: random(),
                person: p.person.clone(),
                vote_after: p.vote_after,
            })
            .collect();
        let proposal = self.turn.timing.proposal.as_mut().unwrap();
        proposal.step = Step::Connecting;
        self.turn.expires = self.now + 12 * u64::from(RATE);
        let seed = Seed {
            ticket: proposal.id,
            samples: self.samples.clone(),
            play: self.playout,
            tracks: self.tracks,
            edits: edits.clone(),
            seats: seats.clone(),
        };
        self.participants[&proposal.target].send(&wire(Bridge::Prepare(seed)));
        self.turn.plan = Some(Plan {
            seats,
            edits,
            tracks: self.tracks,
            connected: HashSet::new(),
            listening: false,
        });
        self.roster_changed = true;
        Ok(())
    }
    pub(super) fn bridge(&mut self, who: Actor, event: Bridge) -> Result<()> {
        self.expire_handoff();
        let Some(p) = self.turn.timing.proposal else {
            return Ok(());
        };
        let Some(plan) = &mut self.turn.plan else {
            return Ok(());
        };
        match event {
            Bridge::Listening(id, invite) if id == p.id && who == p.target && !plan.listening => {
                let route = Route::parse(&invite)?;
                ensure!(
                    route.remote() == self.registration.is_some()
                        && (route.remote() || !route.coded),
                    "Unexpected room type"
                );
                ensure!(
                    self.participants[&who]
                        .ports
                        .control
                        .as_ref()
                        .is_some_and(|q| q.remote == *route.addr.ip()),
                    "Choose an address on the new leader’s computer"
                );
                plan.listening = true;
                for seat in &plan.seats {
                    self.participants[&seat.person.role].send(&wire(Bridge::Connect(
                        id,
                        invite.clone(),
                        seat.token,
                    )));
                }
            }
            Bridge::Ready(id) if id == p.id && p.step == Step::Connecting && plan.listening => {
                plan.connected.insert(who);
                if plan.connected.len() == plan.seats.len() {
                    plan.connected.clear();
                    self.turn.timing.proposal.as_mut().unwrap().step = Step::Switching;
                    self.turn.expires = self.now + u64::from(RATE);
                    self.roster_changed = true;
                    self.broadcast(&wire(Bridge::Barrier(id)), false)
                }
            }
            Bridge::Drained(id) if id == p.id && p.step == Step::Switching => {
                plan.connected.insert(who);
                if plan.connected.len() == plan.seats.len()
                    && let Err(e) = self.cut(p)
                {
                    self.interrupt(&e.to_string())
                }
            }
            Bridge::Failed(id) if id == p.id => {
                self.interrupt("Couldn’t connect everyone to the new leader")
            }
            _ => (),
        }
        Ok(())
    }
    fn cut(&mut self, p: Proposal) -> Result<()> {
        // All peers are behind the barrier now. Carry the timeline ahead
        // by the expected flight to the next leader, publishing queued
        // actions in that interval in order before handing over authority.
        let flight = self
            .playout
            .transit(self.participants[&p.target].person.rtt_ms.into());
        if flight > 0 {
            self.advance(self.now + flight)?;
        }
        let plan = self.turn.plan.as_ref().context("Clock switch cancelled")?;
        ensure!(
            self.tracks == plan.tracks && self.waits.iter().all(|w| self.now >= w.until),
            "The decks changed. Try again when ready."
        );
        let state = State {
            visits: self.visits.entries.clone(),
            chat: self.chat.clone(),
            split_decks: self.settings.split_decks.clone(),
            deck_limits: self.settings.deck_limits,
            open_control: self.settings.open_control,
            loaded_by: self.loaded_by.clone(),
            cue_maps: self.cue_maps.clone(),
            at: self.now,
            seq: self.seq,
            board: self.board,
            next_key: self.next_key,
            next: self.next,
            leader: p.target,
            generation: self.turn.timing.generation + 1,
            next_poll: self.members.next_poll,
            order: self.order,
            first_seq: self.journal.front().map_or(0, |m| m.event.seq),
            paired_bass: self.paired_bass.clone(),
            future: self
                .future
                .iter()
                .map(|(&(at, i), &(who, m))| (at, i, who, m))
                .collect(),
            tickets: self
                .participants
                .iter()
                .map(|(&a, p)| (a, p.ticket))
                .collect(),
            used: self.used_at_cut(&plan.edits)?,
        };
        let send = |state| {
            wire(Bridge::Cut {
                id: p.id,
                at: self.now,
                seq: self.seq,
                state,
            })
        };
        let done = socket::pack(&send(None))?;
        let leader = self.participants[&p.target]
            .ports
            .control
            .as_ref()
            .context("Leader disconnected")?;
        leader.send(&send(Some(Box::new(state))))?;
        // From this point the old clock can no longer publish pulses or actions.
        self.turn.finished = true;
        for (&who, peer) in &self.participants {
            if who != p.target {
                peer.ports.bytes(&done)
            }
        }
        Ok(())
    }
    pub(super) fn activate(&mut self, state: State, log: Log) -> Result<()> {
        let (mut log, spoken) = log;
        while log.front().is_some_and(|m| m.event.seq < state.first_seq) {
            log.pop_front();
        }
        ensure!(
            log.back().map_or(0, |m| m.event.seq) == state.seq
                && log.front().map_or(0, |m| m.event.seq) == state.first_seq,
            "Incomplete deck history"
        );
        self.journal = log;
        self.air.spoken = spoken;
        self.turn = Turn {
            timing: Leadership {
                hosted: false,
                leader: Some(state.leader),
                generation: state.generation,
                switched_at: Some(state.at),
                proposal: None,
            },
            ..Default::default()
        };
        self.now = state.at;
        // Everyone confirms their audio again to this clock.
        for p in self.participants.values_mut() {
            p.live_at = state.at;
        }
        self.last = state.at;
        self.last_ping = state.at;
        self.seq = state.seq;
        self.board = state.board;
        self.loaded_by = state.loaded_by;
        self.cue_maps = state.cue_maps;
        self.next = state.next;
        self.next_key = state.next_key;
        self.order = state.order;
        self.members.next_poll = state.next_poll;
        self.visits.entries = state.visits;
        self.chat = state.chat;
        self.settings.split_decks = state.split_decks;
        self.settings.deck_limits = state.deck_limits;
        self.settings.open_control = state.open_control;
        self.visits.changed = true;
        self.paired_bass = state.paired_bass;
        for (at, i, who, m) in state.future {
            self.future.insert((at, i), (who, m));
        }
        for (a, ticket) in state.tickets {
            let p = self.participants.get_mut(&a).context("Missing DJ")?;
            p.ticket = ticket;
        }
        self.retain_used(state.used)?;
        self.dirty = true;
        self.load_changed = true;
        self.roster_changed = true;
        self.broadcast(&Msg::Pulse(self.now), true);
        crate::log(format!("room: clock took over · {}", crate::version::APP));
        self.about(state.leader, "{} is leading. The room code changed.");
        Ok(())
    }
}

/// The moves, and the audience mic's last minutes.
type Log = (VecDeque<Move>, VecDeque<Spoken>);
pub(in crate::stage) struct Standby {
    pub local: Option<Route>,
    pub invite: String,
    pub commit: Sender<(Box<State>, Log)>,
}

// Nothing here touches the desktop. Each peer runs the same relay code.
// A staged listener has no control authority and knows only the new,
// single-use seat tokens. Ordinary joins wait until after the cut.
pub(in crate::stage) fn standby(
    ip: Ipv4Addr,
    coded: bool,
    seed: Seed,
    clips: Clips,
    specs: HashMap<Key, Spec>,
) -> Result<Standby> {
    crate::tag_clock();
    let relay = if coded {
        Relay::coded()?
    } else {
        Relay::bind(ip, 0)?
    }
    .with_playout(seed.play);
    let local = coded.then_some(relay.route);
    let invite = relay.invite();
    let mut clock = Clock::new();
    clock.turn.standby = Some(seed.ticket);
    clock.playout = seed.play;
    clock.tracks = seed.tracks;
    ensure!(
        seed.samples.len() <= 16
            && seed.samples.iter().all(|s| s.index < 16
                && s.cut.valid()
                && seed.edits.iter().any(|e| e.key == s.key
                    && e.card.id == s.cut.id()
                    && e.card.frames == s.cut.frames() as usize)),
        "Sampler changed during handoff"
    );
    clock.samples = seed.samples;
    clock.members.admission = relay.route.admission;
    for seat in seed.seats {
        let role = seat.person.role;
        let mut person = seat.person;
        person.live = false;
        person.connected = false;
        clock.identities.insert(seat.token, role);
        clock.participants.insert(
            role,
            Peer {
                person,
                vote_after: seat.vote_after,
                ..Default::default()
            },
        );
    }
    clock.inherit_audio(seed.edits, &clips, &specs)?;
    let (commit, go) = bounded::<(Box<State>, Log)>(1);
    let (tx, rx) = bounded(1024);
    let stop = Arc::new(AtomicBool::new(false));
    clock.registration = relay
        .edge
        .map(|listener| listener.listen(socket::relayed(tx.clone())))
        .transpose()?;
    socket::accept(relay.listener, relay.route, tx, stop.clone())?;
    let cancel = stop.clone();
    let run = move || -> Result<()> {
        let started = Instant::now();
        loop {
            ensure!(
                started.elapsed() < Duration::from_secs(15),
                "Clock switch timed out"
            );
            crossbeam_channel::select! {
                recv(rx)->item=> match item?{
                    pkt@Input::Open{..}=>clock.input(pkt),
                    Input::End(pair) if clock.links.contains_key(&pair)=>bail!("DJ left during handoff"),
                    _=>()
                },
                recv(go)->checkpoint=>{
                    let (state,log)=checkpoint?;
                    ensure!(clock.links.len()==clock.participants.len(),"Not all DJs reached this computer");
                    scheduler::playback();
                    clock.activate(*state,log)?;
                    return clock.serve(rx,Duration::from_secs(12));
                },
                default(Duration::from_millis(100))=>()
            }
        }
    };
    let spawn = thread::Builder::new()
        .name("peer-clock".into())
        .spawn(crate::tagged(move || {
            crate::log(match run() {
                Ok(()) => "room: clock closed".into(),
                Err(e) => format!("room: the clock on this computer stopped. {e:#}"),
            });
            stop.store(true, Ordering::Release);
        }));
    if let Err(err) = spawn {
        cancel.store(true, Ordering::Release);
        return Err(err.into());
    }
    Ok(Standby {
        invite,
        local,
        commit,
    })
}
