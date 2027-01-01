//! Match the two socket lanes before checking admission and attaching a desk.
use super::*;
impl Clock {
    pub(super) fn connect(
        &mut self,
        pair: u64,
        cookie: Cookie,
        admission: Cookie,
        name: String,
        port: Port,
    ) {
        let Some(guest) = self.paired(pair, cookie, admission, name, port) else {
            return;
        };
        let returning = self.identities.contains_key(&cookie);
        if self.turn.standby.is_some() && !returning {
            return;
        }
        let relay_admission = guest.ports.control.as_ref().unwrap().relay_admission;
        let previous = relay_admission.is_some_and(|t| t != self.members.admission);
        let listener = guest.listener;
        let reason = self.deny(cookie, admission, listener).or_else(|| {
            if previous && !self.previous_listener(&guest, relay_admission) {
                return Some(Exit::Expired);
            }
            if listener && !returning {
                self.listener_limit()
            } else {
                None
            }
        });
        if let Some(reason) = reason {
            crate::log(format!("room: a guest was turned away ({reason:?})"));
            self.members.finish(guest.ports, reason);
            return;
        }
        self.attach_guest(pair, guest, previous);
    }

    fn paired(
        &mut self,
        pair: u64,
        cookie: Cookie,
        admission: Cookie,
        name: String,
        port: Port,
    ) -> Option<Pending> {
        if self.links.contains_key(&pair) {
            return None;
        }
        let pending = self.pending.entry(pair).or_insert_with(|| Pending {
            listener: port.listener,
            cookie,
            admission,
            name: label(&name, 28),
            ports: Channel::default(),
            since: Instant::now(),
        });
        if pending.cookie != cookie
            || pending.admission != admission
            || pending.listener != port.listener
        {
            return None;
        }
        if port.bulk {
            pending.ports.bulk = Some(port)
        } else {
            pending.ports.control = Some(port)
        }
        if pending.ports.control.is_none() || pending.ports.bulk.is_none() {
            return None;
        }
        let guest = self.pending.remove(&pair)?;
        let a = guest.ports.control.as_ref()?;
        let b = guest.ports.bulk.as_ref()?;
        if a.peer != b.peer || a.profile != b.profile || a.relay_admission != b.relay_admission {
            return None;
        }
        Some(guest)
    }

    fn previous_listener(&self, guest: &Pending, relay_admission: Option<Cookie>) -> bool {
        // The former address can only reconnect an existing listener who
        // held its code and missed the replacement during a brief outage.
        guest.listener
            && relay_admission == Some(guest.admission)
            && self
                .members
                .previous
                .is_some_and(|(ticket, until)| ticket == guest.admission && Instant::now() < until)
            && self
                .identities
                .get(&guest.cookie)
                .and_then(|who| self.participants.get(who))
                .is_some_and(|p| p.coded)
    }
    fn listener_limit(&self) -> Option<Exit> {
        let listeners = self
            .participants
            .values()
            .filter(|p| p.person.access == Access::Listener && p.person.connected)
            .count();
        let djs = self
            .participants
            .values()
            .any(|p| p.person.access != Access::Listener);
        // A listener never opens or owns a room.
        if !djs {
            Some(Exit::Expired)
        } else {
            (listeners >= MAX_LISTENERS).then_some(Exit::Full)
        }
    }

    fn guest_role(first: bool, fresh: bool, listener: bool, prior: Access) -> Access {
        if first {
            Access::Owner
        } else if fresh && listener {
            Access::Listener
        } else {
            prior
        }
    }

    fn attach_guest(&mut self, pair: u64, guest: Pending, previous: bool) {
        let Pending {
            cookie,
            admission,
            name,
            ports,
            listener,
            ..
        } = guest;
        let a = ports.control.as_ref().unwrap();
        let build = a.peer.clone();
        let profile = a.profile.clone();
        self.interrupt("The room changed. Try passing the clock again.");
        let who = *self.identities.entry(cookie).or_insert_with(|| {
            self.next += 1;
            Actor::Dj(self.next)
        });
        if let Some(old) = self.participants.get(&who).and_then(|m| m.pair) {
            self.disconnect(old, false)
        }
        let first = self.participants.is_empty();
        let fresh = !self.participants.contains_key(&who);
        let peer = self.participants.entry(who).or_default();
        peer.person = Person {
            build,
            profile,
            color: peer.person.color,
            role: who,
            access: Self::guest_role(first, fresh, listener, peer.person.access),
            name,
            connected: true,
            ..Default::default()
        };
        // An accepted listener's web page comes back as a desk with no audio.
        let listens = peer.person.access == Access::Listener;
        if std::mem::replace(&mut peer.listens, listens) && !listens {
            peer.has.clear();
            peer.waves.clear();
        }
        peer.left = None;
        peer.rtt_usual = None;
        peer.pace = Default::default();
        peer.since = self.now;
        peer.before = peer.receiving.total;
        peer.ports = ports;
        peer.mark_revision = 0;
        peer.pair = Some(pair);
        peer.coded = listener && (previous || admission == self.members.admission);
        self.links.insert(pair, who);
        if self.turn.standby.is_none() {
            self.visits.arrived(&peer.person, fresh);
        }
        let skip = peer.ports.control.as_ref().is_some_and(|p| p.skip);
        crate::log(format!(
            "room: {who:?} {} as {:?}{}",
            if fresh { "joined" } else { "rejoined" },
            peer.person.access,
            if skip { ", at now" } else { "" }
        ));
        self.welcome_guest(
            who,
            first,
            previous || (admission != self.members.admission && !listener),
        );
    }
    fn welcome_guest(&mut self, who: Actor, first: bool, send_admission: bool) {
        let peer = self.participants.get_mut(&who).unwrap();
        if let Some(id) = self.turn.standby {
            peer.person.live = true;
            peer.send(&Msg::Bridge(Box::new(Bridge::Registered(id, who))));
            return;
        }
        if first {
            self.owner_claim = None;
            if !self.turn.timing.hosted {
                self.turn.timing.leader = Some(who);
            }
        }
        peer.send(&Msg::Welcome(
            who,
            self.cache.keys().copied().collect(),
            self.playout,
        ));
        // Never send the code to a listener from the public list.
        if send_admission {
            peer.send(&Msg::Admission(self.members.admission));
        }
        for slot in self.cache.values() {
            if let Some(spec) = &slot.spec {
                peer.send(&Msg::Prepare(spec.clone()))
            }
        }
        self.roster_changed = true;
        self.load_changed = true;
        self.dirty = true;
    }
}
