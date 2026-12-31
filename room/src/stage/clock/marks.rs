//! The clock gives each mark one ID across all desks. Chat is delivered
//! once. The shared layer contains only marks that can still be seen.
use super::*;

fn allow(counter: &mut (u64, u32), second: u64, max: u32) -> bool {
    if counter.0 != second {
        *counter = (second, 0);
    }
    if counter.1 >= max {
        return false;
    }
    counter.1 += 1;
    true
}

impl Clock {
    pub(super) fn annotate(&mut self, who: Actor, message: Annotation) {
        let Some(p) = self.participants.get_mut(&who) else {
            return;
        };
        if self.settings.annotations != Some(true)
            || (message.extended() && !self.settings.chat_and_pins)
            || p.person.access == Access::Listener
            || !p.person.live
            || !p.person.connected
            || !message.valid()
            || matches!(&message, Annotation::Cut { deck } if !deck.playing(&self.board))
        {
            return;
        }
        let second = self.now / u64::from(RATE);
        let moderator = matches!(p.person.access, Access::Owner | Access::Moderator);
        match message {
            Annotation::Dismiss { id } => {
                if allow(&mut p.mark_edits, second, 12) {
                    self.remove_marks(|m| m.id == id && !m.message.pinned());
                }
                return;
            }
            Annotation::SetPin { id, pinned } => {
                if allow(&mut p.mark_edits, second, 12) {
                    self.pin(who, moderator, id, pinned);
                }
                return;
            }
            Annotation::DeleteChat { id } => {
                if allow(&mut p.mark_edits, second, 12) {
                    self.delete_chat(who, moderator, id);
                }
                return;
            }
            Annotation::ClearDrawings {
                all,
                include_pinned,
            } => {
                if (!all || moderator) && allow(&mut p.mark_edits, second, 12) {
                    self.remove_marks(|m| {
                        m.message.drawing()
                            && (all || m.role == who)
                            && (!m.message.pinned() || (moderator && all && include_pinned))
                    });
                }
                return;
            }
            Annotation::Ping { .. } => {
                if allow(&mut p.pinged, second, 4) && allow(&mut self.pings, second, 12) {
                    self.ping(who, message);
                }
                return;
            }
            Annotation::Drawing { .. } => {
                if !allow(&mut p.drawn, second, 5) || !allow(&mut self.drawings, second, 10) {
                    return;
                }
            }
            _ => {
                let (last, interval) = if matches!(message, Annotation::Chat { .. }) {
                    (&mut p.chatted, u64::from(RATE) / 3)
                } else {
                    (&mut p.annotated, 2 * u64::from(RATE))
                };
                if last.is_some_and(|t| t + interval > self.now)
                    || !allow(&mut self.annotations, second, 4)
                {
                    if let Some(port) = &p.ports.control
                        && let Ok(bytes) = socket::pack(&Msg::Notice(
                            "Wait a moment before sending another DJ message.".into(),
                        ))
                    {
                        port.pointer(&bytes);
                    }
                    return;
                }
                *last = Some(self.now);
            }
        }
        if let Annotation::Chat { text } = message {
            // Numbers keep rising after the list is cleared.
            let id = self.chat.back().map_or(0, |c| c.id).max(self.now) + 1;
            if self.chat.len() >= annotations::MAX_CHAT {
                self.chat.pop_front();
            }
            self.chat.push_back(annotations::Said {
                id,
                who,
                deleted: None,
            });
            self.send_chat(&Msg::Said(who, id, text));
            return;
        }
        // Older desks understand temporary marks only and time them locally.
        if !message.pinned() {
            self.send_feedback(Msg::Annotated(who, message.clone()));
        }
        if !self.settings.chat_and_pins || (message.pinned() && !self.can_pin(who, who)) {
            return;
        }
        self.mark_revision += 1;
        RoomMessage {
            id: self.mark_revision,
            role: who,
            message,
            seen_ms: Some(self.mark_time()),
        }
        .append(&mut self.marks);
        self.sync_marks();
    }

    fn delete_chat(&mut self, who: Actor, moderator: bool, id: u64) {
        let Some(line) = self.chat.iter_mut().find(|c| c.id == id) else {
            self.notice(who, "This message can’t be deleted any more.");
            return;
        };
        if line.deleted.is_none() && (moderator || line.who == who) {
            line.deleted = Some(who);
            self.send_chat(&Msg::Annotated(who, Annotation::DeleteChat { id }));
        }
    }

