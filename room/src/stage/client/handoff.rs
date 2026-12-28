use super::*;

#[derive(Default)]
pub(super) struct Transfer {
    pub mirror: VecDeque<Move>,
    pub spoken: VecDeque<Spoken>,
    id: Option<Epoch>,
    host: Option<clock::Standby>,
    next: Option<Next>,
    pub barrier: bool,
}
pub(super) struct Next {
    pub route: Route,
    pub cookie: Cookie,
    pub link: SessionLink,
    pub net: Receiver<Input>,
}
pub(super) enum PreparedLink {
    Host(clock::Standby),
    Connected(Box<Next>),
}
impl Transfer {
    fn reset(&mut self) {
        self.id = None;
        self.host = None;
        self.next = None;
        self.barrier = false;
    }
    pub(super) fn prune(&mut self, seq: u64) {
        while self.mirror.front().is_some_and(|m| m.event.seq < seq) {
            self.mirror.pop_front();
        }
        let first = self.mirror.front().map_or(0, |m| m.event.at);
        clock::prune(&mut self.spoken, first);
    }
}

fn send(link: &SessionLink, m: Bridge) -> Result<()> {
    link.control.send(&Msg::Bridge(Box::new(m)))
}
impl Client {
    pub(super) fn transfer_id(&self) -> Option<Epoch> {
        self.transfer.id
    }
    fn worker(
        &mut self,
        id: Epoch,
        job: impl FnOnce() -> Result<PreparedLink> + Send + 'static,
    ) -> Result<()> {
        self.transfer.id = Some(id);
        let done = self.done.clone();
        thread::Builder::new()
            .name("clock-handoff".into())
            .spawn(move || {
                let _ = done.send(Done::Handoff(id, job()));
            })?;
        Ok(())
    }
    pub(super) fn staged(
        &mut self,
        link: &SessionLink,
        id: Epoch,
        result: Result<PreparedLink>,
    ) -> Result<()> {
        if self.transfer.id != Some(id) {
            return Ok(());
        }
        match result {
            Ok(PreparedLink::Host(host)) => {
                send(link, Bridge::Listening(id, host.invite.clone()))?;
                self.transfer.host = Some(host);
            }
            Ok(PreparedLink::Connected(next)) => {
                self.transfer.next = Some(*next);
                send(link, Bridge::Ready(id))?
            }
            Err(_) => {
                self.transfer.reset();
                send(link, Bridge::Failed(id))?
            }
        }
        Ok(())
    }
    pub(super) fn cross(
        &mut self,
        link: &mut SessionLink,
        net: &mut Receiver<Input>,
        event: Bridge,
    ) -> Result<()> {
        match event {
            Bridge::Prepare(seed) => self.prepare_clock(link, seed),
            Bridge::Connect(id, code, cookie) => self.connect_clock(id, &code, cookie),
            Bridge::Barrier(id) => self.drain_clock(link, id),
            Bridge::Cut { id, at, seq, state } => self.switch_clock(link, net, id, at, seq, state),
            Bridge::Abort(id) if self.transfer.id == Some(id) => {
                self.transfer.reset();
                Ok(())
            }
            _ => Ok(()),
        }
    }

    fn prepare_clock(&mut self, link: &SessionLink, seed: bridge::Seed) -> Result<()> {
        if self.polled {
            // A web page has no listening socket, and closing its tab
            // would end the room. The clock stays where it is.
            self.transfer.id = Some(seed.ticket);
            return self.staged(
                link,
                seed.ticket,
                Err(anyhow!("Keeping time needs Selecta for Windows")),
            );
        }
        let ip = link.control.local;
        let coded = self.route.coded;
        if ip.is_loopback() && std::mem::take(&mut self.unreachable_first_clock) {
            let invite = Relay::bind(ip, 0)?.with_playout(seed.play).invite();
            // The rehearsal listener is already closed. The old clock
            // must continue even as real peer connection attempts fail.
            send(link, Bridge::Listening(seed.ticket, invite))?;
            return Ok(());
        }
        let clips = self.clips.clone();
        let specs = self.specs.clone();
        self.worker(seed.ticket, move || {
            clock::standby(ip, coded, seed, clips, specs).map(PreparedLink::Host)
        })
    }

    fn connect_clock(&mut self, id: Epoch, code: &str, cookie: Cookie) -> Result<()> {
        let route = Route::parse(code)?;
        ensure!(
            route.remote() == self.route.coded && (route.remote() || !route.coded),
            "Room type changed during handoff"
        );
        if self.polled {
            // The caller opens the sockets and answers `staged`.
            self.transfer.id = Some(id);
            self.dialing = Some((id, route, cookie));
            return Ok(());
        }
        let route = self
            .transfer
            .host
            .as_ref()
            .and_then(|h| h.local)
            .unwrap_or(route);
        let name = self.name.clone();
        let profile = self.profile.clone();
        let role = self.role;
        let delay = self.delay;
        self.worker(id,move||{
            let (tx,net)=bounded(1024);
            let (pair,control,bulk)=socket::dial(route,cookie,&name,profile.as_ref(),tx,delay)?;
            let link=SessionLink{pair,control,bulk};
            let Input::Json(n,m)=net.recv_timeout(Duration::from_secs(4))? else {
                bail!("Clock unavailable")
            };
            ensure!(
                n==pair && matches!(*m,Msg::Bridge(b) if matches!(*b,Bridge::Registered(t,r) if t==id && r==role)),
                "Unconfirmed DJ on the next clock"
            );
            Ok(PreparedLink::Connected(Box::new(Next{route,cookie,link,net})))
        })
    }

