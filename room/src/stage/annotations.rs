//! DJ messages and drawings. Only the clock supplies the speaker's identity.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeckTarget {
    pub side: usize,
    pub id: Id,
    pub rev: u64,
}
impl DeckTarget {
    pub(super) fn playing(self, board: &Board) -> bool {
        board
            .decks
            .get(self.side)
            .is_some_and(|d| d.ready() && d.playing && self.id == d.id && self.rev == d.rev)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Annotation {
    Chat {
        text: String,
    },
    Note {
        text: String,
        places: Vec<(u32, u16, u16)>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        pinned: bool,
    },
    // One finished stroke, relative to a control at its center. A unit is
    // 1/10000 of the viewport. No mouse events or executable paths travel.
    Drawing {
        places: Vec<(u32, u16, u16)>,
        points: Vec<(i16, i16)>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        pinned: bool,
    },
    ClearDrawings {
        all: bool,
        // Older requests explicitly promised to keep pinned strokes.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        include_pinned: bool,
    },
    Dismiss {
        id: u64,
    },
    SetPin {
        id: u64,
        pinned: bool,
    },
    // A heads-up between DJs. Never interpreted as a deck command.
    Cut {
        deck: DeckTarget,
    },
}

impl Annotation {
    pub(super) fn extended(&self) -> bool {
        self.pinned() || !self.mark()
    }

    pub(super) fn mark(&self) -> bool {
        matches!(
            self,
            Self::Note { .. } | Self::Drawing { .. } | Self::Cut { .. }
        )
    }

    pub fn pinned(&self) -> bool {
        matches!(
            self,
            Self::Note { pinned: true, .. } | Self::Drawing { pinned: true, .. }
        )
    }

    pub(super) fn drawing(&self) -> bool {
        matches!(self, Self::Drawing { .. })
    }

    pub(super) fn valid(&self) -> bool {
        match self {
            Self::Cut { deck } => deck.side < DECKS,
            Self::ClearDrawings {
                all,
                include_pinned,
            } => *all || !include_pinned,
            Self::Dismiss { id } | Self::SetPin { id, .. } => *id > 0,
            Self::Drawing { places, points, .. } => valid_stroke(places, points),
            Self::Note { text, places, .. } => anchored(places) && valid_text(text),
            Self::Chat { text } => valid_text(text),
        }
    }
}

fn valid_text(text: &str) -> bool {
    text.len() <= 480
        && !text.trim().is_empty()
        && text.chars().count() <= 120
        && !text.chars().any(|c| {
            c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

fn anchored(places: &[(u32, u16, u16)]) -> bool {
    places.last().is_some_and(|p| p.0 == 0) && pointers::valid_places(places)
}

fn valid_stroke(places: &[(u32, u16, u16)], points: &[(i16, i16)]) -> bool {
    anchored(places)
        && (2..=64).contains(&points.len())
        && points
            .iter()
            .all(|(x, y)| x.unsigned_abs() <= 5000 && y.unsigned_abs() <= 5000)
}

pub(super) const MAX_PINS: usize = 24;
pub(super) const PINS_PER_DJ: usize = 12;
pub(super) const MAX_MARKS: usize = MAX_PINS + 6 + 4;

#[derive(Clone, Debug, Serialize)]
pub struct ChatLine {
    pub id: u64,
    pub role: Actor,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RoomMessage {
    pub id: u64,
    pub role: Actor,
    pub message: Annotation,
    #[serde(skip)]
    pub(super) seen_ms: Option<f64>,
}

impl RoomMessage {
    // The room clock owns expiry. Unnumbered events from an older clock
    // still use the local timer. A received snapshot never starts one.
    pub(super) fn visible(&self, now: f64) -> bool {
        self.message.pinned()
            || self
                .seen_ms
                .is_none_or(|t| now - t < if self.message.drawing() { 4500. } else { 7000. })
    }

    pub(super) fn append(self, list: &mut VecDeque<Self>) {
        let drawing = self.message.drawing();
        if !self.message.pinned() {
            if !drawing {
                list.retain(|old| {
                    old.role != self.role || old.message.pinned() || old.message.drawing()
                });
            }
            let limit = if drawing { 6 } else { 4 };
            let matches = |a: &Self| !a.message.pinned() && a.message.drawing() == drawing;
            if list.iter().filter(|a| matches(a)).count() >= limit
                && let Some(oldest) = list.iter().position(matches)
            {
                list.remove(oldest);
            }
            // A whole board can be unpinned in one go. Never evict a pin
            // while its newly unpinned neighbours are still visible.
            if list.len() >= MAX_MARKS
                && let Some(i) = list.iter().position(|m| !m.message.pinned())
            {
                list.remove(i);
            }
        }
        list.push_back(self);
    }
}

impl View {
    pub(super) fn receive_marks(&mut self, me: Actor, marks: VecDeque<RoomMessage>) {
        if self.settings.annotations != Some(true)
            || !self.settings.chat_and_pins
            || !self
                .people
                .iter()
                .any(|p| p.role == me && p.access != Access::Listener && p.connected && p.live)
            || marks.len() > MAX_MARKS
            || marks
                .iter()
                .any(|m| m.id == 0 || !m.message.mark() || !m.message.valid())
        {
            return;
        }
        self.annotations = marks;
    }

    pub(super) fn receive_annotation(
        &mut self,
        now: f64,
        me: Actor,
        role: Actor,
        message: Annotation,
    ) {
        let dj = |who| {
            self.people
                .iter()
                .any(|p| p.role == who && p.connected && p.live && p.access != Access::Listener)
        };
        if self.settings.annotations != Some(true) || !dj(me) || !dj(role) || !message.valid() {
            return;
        }
        if message.extended() && !self.settings.chat_and_pins {
            return;
        }
        if let Annotation::Chat { text } = message {
            let id = self.chat.back().map_or(1, |line| line.id + 1);
            if self.chat.len() >= 24 {
                self.chat.pop_front();
            }
            self.chat.push_back(ChatLine { id, role, text });
            return;
        }
        if message.extended() {
            return;
        }
        let id = self.annotations.back().map_or(1, |a| a.id + 1);
        RoomMessage {
            id,
            role,
            message,
            seen_ms: Some(now),
        }
        .append(&mut self.annotations);
    }

    pub(super) fn expire_annotations(&mut self, now: f64) {
        self.annotations.retain(|entry| entry.visible(now));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn drawings_are_bounded_and_expire_independently_of_notes() {
        let me = Actor::Dj(1);
        let mut view = View::default();
        view.people.push(Person {
            role: me,
            live: true,
            connected: true,
            ..Default::default()
        });
        let stroke = |n, x| Annotation::Drawing {
            places: vec![(0, 500, 500)],
            points: vec![(x, -5000); n],
            pinned: false,
        };
        assert!(stroke(64, 5000).valid());
        assert!(!stroke(1, 0).valid());
        assert!(!stroke(65, 0).valid());
        assert!(!stroke(2, i16::MIN).valid());
        view.receive_annotation(
            0.,
            me,
            me,
            Annotation::Note {
                pinned: false,
                text: "Here".into(),
                places: vec![(0, 500, 500)],
            },
        );
        for i in 1..10 {
            view.receive_annotation(10., me, me, stroke(3, i));
        }
        assert_eq!(view.annotations.len(), 7);
        assert_eq!(view.annotations[1].id, 5);
        view.expire_annotations(4510.);
        assert_eq!(view.annotations.len(), 1);
        assert!(!view.annotations[0].message.drawing());
    }

    #[test]
    fn notes_are_short_single_line_text_at_one_bounded_point() {
        let note = |text: &str, places| Annotation::Note {
            pinned: false,
            text: text.into(),
            places,
        };
        let at = || vec![(1, 1000, 420), (0, 0, 10)];
        assert!(note("Bring in 2 at the break", at()).valid());
        assert!(note(&"🎉".repeat(120), at()).valid());
        assert!(!note(&"a".repeat(121), at()).valid());
        for text in [" ", "\n", "live\u{202e}audio", "one\ntwo"] {
            assert!(!note(text, at()).valid());
        }
        for places in [
            vec![],
            vec![(1, 0, 0)],
            vec![(0, 1001, 0)],
            vec![(0, 500, 500); 9],
        ] {
            assert!(!note("Try here", places).valid());
        }
    }

    #[test]
    fn a_new_note_replaces_the_senders_old_one_and_never_survives_a_restore() -> Result<()> {
        let mut view = View::default();
        let me = Actor::Dj(1);
        let other = Actor::Dj(2);
        for role in [me, other] {
            view.people.push(Person {
                role,
                live: true,
                connected: true,
                ..Default::default()
            });
        }
        let note = || Annotation::Note {
            pinned: false,
            text: "Here".into(),
            places: vec![(0, 500, 500)],
        };
        view.receive_annotation(0., me, other, note());
        view.receive_annotation(1000., me, other, note());
        assert_eq!(view.annotations.len(), 1);
        assert_eq!(view.annotations[0].id, 2);
        let restored: View = serde_json::from_value(serde_json::to_value(&view)?)?;
        assert!(restored.annotations.is_empty());
        view.expire_annotations(7999.);
        assert_eq!(view.annotations.len(), 1);
        view.expire_annotations(8000.);
        assert!(view.annotations.is_empty());
        view.people[0].access = Access::Listener;
        view.receive_annotation(8001., me, other, note());
        assert!(view.annotations.is_empty());
        Ok(())
    }

    #[test]
    fn chat_and_pins_stay_on_the_live_desk_and_clear_without_erasing_text() -> Result<()> {
        let mut view = View::default();
        let me = Actor::Dj(1);
        let other = Actor::Dj(2);
        for role in [me, other] {
            view.people.push(Person {
                role,
                live: true,
                connected: true,
                ..Default::default()
            });
            view.receive_annotation(
                0.,
                me,
                role,
                Annotation::Drawing {
                    places: vec![(0, 500, 500)],
                    points: vec![(-5, 2), (5, -2)],
                    pinned: false,
                },
            );
        }
        let line = |text: &str| Annotation::Chat { text: text.into() };
        assert!(!line("x\ny").valid() && !line("\u{202e}").valid());
        assert!(!line(&"x".repeat(121)).valid());
        assert!(line(&"🎚".repeat(120)).valid());
        for n in 0..30 {
            view.receive_annotation(1., me, other, line(&n.to_string()));
        }
        let marks = || {
            VecDeque::from([
                RoomMessage {
                    id: 1,
                    role: other,
                    message: Annotation::Drawing {
                        places: vec![(0, 400, 300)],
                        points: vec![(-5, 2), (5, -2)],
                        pinned: true,
                    },
                    seen_ms: None,
                },
                RoomMessage {
                    id: 2,
                    role: me,
                    message: Annotation::Note {
                        pinned: false,
                        text: "Here".into(),
                        places: vec![(0, 500, 500)],
                    },
                    seen_ms: None,
                },
            ])
        };
        view.receive_marks(me, marks());
        view.receive_annotation(
            3.,
            me,
            me,
            Annotation::ClearDrawings {
                all: false,
                include_pinned: false,
            },
        );
        assert_eq!(view.annotations.len(), 2);
        assert_eq!(view.annotations[0].role, other);
        view.receive_annotation(4., me, other, Annotation::Dismiss { id: 1 });
        view.expire_annotations(60000.);
        assert_eq!(
            view.annotations.len(),
            2,
            "only a new layer from the clock can remove a mark"
        );
        view.receive_marks(me, marks().split_off(1));
        assert_eq!(view.annotations.len(), 1);
        assert!(matches!(
            view.annotations[0].message,
            Annotation::Note { .. }
        ));
        assert_eq!(view.chat.len(), 24);
        assert_eq!(view.chat[0].text, "6");
        let mut restored: View = serde_json::from_value(serde_json::to_value(&view)?)?;
        assert!(restored.chat.is_empty() && restored.annotations.is_empty());
        restored.people[0].access = Access::Listener;
        restored.receive_marks(me, marks());
        restored.receive_annotation(60001., me, other, line("Live"));
        assert!(restored.chat.is_empty() && restored.annotations.is_empty());
        Ok(())
    }

    #[test]
    fn older_rosters_and_reactions_have_no_targets_or_dj_messages() -> Result<()> {
        let mut settings = serde_json::to_value(Settings::default())?;
        let map = settings.as_object_mut().unwrap();
        map.remove("deck_reactions");
        map.remove("annotations");
        map.remove("chat_and_pins");
        map.remove("dj_colors");
        let settings: Settings = serde_json::from_value(settings)?;
        assert!(!settings.chat_and_pins);
        let old =
            serde_json::json!({"kind":"drawing","places":[[0,500,500]],"points":[[-1,-2],[1,2]]});
        let stroke: Annotation = serde_json::from_value(old.clone())?;
        assert!(!stroke.extended());
        assert_eq!(serde_json::to_value(stroke)?, old);
        assert!(!settings.deck_reactions && settings.annotations.is_none() && !settings.dj_colors);
        let reaction: Reacted = serde_json::from_value(serde_json::json!({
            "id": 7, "kind": "fire", "role": Actor::Dj(2)
        }))?;
        assert_eq!(reaction.deck, None);
        Ok(())
    }
}
