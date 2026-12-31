//! Membership decisions belong to the clock. A name is only a display label.
use super::*;
#[cfg(test)]
mod tests;

const VOTING: u64 = 45 * RATE as u64;
const COOLDOWN: u64 = 60 * RATE as u64;
const MAX_ASKS: usize = 8;
#[derive(Default)]
pub(super) struct Membership {
    pub admission: Cookie,
    pub previous: Option<(Cookie, Instant)>,
    blocked: HashSet<Cookie>,
    pub poll: Option<Poll>,
    pub next_poll: u64,
    pub retiring: Vec<(Instant, Channel)>,
}
pub(super) struct Poll {
    id: u64,
    target: Actor,
    ends: u64,
    votes: BTreeMap<Actor, Option<bool>>,
    needed: usize,
}
impl Membership {
    pub(super) fn finish(&mut self, ports: Channel, reason: Exit) {
        ports.send(&Msg::Ended(reason));
        // Allow the final message to leave both sockets without blocking
        // the mixer or continuing to distribute any deck data.
        self.retiring.push((Instant::now(), ports));
    }
}

impl Clock {
    pub(super) fn deny(&self, cookie: Cookie, admission: Cookie, listener: bool) -> Option<Exit> {
        if self.turn.timing.hosted
            && !self
                .participants
                .values()
                .any(|p| p.person.access != Access::Listener)
            && (listener || self.owner_claim != Some(cookie))
        {
            return Some(Exit::Expired);
        }
        if self.members.blocked.contains(&cookie) {
            Some(Exit::Removed)
        } else if !listener
            && self.members.admission != admission
            && !self.identities.contains_key(&cookie)
        {
            Some(Exit::Expired)
        } else {
            None
        }
    }
    pub(super) fn ballots(&self) {
        let Some(poll) = &self.members.poll else {
            return;
        };
        let yes = poll.votes.values().filter(|&&a| a == Some(true)).count();
        for (&who, p) in &self.participants {
            if p.person.connected {
                let answer = poll.votes.get(&who);
                p.send(&Msg::Ballot(Ballot {
                    id: poll.id,
                    target: poll.target,
                    needed: poll.needed,
                    yes,
                    seconds: poll.ends.saturating_sub(self.now).div_ceil(u64::from(RATE)),
                    eligible: answer.is_some(),
                    choice: answer.copied().flatten(),
                }))
            }
        }
    }
    pub(super) fn finish_poll(&mut self) {
        if self
            .members
            .poll
            .as_ref()
            .is_some_and(|v| self.now >= v.ends)
        {
            self.members.poll = None;
            self.update("Vote ended. No one was removed.");
        }
    }
    /// Tell everyone something about one person, and log it by role.
    pub(super) fn about(&mut self, who: Actor, text: &str) {
        self.named(who, &self.name(who), text)
    }
    fn named(&mut self, who: Actor, name: &str, text: &str) {
        crate::log(format!("room: {}", text.replace("{}", &format!("{who:?}"))));
        self.roster_changed = true;
        self.broadcast(&Msg::Update(text.replace("{}", name)), false)
    }
    pub(super) fn update(&mut self, text: &str) {
        crate::log(format!("room: {text}"));
        self.roster_changed = true;
        self.broadcast(&Msg::Update(text.to_owned()), false)
    }
    pub(super) fn name(&self, who: Actor) -> String {
        let name = self
            .participants
            .get(&who)
            .map_or("", |p| p.person.name.as_str());
        if !name.is_empty()
            && self
                .participants
                .values()
                .filter(|p| p.person.name == name)
                .count()
                == 1
        {
            name.to_owned()
        } else {
            String::from(who).replace("dj-", "DJ ")
        }
    }
    pub(super) fn access(&self, who: Actor) -> Access {
        self.participants
            .get(&who)
            .map_or(Access::Member, |p| p.person.access)
    }
    pub(super) fn live(&self, who: Actor) -> bool {
        self.participants
            .get(&who)
            .is_some_and(|p| p.person.live && p.person.connected)
    }
    pub(super) fn clear_owner_permissions(&mut self) {
        self.listener_name = None;
        self.settings.auto_approve = false;
        self.settings.deck_grants.clear();
    }
    fn owner(&mut self, who: Actor) {
        self.clear_owner_permissions();
        for (&id, p) in &mut self.participants {
            if id == who {
                p.person.access = Access::Owner
            } else if p.person.access == Access::Owner {
                p.person.access = Access::Member
            }
        }
        if self.members.poll.as_ref().is_some_and(|v| v.target == who) {
            self.members.poll = None;
        }
        self.about(who, "{} now owns this room.");
    }
    pub(super) fn successor(&mut self, departed: Actor, access: Access) {
        if access == Access::Owner {
            self.clear_owner_permissions();
        }
        if self
            .members
            .poll
            .as_ref()
            .is_some_and(|v| v.target == departed)
        {
            self.members.poll = None;
        }
        let next = self
            .participants
            .values()
            .map(|p| &p.person)
            .filter(|p| p.access != Access::Listener)
            .min_by_key(|p| (!p.live, !p.connected, p.access != Access::Moderator, p.role))
            .map(|p| p.role);
        if let Some(next) = next {
            if access == Access::Owner {
                self.owner(next);
            }
        } else if access != Access::Listener {
            // Dropped DJs remain participants for the reconnect window.
            // This is the final departure, even if listeners are still here.
            self.end_room();
        }
    }
    fn end_room(&mut self) {
        self.settings.listing = None;
        self.listener_name = None;
        if let Some(door) = self.registration.take() {
            door.list(None);
        }
        // Drain the terminal message through the same path as a handoff.
        self.broadcast(&Msg::Ended(Exit::Expired), false);
        self.turn.finished = true;
    }
    fn validate_deck_cues(points: &DeckCues, frames: usize) -> Result<()> {
        ensure!(
            points.saved.len() <= 128
                && points.saved.iter().all(|&(at, slot, end)| at < frames
                    && slot.is_none_or(|s| s < 8)
                    && end.is_none_or(|e| e <= frames && e > at)),
            "Invalid cue positions"
        );
        if let Some(at) = points.primary_drop {
            ensure!(
                points.phrases.as_ref().is_some_and(|rows| {
                    selecta_engine::phrases::primary_drop(rows, Some(at)) == Some(at)
                }),
                "Unknown primary drop"
            );
        }
        if let Some(rows) = &points.phrases {
            ensure!(
                rows.len() <= 1024 && rows.is_sorted_by_key(|p| p.at),
                "Invalid phrase snapshot"
            );
            for marker in rows {
                marker.validate(frames as u64)?;
            }
        }
        Ok(())
    }
    fn request_to_play(&mut self, who: Actor, access: Access) -> Result<()> {
        ensure!(access == Access::Listener, "You can already play");
        ensure!(
            !self.participants[&who].person.name.is_empty(),
            "Add a name to ask to play"
        );
        ensure!(
            self.settings.requests,
            "Requests to play are off in this room"
        );
        ensure!(
            !self.asks.contains(&who),
            "Your request is waiting for the host"
        );
        ensure!(
            self.cooldown.get(&who).is_none_or(|t| *t <= self.now),
            "Please wait a minute before asking again"
        );
        ensure!(
            self.asks.len() < MAX_ASKS,
            "The host has several requests already. Try again later"
        );
        if self.settings.auto_approve {
            self.accept_listener(who);
        } else {
            self.asks.push(who);
            self.about(who, "{} asks to play.");
        }
        Ok(())
    }

