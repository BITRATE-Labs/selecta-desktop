//! Deck assignment is local to a controller. All mixer and room operations
//! leave this boundary with a normal, zero-based Selecta deck index.
use super::{Gesture, Model};
use anyhow::{Context, Result, ensure};
use selecta_engine::DECKS;
use serde::{Deserialize, Serialize};

/// Saved and shown as deck numbers. A deck may be on both sides.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Layout {
    left: Vec<usize>,
    right: Vec<usize>,
}
impl Layout {
    pub fn factory(model: Option<Model>) -> Self {
        if model.is_none_or(|m| m.decks() == 4) {
            Self {
                left: vec![1, 3],
                right: vec![2, 4],
            }
        } else {
            Self {
                left: vec![1],
                right: vec![2],
            }
        }
    }
    pub fn validate(&self) -> Result<()> {
        for list in [&self.left, &self.right] {
            ensure!(
                (1..=DECKS).contains(&list.len()),
                "Choose at least one deck on each side"
            );
            for (i, n) in list.iter().enumerate() {
                ensure!((1..=DECKS).contains(n), "Choose a deck from 1 to {DECKS}");
                ensure!(!list[..i].contains(n), "Deck {n} is already on that side");
            }
        }
        Ok(())
    }
    fn list(&self, side: usize) -> &[usize] {
        if side == 0 { &self.left } else { &self.right }
    }
}

/// `active` contains the physical channels under the two platters. `slots`
/// maps all four physical channels (including the other mixer strips) to
/// software decks. Neither runtime value is restored from disk.
#[derive(Clone, Debug, Serialize)]
pub(super) struct Routing {
    pub layout: Layout,
    pub active: [usize; 2],
    pub slots: [usize; 4],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub room: Option<Vec<usize>>,
}
#[derive(Serialize)]
pub(super) struct Channels {
    preferred: Vec<usize>,
    custom: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    room: Option<Vec<usize>>,
}
impl Default for Routing {
    fn default() -> Self {
        Self::new(Layout::factory(Some(Model::Flx10)))
    }
}

