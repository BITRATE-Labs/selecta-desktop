//! The clock owns this room's recent arrivals. Socket replacements keep a
//! member's place until a departure is final.
use super::*;
use std::time::{SystemTime, UNIX_EPOCH};

const LIMIT: usize = 100;

pub(super) fn at_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Default)]
pub(super) struct Visits {
    pub entries: VecDeque<Visit>,
    pub changed: bool,
}

impl Visits {
    pub fn arrived(&mut self, person: &Person, fresh: bool) {
        if fresh {
            self.record(
                person,
                if self.entries.is_empty() {
                    VisitKind::Created
                } else {
                    VisitKind::Joined
                },
            );
        } else if person.access != Access::Listener {
            self.changed = true;
        }
    }
    pub fn departed(&mut self, person: &Person) {
        self.record(person, VisitKind::Left);
    }
    fn record(&mut self, person: &Person, kind: VisitKind) {
        // Keep the creation time even in a busy public room.
        if self.entries.len() == LIMIT {
            self.entries.remove(1);
        }
        self.entries.push_back(Visit {
            kind,
            at_ms: at_ms(),
            name: person.name.clone(),
            listener: person.access == Access::Listener,
        });
        self.changed = true;
    }
}

impl Clock {
    pub(super) fn send_visits(&mut self) {
        if !std::mem::take(&mut self.visits.changed) {
            return;
        }
        if let Ok(data) = socket::pack(&Msg::Visits(self.visits.entries.clone())) {
            for p in self.participants.values() {
                if p.person.connected && !p.listens && p.person.access != Access::Listener {
                    p.ports.bytes(&data);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arrivals_reconnections_and_departures_belong_to_the_room() -> Result<()> {
        let mut c = Clock::new();
        let attach = |c: &mut Clock, pair, id, listener, label: &str| -> Result<Vec<Msg>> {
            let mut replies = vec![];
            for bulk in [true, false] {
                let (mut port, sent) = Port::queued(bulk, Build::default(), 0)?;
                port.listener = listener;
                c.connect(pair, [id; 16], c.members.admission, label.to_owned(), port);
                if !bulk {
                    c.roster();
                    for p in sent.try_iter() {
                        replies.push(serde_json::from_slice(&p)?);
                    }
                }
            }
            Ok(replies)
        };
        attach(&mut c, 1, 1, false, "Owner")?;
        let listener = attach(&mut c, 2, 2, true, "")?;
        assert!(!listener.iter().any(|m| matches!(m, Msg::Visits(_))));
        c.disconnect(2, true);
        let received = attach(&mut c, 3, 3, false, "Guest")?;
        let log = received
            .iter()
            .find_map(|m| match m {
                Msg::Visits(log) => Some(log),
                _ => None,
            })
            .unwrap();
        assert_eq!(log.len(), 4);
        assert!(matches!(log[0].kind, VisitKind::Created));
        assert_eq!(log[0].name, "Owner");
        assert!(log[1].listener && matches!(log[1].kind, VisitKind::Joined));
        assert!(log[2].listener && matches!(log[2].kind, VisitKind::Left));
        assert_eq!(log[3].name, "Guest");
        assert!(log.iter().all(|v| v.at_ms > 0));
        c.disconnect(3, false);
        let back = attach(&mut c, 4, 3, false, "Guest")?;
        assert!(
            back.iter()
                .any(|m| matches!(m, Msg::Visits(v) if v.len() == 4))
        );
        c.disconnect(4, true);
        assert_eq!(c.visits.entries.len(), 5);
        assert!(matches!(c.visits.entries[4].kind, VisitKind::Left));
        Ok(())
    }

    #[test]
    fn older_visits_roll_off_but_the_creation_time_stays() {
        let mut visits = Visits::default();
        let p = Person::default();
        visits.arrived(&p, true);
        for _ in 0..LIMIT {
            visits.arrived(&p, true);
            visits.departed(&p);
        }
        assert_eq!(visits.entries.len(), LIMIT);
        assert!(matches!(visits.entries[0].kind, VisitKind::Created));
        assert!(matches!(visits.entries[LIMIT - 1].kind, VisitKind::Left));
    }
}