    pub(super) fn manage(&mut self, who: Actor, action: Manage) -> Result<()> {
        self.finish_poll();
        let access = self.access(who);
        ensure!(self.live(who), "Reconnect to the room first");
        match action {
            Manage::CloseRoom { generation } => {
                let timing = &self.turn.timing;
                ensure!(
                    matches!(who, Actor::Dj(_))
                        && access != Access::Listener
                        && (access == Access::Owner
                            || (!timing.hosted && timing.leader == Some(who))),
                    "Only the room owner or current leader can close the room"
                );
                ensure!(
                    timing.generation == generation && timing.proposal.is_none(),
                    "Leadership changed. Check the room and try again."
                );
                self.end_room();
            }
            Manage::Grant { target } | Manage::Revoke { target } | Manage::Transfer { target } => {
                ensure!(
                    access == Access::Owner,
                    "Only the owner can change room roles"
                );
                ensure!(
                    target != who && self.live(target) && self.access(target) != Access::Listener,
                    "Choose another connected DJ"
                );
                if matches!(action, Manage::Transfer { .. }) {
                    self.owner(target);
                    return Ok(());
                }
                let grant = matches!(action, Manage::Grant { .. });
                ensure!(
                    self.access(target)
                        == if grant {
                            Access::Member
                        } else {
                            Access::Moderator
                        },
                    "This DJ’s role changed"
                );
                self.participants.get_mut(&target).unwrap().person.access = if grant {
                    Access::Moderator
                } else {
                    Access::Member
                };
                self.about(
                    target,
                    if grant {
                        "{} is now a moderator."
                    } else {
                        "{} is no longer a moderator."
                    },
                );
            }
            Manage::Remove { target, expected } => {
                ensure!(
                    target != who && self.participants.contains_key(&target),
                    "Choose another DJ in this room"
                );
                ensure!(
                    expected == self.access(target),
                    "This DJ’s role changed. Check before removing them."
                );
                ensure!(
                    expected != Access::Owner
                        && (access == Access::Owner
                            || access == Access::Moderator
                                && matches!(expected, Access::Member | Access::Listener)),
                    "You can’t remove this DJ"
                );
                self.remove(target, false)?;
            }
            Manage::Propose { target } => {
                ensure!(
                    self.members.poll.is_none(),
                    "There’s already a vote in progress"
                );
                ensure!(
                    target != who
                        && self.live(target)
                        && !matches!(self.access(target), Access::Owner | Access::Listener),
                    "Choose another DJ who isn’t the owner"
                );
                ensure!(
                    self.participants[&who].vote_after <= self.now
                        && self.participants[&target].vote_after <= self.now,
                    "Please wait a minute before voting again"
                );
                let votes: BTreeMap<_, _> = self
                    .participants
                    .iter()
                    .filter(|(a, p)| {
                        **a != target && p.person.live && p.person.access != Access::Listener
                    })
                    .map(|(&a, _)| (a, (a == who).then_some(true)))
                    .collect();
                ensure!(
                    votes.len() >= 2,
                    "A vote needs at least three DJs in the room"
                );
                self.members.next_poll += 1;
                let needed = votes.len() / 2 + 1;
                self.members.poll = Some(Poll {
                    id: self.members.next_poll,
                    target,
                    ends: self.now + VOTING,
                    votes,
                    needed,
                });
                for id in [who, target] {
                    self.participants.get_mut(&id).unwrap().vote_after = self.now + COOLDOWN;
                }
                self.about(target, "Vote started · Remove {}?");
            }
            Manage::Vote { poll, yes } => {
                let vote = self
                    .members
                    .poll
                    .as_mut()
                    .filter(|p| p.id == poll)
                    .context("That vote has ended")?;
                let choice = vote
                    .votes
                    .get_mut(&who)
                    .context("You’re not eligible for this vote")?;
                ensure!(choice.is_none(), "Your vote was counted already");
                *choice = Some(yes);
                let count = vote.votes.values().filter(|&&v| v == Some(true)).count();
                let waiting = vote.votes.values().filter(|v| v.is_none()).count();
                if count >= vote.needed {
                    let target = vote.target;
                    self.members.poll = None;
                    self.remove(target, true)?;
                } else if count + waiting < vote.needed {
                    self.members.poll = None;
                    self.update("Vote ended. No one was removed.");
                }
                self.roster_changed = true;
            }
            Manage::Listing { name } => {
                ensure!(access == Access::Owner, "Only the owner can list the room");
                ensure!(
                    self.registration.is_some(),
                    "Only rooms with a code can be listed"
                );
                self.settings.listing = match name {
                    Some(name) => {
                        let name = label(&name, 40);
                        ensure!(!name.is_empty(), "Name the room first");
                        Some(name)
                    }
                    None => None,
                };
                self.listener_name = None;
                self.roster_changed = true;
            }
            Manage::ListenerCode { name } => {
                ensure!(
                    access == Access::Owner,
                    "Only the owner can share a listener code"
                );
                ensure!(self.settings.listing.is_none(), "Unlist the room first");
                let door = self
                    .registration
                    .as_ref()
                    .context("This room has no listener code")?;
                self.listener_name = match name {
                    Some(name) => {
                        let name = label(&name, 40);
                        ensure!(!name.is_empty(), "Name the room first");
                        Some(name)
                    }
                    None => None,
                };
                door.status.lock().clear();
                self.roster_changed = true;
            }
            Manage::Theme { theme } => {
                ensure!(
                    access == Access::Owner,
                    "Only the owner can offer a room theme"
                );
                if self.settings.theme != theme {
                    self.settings.theme = theme;
                    self.roster_changed = true;
                }
            }
            Manage::Cursors { enabled } => {
                ensure!(
                    access == Access::Owner,
                    "Only the owner can change room cursors"
                );
                if !enabled {
                    self.pointers = Default::default();
                }
                self.settings.cursors = Some(enabled);
                self.roster_changed = true;
            }
            Manage::AskLibrary { enabled } => {
                ensure!(
                    access == Access::Owner,
                    "Only the owner can ask joining DJs to share"
                );
                self.settings.ask_library = enabled;
                self.roster_changed = true;
            }
            Manage::AutoApprove { enabled } => {
                ensure!(
                    access == Access::Owner,
                    "Only the owner can automatically accept DJs"
                );
                ensure!(
                    !enabled || self.settings.requests,
                    "Turn on requests to play first"
                );
                self.settings.auto_approve = enabled;
                self.roster_changed = true;
            }
            Manage::DeckCues {
                side,
                id,
                rev,
                points,
            } => {
                let d = self.board.decks.get(side).context("Unknown deck")?;
                ensure!(
                    access != Access::Listener
                        && self.cue_maps[side].0 == Some(who)
                        && d.id == id
                        && d.rev == rev,
                    "This deck selection changed"
                );
                let key = self.tracks[side].context("No selection")?;
                let frames = self.cache[&key]
                    .spec
                    .as_ref()
                    .context("Waiting for audio")?
                    .frames;
                Self::validate_deck_cues(&points, frames)?;
                self.cue_maps[side].1 = Some(points);
                self.load_changed = true;
            }
            Manage::DeckAccess { target, enabled } => self.deck_access(who, target, enabled)?,
            Manage::SplitDecks {
                enabled,
                deck_limits,
            } => {
                ensure!(
                    access == Access::Owner,
                    "Only the owner can split the decks"
                );
                self.split_decks(enabled, deck_limits)?;
            }
            Manage::RequestDecks { preferred } => {
                ensure!(access != Access::Listener, "Join as a DJ first");
                self.request_decks(who, preferred)?;
            }
            Manage::OpenControl { enabled } => {
                ensure!(
                    access == Access::Owner,
                    "Only the owner can change deck access"
                );
                if self.settings.open_control != enabled {
                    self.settings.deck_grants.clear();
                }
                self.settings.open_control = enabled;
                self.roster_changed = true;
            }
            Manage::Contact { card } => {
                ensure!(
                    access != Access::Listener,
                    "Only DJs can share a friend card"
                );
                ensure!(
                    card.as_ref().is_none_or(|value| value.len() == 48
                        && value
                            .bytes()
                            .all(|x| x.is_ascii_digit() || (b'a'..=b'f').contains(&x))),
                    "Invalid friend card"
                );
                let peer = self.participants.get_mut(&who).unwrap();
                if peer.contact != card {
                    peer.contact = card;
                    self.roster_changed = true;
                }
            }
            Manage::DjColor { color } => {
                ensure!(access != Access::Listener, "Only DJs have a room color");
                let peer = self.participants.get_mut(&who).unwrap();
                if peer.person.color != color {
                    peer.person.color = color;
                    self.roster_changed = true;
                }
            }
            Manage::Annotations { enabled } => {
                ensure!(
                    matches!(access, Access::Owner | Access::Moderator),
                    "Only the owner or a moderator can change this"
                );
                self.settings.annotations = Some(enabled);
                if !enabled {
                    self.remove_marks(|_| true);
                    self.chat.clear();
                }
                self.roster_changed = true;
            }
            Manage::Settings {
                requests,
                reactions,
            } => {
                ensure!(
                    matches!(access, Access::Owner | Access::Moderator),
                    "Only the owner or a moderator can change this"
                );
                self.settings.requests = requests;
                self.settings.reactions = reactions;
                if !requests {
                    self.asks.clear();
                    self.settings.auto_approve = false;
                }
                self.roster_changed = true;
            }
            Manage::Request => self.request_to_play(who, access)?,
            Manage::Answer { target, accept } => {
                ensure!(
                    matches!(access, Access::Owner | Access::Moderator),
                    "Only the owner or a moderator can answer"
                );
                ensure!(self.asks.contains(&target), "That request has ended");
                self.asks.retain(|a| *a != target);
                if accept {
                    self.accept_listener(target);
                } else {
                    self.cooldown.insert(target, self.now + COOLDOWN);
                    self.notice(target, "The host can’t take requests right now");
                    self.roster_changed = true;
                }
            }
        }
        Ok(())
    }
    // A personal deck grant can admit a listener, but doesn't grant
    // moderator rights or change other DJs' access.
    fn deck_access(&mut self, who: Actor, target: Actor, enabled: bool) -> Result<()> {
        ensure!(
            self.access(who) == Access::Owner,
            "Only the owner can change deck access"
        );
        ensure!(
            target != who
                && self.live(target)
                && !self.participants[&target].person.name.is_empty(),
            "Choose a connected person with a name"
        );
        if self.access(target) == Access::Listener {
            ensure!(enabled, "This listener is not a DJ");
            self.asks.retain(|a| *a != target);
            self.accept_listener(target);
        }
        let ids = &mut self.settings.deck_grants;
        ids.retain(|a| *a != target);
        if enabled && !self.settings.open_control {
            ids.push(target);
        }
        self.roster_changed = true;
        Ok(())
    }