    fn drain_clock(&mut self, link: &SessionLink, id: Epoch) -> Result<()> {
        let ok = self.transfer.id == Some(id)
            && self
                .transfer
                .next
                .as_ref()
                .is_some_and(|p| p.net.is_empty());
        if ok {
            // The old clock still applies what is sent before Drained,
            // so a held fader move is not lost across the handoff.
            self.settle(link, true);
            self.transfer.barrier = true;
            send(link, Bridge::Drained(id))
        } else {
            send(link, Bridge::Failed(id))
        }
    }

    fn switch_clock(
        &mut self,
        link: &mut SessionLink,
        net: &mut Receiver<Input>,
        id: Epoch,
        at: u64,
        seq: u64,
        state: Option<Box<bridge::State>>,
    ) -> Result<()> {
        let now = self.now();
        let hand = &mut self.transfer;
        ensure!(
            hand.id == Some(id) && hand.barrier && at >= self.buffer_at,
            "Out of order handoff"
        );
        let next = hand.next.take().context("The next clock is unavailable")?;
        ensure!(
            hand.mirror.back().map_or(0, |m| m.event.seq) == seq,
            "Missing a deck move"
        );
        if let Some(state) = state {
            hand.activate(state, self.role, at, seq)?;
        }
        // A planned switch keeps the same mixer, recorder, DSP,
        // headphone controls, queue, and next sample. No reconnect.
        {
            let mut live = self.live.lock();
            let clock = live.clock.as_mut().unwrap();
            clock.through = at;
            clock.target =
                self.playout.frames() - self.playout.transit(next.link.control.handshake_ms);
        }
        self.buffer_at = at;
        self.last_pulse = now;
        self.route = next.route;
        self.cookie = next.cookie;
        self.studio_sent = Default::default();
        *link = next.link;
        *net = next.net;
        self.retain_room_audio();
        self.describe_clock(link);
        self.resend_own();
        // A file can finish while the next clock is being prepared.
        for (&key, clip) in &self.sources {
            if clip.remote() && !self.streams.contains_key(&key) {
                link.control.bytes(have_all(key, true, clip.id)?.into())?;
            }
        }
        Ok(())
    }

    fn retain_room_audio(&mut self) {
        self.approved.clear();
        *self.library_mail.lock() = LibraryMail::default();
        self.sample_offers.clear();
        let slots = self
            .transfer
            .mirror
            .back()
            .map_or([None; DECKS], |m| m.slots);
        let pads = self.status.lock().group.as_ref().unwrap().samples.clone();
        let keep = |k: &Key| slots.contains(&Some(*k)) || pads.iter().any(|s| s.key == *k);
        self.specs.retain(|k, _| keep(k));
        self.clips.retain(|k, _| keep(k));
        self.sources.retain(|k, _| keep(k));
        self.streams.retain(|k, _| keep(k));
        self.streams.values_mut().for_each(supply::Stream::reset);
        self.authorized.retain(|k, _| keep(k));
        self.fetched.retain(|k, _| keep(k));
    }

    fn describe_clock(&mut self, link: &SessionLink) {
        let mut status = self.status.lock();
        status.invite = self.route.invite();
        let g = status.group.as_mut().unwrap();
        g.clock = self.route.display();
        g.network = link.control.peer.network;
        g.transfers.clear();
        g.clips
            .retain(|id, _| self.specs.values().any(|s| s.id == *id));
        self.transfer.reset();
    }
}

impl Transfer {
    fn activate(
        &mut self,
        state: Box<bridge::State>,
        role: Actor,
        at: u64,
        seq: u64,
    ) -> Result<()> {
        ensure!(
            state.at == at && state.seq == seq && state.leader == role,
            "Unexpected clock assignment"
        );
        self.prune(state.first_seq);
        self.host
            .take()
            .context("The replacement clock isn’t ready")?
            .commit
            .try_send((state, (self.mirror.clone(), self.spoken.clone())))
            .map_err(|_| anyhow!("Clock activation failed"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // A fader sweep's last position is held when the handoff barrier
    // arrives. It is sent before Drained, while the old clock still applies it.
    #[test]
    fn a_held_move_is_sent_before_the_barrier_drains() -> Result<()> {
        let (mut c, mut link, sent) = super::super::tests::guest()?;
        let (control, _) = Port::queued(false, Build::default(), 0)?;
        let (bulk, _) = Port::queued(true, Build::default(), 0)?;
        let (_tx, next) = bounded(1);
        c.transfer.id = Some(5);
        c.transfer.next = Some(Next {
            route: c.route,
            cookie: [0; 16],
            link: SessionLink {
                pair: 2,
                control,
                bulk,
            },
            net: next,
        });
        c.status.lock().online = true;
        let cross = |v: f64| Local::Change(Box::new(Change::new(0, Op::Cross, v)), Delivery::Once);
        c.local(&link, cross(0.5));
        let mut left: Vec<_> = sent.try_iter().collect();
        c.given = 10.;
        c.local(&link, cross(0.9));
        let (_tx, mut net) = bounded(1);
        c.cross(&mut link, &mut net, Bridge::Barrier(5))?;
        c.given = 100.;
        c.settle(&link, false);
        let mut out = vec![];
        left.extend(sent.try_iter());
        for b in left {
            match serde_json::from_slice(&b)? {
                Msg::Action { m, .. } => out.push(format!("{:?} {}", m.op, m.value)),
                Msg::Bridge(b) => out.push(format!("{b:?}")),
                _ => {}
            }
        }
        assert_eq!(out, ["Cross 0.5", "Cross 0.9", "Drained(5)"]);
        Ok(())
    }
}