    /// The sender's desk already shows its own.
    fn ping(&self, who: Actor, message: Annotation) {
        let Ok(packet) = socket::pack(&Msg::Annotated(who, message)) else {
            return;
        };
        for (&actor, p) in &self.participants {
            if actor != who
                && p.person.live
                && p.person.connected
                && p.person.access != Access::Listener
                && let Some(port) = &p.ports.control
            {
                port.pointer(&packet);
            }
        }
    }

    fn mark_time(&self) -> f64 {
        self.now as f64 * 1000. / f64::from(RATE)
    }

    fn can_pin(&self, who: Actor, author: Actor) -> bool {
        let pins = self.marks.iter().filter(|m| m.message.pinned());
        if pins.clone().count() >= annotations::MAX_PINS
            || self.marks.len() >= annotations::MAX_MARKS
        {
            self.notice(
                who,
                "The room is full of pins. Unpin a mark to add another.",
            );
            false
        } else if pins.filter(|m| m.role == author).count() >= annotations::PINS_PER_DJ {
            self.notice(
                who,
                "Each DJ can have 12 pins. Unpin a mark to add another.",
            );
            false
        } else {
            true
        }
    }

    fn pin(&mut self, who: Actor, moderator: bool, id: u64, pinned: bool) {
        let Some(i) = self.marks.iter().position(|m| m.id == id) else {
            return;
        };
        let m = &self.marks[i];
        if !(moderator || m.role == who)
            || m.message.pinned() == pinned
            || (pinned && !self.can_pin(who, m.role))
        {
            return;
        }
        let now = self.mark_time();
        let m = &mut self.marks[i];
        match &mut m.message {
            Annotation::Note { pinned: value, .. } | Annotation::Drawing { pinned: value, .. } => {
                *value = pinned
            }
            _ => return,
        }
        // Give everyone the normal reading time and a fresh X after unpin.
        m.seen_ms = Some(now);
        self.mark_revision += 1;
        self.sync_marks();
    }

    pub(super) fn expire_marks(&mut self) {
        if self.marks.is_empty() {
            return;
        }
        let now = self.mark_time();
        let ends = annotations::gone_at(&self.marks);
        let gone: Vec<u64> = self
            .marks
            .iter()
            .zip(ends)
            .filter(|(_, end)| end.is_some_and(|end| now >= end))
            .map(|(m, _)| m.id)
            .collect();
        self.remove_marks(|m| gone.contains(&m.id));
    }

    pub(super) fn remove_marks(&mut self, remove: impl Fn(&RoomMessage) -> bool) {
        let before = self.marks.len();
        self.marks.retain(|m| !remove(m));
        if before != self.marks.len() {
            self.mark_revision += 1;
            self.sync_marks();
        }
    }

    // One bounded, replaceable layer shared across the outgoing queues.
    // Normal roster updates never re-encode unchanged drawings or text.
    pub(super) fn sync_marks(&mut self) {
        let mut layer = None;
        for p in self.participants.values_mut() {
            if p.mark_revision == self.mark_revision
                || !p.person.live
                || !p.person.connected
                || p.person.access == Access::Listener
            {
                continue;
            }
            if let Some(port) = &p.ports.control
                && port.chat_and_pins
                && let Some(packet) =
                    layer.get_or_insert_with(|| socket::pack(&Msg::Marks(self.marks.clone())).ok())
                && port.bytes(packet.clone()).is_ok()
            {
                p.mark_revision = self.mark_revision;
            }
        }
    }

    // No chat, reactions or marks in audio queues, history or the transport journal.
    pub(super) fn send_feedback(&self, msg: Msg) {
        let djs_only = matches!(msg, Msg::Annotated(..));
        let legacy = matches!(msg, Msg::Reacted(..));
        let mut bytes = None;
        for peer in self.participants.values() {
            if peer.person.connected
                && (!djs_only || (peer.person.live && peer.person.access != Access::Listener))
                && let Some(port) = &peer.ports.control
                && (legacy || port.callouts)
                && (!djs_only || !port.chat_and_pins)
                && let Some(packet) = bytes.get_or_insert_with(|| socket::pack(&msg).ok())
            {
                port.pointer(packet);
            }
        }
    }

    fn send_chat(&self, msg: &Msg) {
        let Ok(packet) = socket::pack(msg) else {
            return;
        };
        for peer in self.participants.values() {
            if peer.person.connected
                && peer.person.live
                && peer.person.access != Access::Listener
                && let Some(port) = &peer.ports.control
                && port.chat_and_pins
            {
                let _ = port.bytes(packet.clone());
            }
        }
    }
}
