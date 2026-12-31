//! Requests to play. A name is only a label and every join is a new person, so
//! the clock knows an asker by a handle their app makes for this owner's rooms.
use super::*;

pub(super) const COOLDOWN: u64 = 60 * RATE as u64;
/// Waiting at once.
pub(super) const MAX_ASKS: usize = 8;
const MAX_NEVERS: usize = 200;
const DECLINED: &str = "The host can’t take requests right now";

#[derive(Default)]
pub(super) struct Asking {
    /// What the handles are made for. The owner's desk brings its own.
    scope: Id,
    nevers: Vec<Never>,
    handles: HashMap<Actor, Id>,
    /// Asked for a handle: to put them in the queue, or on the owner's list.
    wanted: HashMap<Actor, Wanted>,
    /// Refused for good before their handle came.
    refused: HashSet<Actor>,
    /// Someone refused for good. They wait like anyone, until then.
    quiet: Vec<(Actor, u64)>,
    /// How often an app asked in vain, and when it may ask again.
    tries: HashMap<Id, (u64, u64)>,
}
#[derive(Clone, Copy)]
enum Wanted {
    Ask,
    Never,
}

impl Clock {
    fn hosts(&self, who: Actor) -> bool {
        match self.access(who) {
            Access::Owner | Access::Moderator => true,
            Access::Member => self.turn.timing.leader == Some(who),
            Access::Listener => false,
        }
    }

    #[cfg(test)]
    pub(super) fn known(&mut self, who: Actor, id: Id) {
        self.asking.handles.insert(who, id);
    }

    /// Their app answers without them. See `Msg::AskAs`.
    fn want(&mut self, who: Actor, what: Wanted) {
        if self.asking.scope == Id::default() {
            self.asking.scope = Id(random());
        }
        self.asking.wanted.insert(who, what);
        self.participants[&who].send(&Msg::AskAs(self.asking.scope));
    }

    pub(super) fn handle(&mut self, who: Actor, id: Id) -> Result<()> {
        // One per person, and only when the clock asked for it.
        let Some(what) = self.asking.wanted.remove(&who) else {
            return Ok(());
        };
        self.asking.handles.insert(who, id);
        match what {
            Wanted::Ask => self.ask(who, id),
            Wanted::Never => {
                self.never(who, id);
                Ok(())
            }
        }
    }

    pub(super) fn request_to_play(&mut self, who: Actor, access: Access) -> Result<()> {
        ensure!(access == Access::Listener, "You can already play");
        ensure!(
            !self.participants[&who].person.name.is_empty(),
            "Add a name to ask to play"
        );
        ensure!(
            self.settings.requests,
            "Requests to play are off in this room"
        );
        match self.asking.handles.get(&who) {
            Some(&id) => self.ask(who, id),
            None => {
                // A refusal can still be waiting for the same answer.
                if !self.asking.wanted.contains_key(&who) {
                    self.want(who, Wanted::Ask);
                }
                Ok(())
            }
        }
    }

    fn ask(&mut self, who: Actor, id: Id) -> Result<()> {
        let mut waiting = self
            .asks
            .iter()
            .chain(self.asking.quiet.iter().map(|q| &q.0));
        ensure!(
            !waiting.any(|a| self.asking.handles.get(a) == Some(&id)),
            "Your request is waiting for the host"
        );
        ensure!(
            self.asking.tries.get(&id).is_none_or(|t| t.1 <= self.now),
            "Please wait before asking again"
        );
        ensure!(
            self.asks.len() < MAX_ASKS,
            "The host has several requests already. Try again later"
        );
        if self.asking.refused.contains(&who) || self.asking.nevers.iter().any(|n| n.id == id) {
            // The same as a host who says no: a short wait, then the answer.
            let [spread] = random::<1>();
            let wait = (6 + u64::from(spread % 12)) * u64::from(RATE);
            self.asking.quiet.push((who, self.now + wait));
            let text = self.name(who) + " asks to play.";
            self.participants[&who].send(&Msg::Update(text));
            self.roster_changed = true;
        } else if self.settings.auto_approve {
            self.accept_listener(who);
        } else {
            self.asks.push(who);
            self.about(who, "{} asks to play.");
        }
        Ok(())
    }

    /// Asked in vain. Each time the next wait is a minute longer, up to 15.
    fn asked(&mut self, who: Actor) {
        self.asks.retain(|a| *a != who);
        self.asking.quiet.retain(|q| q.0 != who);
        if let Some(&id) = self.asking.handles.get(&who) {
            let now = self.now;
            self.asking.tries.retain(|_, t| t.1 + 15 * COOLDOWN > now);
            let (count, until) = self.asking.tries.entry(id).or_default();
            *count += 1;
            *until = now + COOLDOWN * (*count).min(15);
        }
        self.roster_changed = true;
    }

    pub(super) fn withdraw(&mut self, who: Actor) {
        if self.waits_to_play(who) {
            self.asked(who);
        }
    }