#[derive(Default, Debug, Serialize)]
pub(super) struct Handoff {
    /// Previous logical decks with gestures to release.
    pub release: u8,
    /// Physical channels changing destination, including inactive strips.
    pub moved: u8,
    /// Logical decks newly under a physical mixer strip.
    pub pickup: u8,
}
impl Handoff {
    pub fn strips(&mut self, old: &Routing, next: &Routing, channels: usize) {
        for p in 0..channels {
            if self.moved & (1 << p) != 0 {
                self.release |= 1 << old.slots[p];
                self.pickup |= 1 << next.slots[p];
            }
        }
    }
}
impl Routing {
    // A side-only Deck button toggles the physical layer. Mixer channels
    // stay in place, including when the user assigned custom deck numbers.
    pub fn resolve_layer(&self, g: &mut Gesture) {
        let side = match g.target.as_str() {
            "left.layer" => 0,
            "right.layer" => 1,
            _ => return,
        };
        g.target = format!("{}.layer", char::from(b'a' + (self.active[side] ^ 2) as u8));
    }
    pub fn physical(&self, side: &str, native: bool) -> Option<usize> {
        match side {
            "left" => Some(self.active[0]),
            "right" => Some(self.active[1]),
            "a" if native => Some(0),
            "b" if native => Some(1),
            "c" if native => Some(2),
            "d" if native => Some(3),
            _ => None,
        }
    }
    /// Numbered MIDI Learn targets stay fixed. Only native channels and
    /// explicitly side-following controls pass through the assignment.
    pub fn target(&self, target: &str, native: bool) -> String {
        if let Some((side, name)) = target.split_once('.')
            && let Some(p) = self.physical(side, native)
            && !matches!(name, "layer" | "leave" | "layerkey")
        {
            return format!("{}.{name}", char::from(b'a' + self.slots[p] as u8));
        }
        target.to_owned()
    }
    pub fn route(&self, g: &mut Gesture, native: bool) {
        if g.target == "mix.beattarget" {
            // Values 4, 5 and 6 mean master, microphone and sampler.
            g.other = self.slots.get(g.value as usize).copied();
            return;
        }
        let Some((side, name)) = g.target.split_once('.') else {
            return;
        };
        let Some(p) = self.physical(side, native) else {
            return;
        };
        if matches!(name, "layer" | "leave" | "layerkey") {
            return;
        }
        if name == "copydeck" {
            let other = if native {
                p ^ 1
            } else {
                self.active[(p & 1) ^ 1]
            };
            g.other = Some(self.slots[other]);
        } else if name == "dual" || name.starts_with("split") {
            g.other = Some(self.slots[p ^ 2]);
        }
        let letter = char::from(b'a' + self.slots[p] as u8);
        if !side.starts_with(letter) || side.len() != 1 {
            g.target = format!("{letter}.{name}");
        }
    }
    pub fn new(layout: Layout) -> Self {
        let mut r = Self {
            layout,
            active: [0, 1],
            slots: [0; 4],
            room: None,
        };
        for side in 0..2 {
            r.place(side, 0);
        }
        r
    }
    pub fn selected(&self) -> [usize; 2] {
        self.active.map(|p| self.slots[p])
    }
    /// Send only channel numbers to the room. Cycling a layer or temporarily
    /// following the room never changes the saved order.
    pub fn channels(&self, model: Option<Model>) -> Channels {
        let count = model.map_or(2, |m| m.decks());
        let custom = self.room.is_none() && self.layout != Layout::factory(model);
        let preferred = (0..count)
            .map(|i| {
                if !custom {
                    return i;
                }
                let decks = self.layout.list(i % 2);
                decks[(i / 2) % decks.len()] - 1
            })
            .collect();
        Channels {
            preferred,
            custom,
            room: self.room.clone(),
        }
    }
    pub fn follow_room(
        &mut self,
        model: Option<Model>,
        slots: Option<Vec<usize>>,
    ) -> Result<Handoff> {
        if self.room == slots || self.channels(model).custom {
            return Ok(Handoff::default());
        }
        let Some(slots) = slots else {
            return Ok(self.reset(model));
        };
        ensure!(
            slots.len() == model.map_or(2, |m| m.decks())
                && slots
                    .iter()
                    .enumerate()
                    .all(|(i, n)| *n < DECKS && !slots[..i].contains(n)),
            "Choose a different deck for each controller channel"
        );
        let side = |start| slots.iter().skip(start).step_by(2).map(|i| i + 1).collect();
        let h = self.assign(Layout {
            left: side(0),
            right: side(1),
        });
        self.room = Some(slots);
        Ok(h)
    }
    fn place(&mut self, side: usize, pos: usize) {
        let list = self.layout.list(side);
        let p = self.active[side];
        self.slots[p] = list[pos] - 1;
        self.slots[p ^ 2] = list[(pos + 1) % list.len()] - 1;
    }
    fn change(&mut self, update: impl FnOnce(&mut Self)) -> Handoff {
        let old = self.slots;
        let before = self.selected();
        let layers = self.active;
        update(self);
        let mut h = Handoff::default();
        for (p, deck) in old.into_iter().enumerate() {
            if deck != self.slots[p] {
                h.moved |= 1 << p;
            }
        }
        for (side, deck) in before.into_iter().enumerate() {
            if layers[side] != self.active[side] || deck != self.slots[self.active[side]] {
                h.release |= 1 << deck;
            }
        }
        h
    }
    pub fn assign(&mut self, layout: Layout) -> Handoff {
        self.room = None;
        self.change(|r| {
            let old = std::mem::replace(&mut r.layout, layout);
            for side in 0..2 {
                if old.list(side) != r.layout.list(side) {
                    // With two assignments the numbers address the printed
                    // hardware channels, even when the lower layer is lit.
                    let lower = r.active[side] >= 2 && r.layout.list(side).len() == 2;
                    r.place(side, usize::from(lower));
                }
            }
        })
    }
    pub fn reset(&mut self, model: Option<Model>) -> Handoff {
        self.room = None;
        self.change(|r| {
            r.layout = Layout::factory(model);
            for side in 0..2 {
                let pos = (r.active[side] / 2) % r.layout.list(side).len();
                r.place(side, pos);
            }
        })
    }
    /// A physical layer transition and a software selection are different.
    /// A duplicate state dump must never count as another button press.
    pub fn layer(&mut self, physical: usize) -> Handoff {
        let side = physical & 1;
        self.change(|r| {
            if r.active[side] != physical {
                let pos = r
                    .position(side, r.slots[physical] + 1)
                    .expect("assigned layer");
                r.active[side] = physical;
                r.place(side, pos);
            }
        })
    }
    fn position(&self, side: usize, deck: usize) -> Option<usize> {
        self.layout.list(side).iter().position(|n| *n == deck)
    }
    /// A completed software load must never undo a more recent manual choice.
    /// Use the configured side, including room overrides, never deck parity.
    /// A deck with its own strip on a four-channel controller stays there: to
    /// follow it would trade the two strips of that side in the middle of a mix.
    pub fn follow(
        &mut self,
        model: Option<Model>,
        side: usize,
        deck: usize,
        from: usize,
    ) -> Option<Handoff> {
        let strip = |p: usize| self.slots[p] + 1 == deck;
        if side >= 2
            || (model.is_some_and(|m| m.decks() == 4) && (strip(side) || strip(side ^ 2)))
            || self.selected()[side] + 1 != from
            || from == deck
            || self.position(side ^ 1, deck).is_some()
        {
            return None;
        }
        self.select(side, Some(deck)).ok()
    }
    pub fn select(&mut self, side: usize, number: Option<usize>) -> Result<Handoff> {
        ensure!(side < 2, "Choose left or right");
        let deck = number.unwrap_or_else(|| self.slots[self.active[side] ^ 2] + 1);
        let pos = self
            .position(side, deck)
            .context("Choose a deck assigned to that side")?;
        Ok(self.change(|r| r.place(side, pos)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn room_orders_are_temporary_and_explicit_local_assignments_win() -> Result<()> {
        let model = Some(Model::Flx6);
        let mut r = Routing::new(Layout::factory(model));
        let order = vec![4, 7, 0, 3];
        r.follow_room(model, Some(order.clone()))?;
        assert_eq!(r.slots, [4, 7, 0, 3]);
        assert_eq!(r.channels(model).preferred, [0, 1, 2, 3]);
        assert!(r.follow_room(model, Some(vec![2, 2, 4, 6])).is_err());
        assert!(r.follow_room(model, Some(vec![0, 8, 1, 3])).is_err());
        r.follow_room(model, None)?;
        assert_eq!(r.slots, [0, 1, 2, 3]);
        r.assign(Layout {
            left: vec![4, 1],
            right: vec![3, 6],
        });
        assert!(r.channels(model).custom);
        assert_eq!(r.channels(model).preferred, [3, 2, 0, 5]);
        r.follow_room(model, Some(order))?;
        assert_eq!(r.slots, [3, 2, 0, 5]);
        Ok(())
    }

    #[test]
    fn a_load_never_trades_the_strips_of_a_four_channel_controller() {
        let model = Some(Model::Flx10);
        let mut r = Routing::new(Layout::factory(model));
        assert!(r.follow(model, 1, 4, 2).is_none());
        r.layer(3);
        assert!(r.follow(model, 1, 2, 4).is_none());
        assert_eq!(r.slots, [0, 1, 2, 3]);
        // A deck without a strip still comes under the platter.
        r.assign(Layout {
            left: vec![1, 3, 5],
            right: vec![2, 4],
        });
        assert!(r.follow(model, 0, 5, 1).is_some());
        assert_eq!(r.selected()[0], 4);
        // Two channels reach their other decks only by following.
        let mut two = Routing::new(Layout {
            left: vec![1, 3],
            right: vec![2, 4],
        });
        assert!(two.follow(Some(Model::Flx4), 1, 4, 2).is_some());
        assert_eq!(two.selected(), [0, 3]);
    }

    #[test]
    fn an_order_is_nonempty_unique_per_side_and_within_the_desk() {
        for left in [vec![], vec![1, 1], vec![0], vec![1, DECKS + 1]] {
            assert!(
                Layout {
                    left,
                    right: vec![2]
                }
                .validate()
                .is_err()
            );
        }
        let all: Vec<_> = (1..=DECKS).collect();
        assert!(
            Layout {
                left: all.clone(),
                right: all
            }
            .validate()
            .is_ok()
        );
    }

    #[test]
    fn three_two_channel_controllers_can_share_decks_in_opposite_order() {
        let make = |l, r| Routing::new(Layout { left: l, right: r });
        let a = make(vec![1, 5], vec![2, 6]);
        let mut b = make(vec![3, 7], vec![4, 8]);
        let mut c = make(vec![4, 8], vec![3, 7]);
        assert_eq!(a.selected(), [0, 1]);
        assert_eq!(b.selected(), [2, 3]);
        assert_eq!(c.selected(), [3, 2]);
        let change = c.select(1, None).unwrap();
        assert_eq!(change.release, 1 << 2);
        assert_eq!(c.selected(), [3, 6]);
        b.select(0, Some(7)).unwrap();
        assert_eq!(b.selected(), [6, 3]);
        assert!(b.select(0, Some(8)).is_err());
        assert!(b.select(2, None).is_err());
        assert_eq!(b.selected(), [6, 3]);
        b.select(0, None).unwrap();
        assert_eq!(b.selected(), [2, 3]);
        assert_eq!(a.selected(), [0, 1]);
    }

    #[test]
    fn assigning_four_physical_channels_uses_printed_numbers_on_either_layer() {
        for model in [Model::Flx6, Model::Flx10] {
            let mut r = Routing::new(Layout::factory(Some(model)));
            r.layer(2);
            r.layer(3);
            r.assign(Layout {
                left: vec![5, 1],
                right: vec![8, 4],
            });
            assert_eq!(r.slots, [4, 7, 0, 3]);
            assert_eq!(r.selected(), [0, 3]);
            for p in [0, 1, 2, 3, 0, 1] {
                assert_eq!(r.layer(p).moved, 0);
                assert_eq!(r.slots, [4, 7, 0, 3]);
            }
            assert_eq!(r.selected(), [4, 7]);
        }
    }

    #[test]
    fn physical_layer_reports_are_idempotent_and_rotate_only_their_own_strip() {
        let mut r = Routing::default();
        assert_eq!(r.slots, [0, 1, 2, 3]);
        assert_eq!(r.layer(0).release, 0);
        assert_eq!(r.layer(2).release, 1);
        assert_eq!(r.slots, [0, 1, 2, 3]);
        assert_eq!(r.layer(2).release, 0);
        assert_eq!(r.selected(), [2, 1]);
        r.assign(Layout {
            left: vec![8, 4, 6],
            right: vec![7],
        });
        assert_eq!(r.selected(), [7, 6]);
        assert_eq!(r.slots, [3, 6, 7, 6]);
        r.layer(0);
        r.layer(0);
        assert_eq!(r.slots, [3, 6, 5, 6]);
        r.layer(2);
        assert_eq!(r.selected(), [5, 6]);
        r.layer(0);
        r.layer(3);
        assert_eq!(r.selected(), [7, 6]);
        assert_eq!(r.select(1, None).unwrap().release, 0);
    }
}
