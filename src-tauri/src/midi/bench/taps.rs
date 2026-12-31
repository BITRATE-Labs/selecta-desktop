//! Count accepted Beat Jump edges before any Learn override. The raw log
//! remains independent of the counters, even after the user resets them.
use super::*;

#[derive(Clone, Copy, Default, Serialize)]
struct Tap {
    presses: u64,
    releases: u64,
    suppressed: u64,
    unmatched: u64,
    interrupted: u64,
    held: bool,
}

#[derive(Default)]
pub(super) struct JumpCheck {
    model: Model,
    offsets: [[i16; 8]; 2],
    // 4 decks × 2 shift states × 2 pages.
    cards: [[Tap; 8]; 16],
    selected: Option<usize>,
    since: u64,
}

impl JumpCheck {
    pub(super) fn new(model: Model, offsets: [[i16; 8]; 2]) -> Self {
        Self {
            model,
            offsets,
            ..Self::default()
        }
    }
    pub(super) fn reset(&mut self, count: u64) {
        *self = Self::new(self.model, self.offsets);
        self.since = count;
    }
    pub(super) fn disconnect(&mut self, deck: Option<usize>) {
        for (i, card) in self.cards.iter_mut().enumerate() {
            if deck.is_some_and(|n| n != i / 4) {
                continue;
            }
            for tap in card {
                if std::mem::take(&mut tap.held) {
                    tap.interrupted += 1
                }
            }
        }
    }
    pub(super) fn read(&mut self, status: u8, n: u8, down: bool, accepted: bool) {
        // Denon and Numark pad notes don't identify a Beat Jump bank.
        if matches!(self.model, Model::Denon(_) | Model::Numark(_)) {
            return;
        }
        if self.model == Model::XdjAz {
            return self.read_az(status, n, down, accepted);
        }
        if self.model.decks() == 4 && (0x90..=0x93).contains(&status) && n == 60 && !down {
            self.disconnect(Some((status - 0x90) as usize));
        }
        if !(0x97..=0x9e).contains(&status)
            || !(32..48).contains(&n)
            || (!matches!(self.model, Model::Flx10 | Model::Ddj1000) && n >= 40)
            || (self.model.decks() == 2 && status > 0x9a)
            || self.model == Model::Flx2
        {
            return;
        }
        let idx = usize::from((status - 0x97) * 2 + (n - 32) / 8);
        self.record(idx, n % 8, down, accepted);
    }
    fn read_az(&mut self, status: u8, n: u8, down: bool, accepted: bool) {
        if (0x90..=0x93).contains(&status) && n == 21 && down {
            self.disconnect(Some(usize::from((status & 3) ^ 2)));
        }
        if let Some(p) = super::super::xdj_az::pad(status, n)
            && p.mode == 2
        {
            let idx = usize::from(4 * p.deck + 2 * u8::from(p.shift) + p.page);
            self.record(idx, p.slot, down, accepted);
        }
    }
    fn record(&mut self, idx: usize, slot: u8, down: bool, accepted: bool) {
        let tap = &mut self.cards[idx][usize::from(slot)];
        self.selected = Some(idx);
        if down {
            if accepted {
                tap.presses += 1;
                tap.held = true;
            } else {
                tap.suppressed += 1;
            }
        } else if accepted && tap.held {
            tap.releases += 1;
            tap.held = false;
        } else {
            tap.unmatched += 1;
        }
    }
    fn card(&self, i: usize) -> Value {
        let shift = i & 2 != 0;
        let page = i & 1;
        let offsets = self.offsets[page].map(|value| if shift { -value } else { value });
        json!({"deck":i/4+1, "page":page+1, "shift":shift, "beats":offsets, "taps":self.cards[i]})
    }
    pub(super) fn view(&self) -> Option<Value> {
        self.selected.map(|i| self.card(i))
    }
    pub(super) fn report(&self) -> Value {
        let cards = self
            .cards
            .iter()
            .enumerate()
            .filter(|(_, c)| c.iter().any(|x| x.presses + x.suppressed + x.unmatched > 0))
            .map(|(i, _)| self.card(i))
            .collect::<Vec<_>>();
        json!({"afterMessage":self.since,"cards":cards})
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn az_jump_check_uses_pad_rows_instead_of_ddj_banks() {
        let mut c = Check::new(Model::XdjAz, selecta_desk::JUMPS);
        c.read(&[0x97, 32, 127]); // Beat Loop 2, despite the DDJ Jump address.
        assert!(c.jumps.view().is_none());
        c.read(&[0x9c, 75, 127]);
        c.read(&[0x9c, 75, 127]);
        c.read(&[0x8c, 75, 64]);
        let card = c.jumps.view().unwrap();
        assert_eq!(card["deck"], 4);
        assert_eq!(card["page"], 2);
        assert_eq!(card["shift"], true);
        assert_eq!(card["beats"][7], -128);
        assert_eq!(card["taps"][7]["presses"], 1);
        assert_eq!(card["taps"][7]["suppressed"], 1);
        assert_eq!(card["taps"][7]["releases"], 1);
    }

    #[test]
    fn counters_ignore_pads_outside_the_controller() {
        for model in [Model::Flx4, Model::Flx6] {
            let mut check = Check::new(model, [[1; 8]; 2]);
            check.read(&[0x97, 40, 127]);
            assert!(check.jumps.view().is_none());
            check.read(&[0x9d, 32, 127]);
            assert_eq!(check.jumps.view().is_none(), model == Model::Flx4);
            check.read(&[0x99, 33, 127]);
            check.read(&[0x89, 33, 70]);
            let card = check.jumps.view().unwrap();
            assert_eq!(card["deck"], 2);
            assert_eq!(card["taps"][1]["releases"], 1);
        }
    }
    #[test]
    fn held_repeated_unmatched_and_lost_pads_never_pass_as_complete_taps() {
        let mut c = Check::new(Model::Flx10, [[1, -2, 3, -4, 5, -6, 7, -8]; 2]);
        c.read(&[0x9e, 47, 127]);
        c.read(&[0x9e, 47, 80]);
        let v = c.jumps.view().unwrap();
        assert_eq!(v["deck"], 4);
        assert_eq!(v["shift"], true);
        assert_eq!(v["page"], 2);
        assert_eq!(v["beats"][7], 8);
        let tap = &v["taps"][7];
        assert_eq!(tap["presses"], 1);
        assert_eq!(tap["suppressed"], 1);
        assert_eq!(tap["held"], true);
        c.read(&[0x93, 60, 0]);
        c.read(&[0x8e, 47, 64]);
        let v = c.jumps.view().unwrap();
        assert_eq!(v["taps"][7]["unmatched"], 1);
        assert_eq!(v["taps"][7]["interrupted"], 1);
        assert_eq!(v["taps"][7]["releases"], 0);
        c.read(&[0x97, 32, 1]);
        c.disconnected();
        assert_eq!(c.jumps.view().unwrap()["taps"][0]["interrupted"], 1);
        c.jumps.reset(c.count);
        assert!(c.jumps.view().is_none());
        assert_eq!(c.rows.len(), 5);
        c.read(&[0x97, 32, 127]);
        c.read(&[0x87, 32, 67]);
        let report = c.jumps.report();
        assert_eq!(report["afterMessage"], 5);
        assert_eq!(report["cards"].as_array().unwrap().len(), 1);
        let tap = &report["cards"][0]["taps"][0];
        assert_eq!(tap["presses"], 1);
        assert_eq!(tap["releases"], 1);
        assert_eq!(tap["held"], false);
    }
}