    fn waits_to_play(&self, who: Actor) -> bool {
        self.asks.contains(&who) || self.asking.quiet.iter().any(|q| q.0 == who)
    }

    pub(super) fn answer(
        &mut self,
        who: Actor,
        target: Actor,
        accept: bool,
        never: bool,
    ) -> Result<()> {
        ensure!(
            self.hosts(who),
            "Only the owner, a moderator or the leader can answer"
        );
        ensure!(!(accept && never), "Choose one answer");
        if never {
            ensure!(
                self.access(target) == Access::Listener && self.participants.contains_key(&target),
                "Choose a listener"
            );
        } else {
            ensure!(self.asks.contains(&target), "Already answered");
        }
        if accept {
            self.accept_listener(target);
            return Ok(());
        }
        if self.asks.contains(&target) {
            self.asked(target);
            self.notice(target, DECLINED);
        }
        if never {
            self.asking.refused.insert(target);
            match self.asking.handles.get(&target) {
                Some(&id) => self.never(target, id),
                None => self.want(target, Wanted::Never),
            }
        }
        Ok(())
    }

    /// They play now.
    pub(super) fn answered(&mut self, who: Actor) {
        self.asks.retain(|a| *a != who);
        self.asking.quiet.retain(|q| q.0 != who);
        self.asking.refused.remove(&who);
        if let Some(id) = self.asking.handles.get(&who) {
            self.asking.tries.remove(id);
        }
    }

    fn never(&mut self, who: Actor, id: Id) {
        if self.asking.nevers.iter().any(|n| n.id == id) {
            return;
        }
        if self.asking.nevers.len() == MAX_NEVERS {
            self.asking.nevers.remove(0);
        }
        self.asking.nevers.push(Never {
            id,
            name: self.participants[&who].person.name.clone(),
            at_ms: visits::at_ms(),
        });
        self.tell_owner();
    }

    /// Only the owner's desk keeps the list.
    fn tell_owner(&self) {
        let owner = |p: &&Peer| p.person.access == Access::Owner && p.person.connected;
        if let Some(p) = self.participants.values().find(owner) {
            p.send(&Msg::Nevers(Nevers {
                scope: self.asking.scope,
                people: self.asking.nevers.clone(),
            }));
        }
    }

    /// The owner's own list, from their computer.
    pub(super) fn bring_nevers(&mut self, who: Actor, list: Nevers) -> Result<()> {
        ensure!(
            self.access(who) == Access::Owner,
            "Only the owner can bring a list"
        );
        ensure!(
            list.scope != Id::default() && list.people.len() <= MAX_NEVERS,
            "Invalid list"
        );
        let a = &mut self.asking;
        if a.scope != list.scope {
            // Handles for another owner say nothing here.
            a.handles.clear();
            a.tries.clear();
            a.nevers.clear();
            a.scope = list.scope;
        }
        for mut n in list.people {
            n.name = label(&n.name, 28);
            if a.nevers.len() < MAX_NEVERS && a.nevers.iter().all(|old| old.id != n.id) {
                a.nevers.push(n);
            }
        }
        // Whoever was on the way gets the new question.
        for (who, what) in std::mem::take(&mut self.asking.wanted) {
            if self.participants.contains_key(&who) {
                self.want(who, what);
            }
        }
        self.tell_owner();
        Ok(())
    }

    pub(super) fn forgive(&mut self, who: Actor, id: Id) -> Result<()> {
        ensure!(
            self.access(who) == Access::Owner,
            "Only the owner can change this"
        );
        let a = &mut self.asking;
        a.nevers.retain(|n| n.id != id);
        a.tries.remove(&id);
        a.refused.retain(|p| a.handles.get(p) != Some(&id));
        self.tell_owner();
        Ok(())
    }

    /// Answer those who only seem to wait.
    pub(super) fn answer_quietly(&mut self) {
        while let Some(&(who, _)) = self.asking.quiet.iter().find(|q| q.1 <= self.now) {
            self.asked(who);
            self.notice(who, DECLINED);
        }
    }

    pub(super) fn stop_asking(&mut self) {
        self.asks.clear();
        self.asking.quiet.clear();
        self.asking.wanted.retain(|_, w| matches!(w, Wanted::Never));
    }

    pub(super) fn asker_left(&mut self, who: Actor) {
        self.withdraw(who);
        self.asking.handles.remove(&who);
        self.asking.wanted.remove(&who);
        self.asking.refused.remove(&who);
    }

    /// Their own request is in the list that only they get.
    pub(super) fn quiet_rosters(&self, roster: &mut Msg) -> HashMap<Actor, socket::Packet> {
        let mut own = HashMap::new();
        for &(who, _) in &self.asking.quiet {
            if let Msg::Roster { requests, .. } = &mut *roster {
                requests.push(who);
            }
            if let Ok(data) = socket::pack(roster) {
                own.insert(who, data);
            }
            if let Msg::Roster { requests, .. } = &mut *roster {
                requests.pop();
            }
        }
        own
    }
}

#[cfg(test)]
#[path = "asking_tests.rs"]
mod tests;