    fn accept_listener(&mut self, target: Actor) {
        self.participants.get_mut(&target).unwrap().person.access = Access::Member;
        self.about(target, "{} joined the DJs.");
    }
    fn remove(&mut self, target: Actor, by_vote: bool) -> Result<()> {
        ensure!(
            self.access(target) != Access::Owner,
            "The owner can’t be removed"
        );
        let listener = self.access(target) == Access::Listener;
        let name = self.name(target);
        if let Some((&cookie, _)) = self.identities.iter().find(|(_, a)| **a == target) {
            self.members.blocked.insert(cookie);
        }
        let p = self
            .participants
            .get_mut(&target)
            .context("This DJ already left")?;
        if let Some(pair) = p.pair {
            self.members
                .finish(std::mem::take(&mut p.ports), Exit::Removed);
            self.disconnect(pair, true);
        } else {
            self.depart(target)
        }
        if listener {
            // Removing a listener keeps the DJ invitation in place.
            self.named(target, &name, "{} was removed.");
            return Ok(());
        }
        // Removing someone retires every copy of the old invitation.
        // A brief outage still lets an existing member resume their slot.
        self.members.admission = if let Some(link) = &self.registration {
            let ticket = edge::ticket();
            let until = self
                .participants
                .values()
                .any(|p| p.coded)
                .then(|| Instant::now() + RECONNECT);
            self.members.previous = until.map(|t| (self.members.admission, t));
            link.rotate(ticket, until);
            ticket
        } else {
            random()
        };
        // Listeners who joined with the code already held it; they follow
        // the room to the new one. Those from the public list find it there.
        if let Ok(bytes) = socket::pack(&Msg::Admission(self.members.admission)) {
            for p in self.participants.values() {
                if p.person.connected && (p.person.access != Access::Listener || p.coded) {
                    p.ports.bytes(&bytes)
                }
            }
        }
        self.named(
            target,
            &name,
            if by_vote {
                "{} was voted out. The invite has changed."
            } else {
                "{} was removed. The invite has changed."
            },
        );
        Ok(())
    }
}
