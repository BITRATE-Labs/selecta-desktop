//! Best-effort room pointers. No transport events or labels.
use super::*;

/// src/pointers.tsx sends no more.
const PLACES: usize = 8;

pub(super) fn valid_places(places: &[(u32, u16, u16)]) -> bool {
    places.len() <= PLACES && places.iter().all(|p| p.1 <= 1000 && p.2 <= 1000)
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Pointer {
    // A stable control number resolved locally by the receiving interface.
    // This one is for the radio page. Zero is none of them.
    pub target: u32,
    pub x: u16,
    pub y: u16,
    pub click: bool,
    // Everything the pointer is in, from the innermost control out to the
    // window (number zero). The receiver takes the first it has. Empty once
    // the pointer has left the window.
    pub places: Vec<(u32, u16, u16)>,
}

impl Pointer {
    pub(super) fn valid(&self) -> bool {
        self.x <= 1000
            && self.y <= 1000
            && (!self.gone() || !self.click)
            && valid_places(&self.places)
    }
    pub(super) fn gone(&self) -> bool {
        self.places.is_empty()
    }
}

#[derive(Default)]
pub(super) struct Pending {
    // Keep a click's location even when the mouse moves again in this tick.
    clicks: HashMap<Actor, Pointer>,
    movement: HashMap<Actor, Pointer>,
    next: u64,
}

impl Pending {
    pub(super) fn put(&mut self, role: Actor, p: Pointer) {
        if !p.valid() {
            return;
        }
        if p.gone() {
            // An opt-out supersedes even a click waiting for the next batch.
            self.clicks.remove(&role);
        }
        if p.click {
            self.clicks.insert(role, p);
            self.movement.remove(&role);
        } else {
            self.movement.insert(role, p);
        }
    }
    pub(super) fn forget(&mut self, who: Actor) {
        self.clicks.remove(&who);
        self.movement.remove(&who);
    }
    pub(super) fn take(&mut self, now: u64) -> Option<Vec<(Actor, Pointer)>> {
        if now < self.next || (self.clicks.is_empty() && self.movement.is_empty()) {
            return None;
        }
        // At most 25 batches/s for the whole room, independent of mouse rate.
        self.next = now.saturating_add(1920);
        let mut frame = Vec::with_capacity(self.clicks.len() + self.movement.len());
        self.movement.retain(|id, point| {
            if self.clicks.contains_key(id) {
                return true;
            }
            frame.push((*id, std::mem::take(point)));
            false
        });
        frame.extend(self.clicks.drain());
        Some(frame)
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Visible {
    pub role: Actor,
    #[serde(flatten)]
    pub point: Pointer,
    pub seq: u32,
    pub pulse: u32,
    #[serde(skip)]
    seen_ms: f64,
}

impl View {
    pub(super) fn expire_pointers(&mut self, now_ms: f64) {
        self.pointers.retain(|p| now_ms - p.seen_ms < 1800.);
    }
    pub(super) fn receive_pointers(
        &mut self,
        now_ms: f64,
        me: Actor,
        frame: Vec<(Actor, Pointer)>,
    ) {
        // The local roster supplies the display name, never a cursor message.
        if !self.settings.cursors_allowed() || frame.len() > self.people.len() {
            return;
        }
        for (role, point) in frame {
            if role == me
                || !point.valid()
                || !self
                    .people
                    .iter()
                    .any(|s| s.role == role && s.live && s.connected)
            {
                continue;
            }
            if point.gone() {
                self.pointers.retain(|p| p.role != role);
                continue;
            }
            if let Some(entry) = self.pointers.iter_mut().find(|p| p.role == role) {
                entry.seen_ms = now_ms;
                entry.seq = entry.seq.wrapping_add(1);
                entry.pulse = entry.pulse.wrapping_add(u32::from(point.click));
                entry.point = point;
            } else {
                self.pointers.push(Visible {
                    role,
                    seq: 1,
                    pulse: u32::from(point.click),
                    point,
                    seen_ms: now_ms,
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_traffic_preserves_tap_before_newest_position() {
        let mut queue = Pending::default();
        let p = |x| Pointer {
            target: 1,
            x,
            y: 500,
            places: vec![(0, x, 500)],
            ..Default::default()
        };
        let me = Actor::Dj(1);
        for x in 0..500 {
            queue.put(me, p(x));
        }
        let click = Pointer {
            click: true,
            ..p(500)
        };
        queue.put(me, click.clone());
        for x in 501..=1001 {
            queue.put(me, p(x));
        }
        assert_eq!(queue.take(1), Some(vec![(me, click.clone())]));
        assert_eq!(queue.take(1920), None);
        assert_eq!(queue.take(1921), Some(vec![(me, p(1000))]));
        assert_eq!(queue.take(4000), None);
        queue.put(me, click);
        queue.put(me, p(10));
        queue.put(Actor::Dj(3), p(11));
        queue.forget(me);
        assert_eq!(queue.take(4010), Some(vec![(Actor::Dj(3), p(11))]));
        assert_eq!(queue.take(6010), None);
    }
    #[test]
    fn leaving_supersedes_a_queued_click() {
        let mut pending = Pending::default();
        let who = Actor::Dj(2);
        pending.put(
            who,
            Pointer {
                click: true,
                places: vec![(4, 10, 10)],
                ..Default::default()
            },
        );
        pending.put(who, Pointer::default());
        assert_eq!(pending.take(0), Some(vec![(who, Pointer::default())]));
        assert_eq!(pending.take(1920), None);
    }
    #[test]
    fn roster_filter_and_expiry_prevent_ghosts() {
        let me = Actor::Dj(1);
        let other = Actor::Dj(2);
        let mut v = View {
            people: [me, other]
                .into_iter()
                .map(|role| Person {
                    role,
                    live: true,
                    connected: true,
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        };
        let p = Pointer {
            target: 23,
            x: 15,
            y: 2,
            click: true,
            places: vec![(7, 9, 9), (0, 40, 50)],
        };
        v.receive_pointers(100., me, vec![(me, p.clone()), (Actor::Dj(3), p.clone())]);
        assert!(v.pointers.is_empty());
        v.receive_pointers(100., me, vec![(other, p.clone())]);
        // Between two controls there is no target, but the window is known.
        let gap = Pointer {
            places: vec![(0, 40, 50)],
            ..Default::default()
        };
        v.receive_pointers(100., me, vec![(other, gap.clone())]);
        assert_eq!(v.pointers[0].pulse, 1);
        assert_eq!(v.pointers[0].seq, 2);
        let dump = |v: &View| serde_json::to_value(v).unwrap();
        assert_eq!(dump(&v)["pointers"][0]["role"], "dj-2");
        assert_eq!(
            dump(&v)["pointers"][0]["places"],
            serde_json::json!([[0, 40, 50]])
        );
        v.expire_pointers(1899.);
        assert_eq!(v.pointers.len(), 1);
        v.expire_pointers(1900.);
        assert!(dump(&v).get("pointers").is_none());
        v.receive_pointers(2000., me, vec![(other, p)]);
        v.receive_pointers(100., me, vec![(other, Pointer::default())]);
        assert!(v.pointers.is_empty());
        let far = Pointer {
            places: vec![(0, 0, 0); PLACES + 1],
            ..gap
        };
        assert!(!far.valid());
    }
}
