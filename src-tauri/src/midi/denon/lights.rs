use super::*;
use crate::midi::feedback::Panel;
use std::collections::BTreeMap;

type Packet = [u8; 3];

pub(in crate::midi) struct Driver {
    pub packets: Vec<Packet>,
    pub active: [usize; 2],
    // On the MC6000 the second byte switches the lamp on or off, while
    // the third byte identifies it. Remember the actual dark packet.
    sent: BTreeMap<Packet, Packet>,
}

impl Default for Driver {
    fn default() -> Self {
        Self {
            packets: vec![],
            active: [0, 1],
            sent: BTreeMap::new(),
        }
    }
}

struct DeckLights {
    play: bool,
    cue: bool,
    hot: u16,
}

impl DeckLights {
    fn read(p: &Panel, i: usize) -> Self {
        let d = &p.board.decks[i];
        Self {
            play: d.playing && !d.holding,
            cue: d.holding || d.ready() && !d.playing && (d.pos - d.marks.cue).abs() < 1.,
            hot: if d.ready() { p.cue_bits[i] } else { 0 },
        }
    }

    fn pad(&self, p: &Panel, i: usize, slot: u8, kind: Kind) -> u8 {
        let sc = kind == ScLive4;
        let (off, lit, back, beat_loop) = if sc { (0, 3, 48, 12) } else { (1, 4, 49, 13) };
        let page = p.pages[i];
        match p.modes[i] {
            0 if self.hot & (1 << (slot + 8 * page)) != 0 => lit,
            2 if p.jumps[page as usize][slot as usize] < 0 => back,
            2 => lit,
            3 if !sc => 18,
            6 => beat_loop,
            7 if !sc => lit,
            _ => off,
        }
    }
}

impl Driver {
    fn send(&mut self, packet: Packet, off: Packet) {
        if self.sent.insert(off, packet) != Some(packet) {
            self.packets.push(packet);
        }
    }

    fn trigger(&mut self, status: u8, cc: u8, lamp: u8, on: bool) {
        self.send([status, cc + u8::from(!on), lamp], [status, cc + 1, lamp]);
    }

    fn note(&mut self, status: u8, note: u8, value: u8, off: u8) {
        self.send([status, note, value], [status, note, off]);
    }

    fn button(&mut self, status: u8, note: u8, on: bool, off: u8) {
        self.note(status, note, if on { 127 } else { off }, off);
    }

    fn legacy(&mut self, p: &Panel, i: usize, lamps: &DeckLights) {
        let status = 0xb0 + LEGACY[i] as u8;
        let d = &p.board.decks[i];
        for (lamp, on) in [
            (39, lamps.play),
            (38, lamps.cue),
            (9, p.sync(i)),
            (8, d.lock),
            (43, d.looping()),
        ] {
            self.trigger(status, 74, lamp, on);
        }
        for slot in 0..4 {
            self.trigger(status, 74, 17 + slot * 2, lamps.hot & (1 << slot) != 0);
        }
        self.trigger(0xb0, 80, 69 + i as u8 * 6, p.phones.cue[i]);
    }

    fn mc(&mut self, kind: Kind, p: &Panel, i: usize, lamps: &DeckLights) {
        let status = 0x90 + i as u8;
        let off = u8::from(kind == Mc7000);
        let d = &p.board.decks[i];
        for (note, on) in [
            (0, lamps.play),
            (1, lamps.cue),
            (2, p.sync(i)),
            (7, !p.bend_only[i]),
            (13, d.lock),
            (15, d.jog.slip),
            (27, p.phones.cue[i]),
        ] {
            self.button(status, note, on, off);
        }
        self.button(status + 4, 50, d.looping(), off);
        // Both the plain and shifted addresses need the same pad state.
        for slot in 0..8 {
            let colour = lamps.pad(p, i, slot, kind);
            for base in [20, 28] {
                self.note(status + 4, base + slot, colour, 1);
            }
        }
    }

    fn engine(&mut self, kind: Kind, p: &Panel, i: usize, lamps: &DeckLights, active: bool) {
        // SC LIVE has a Cue lamp on each strip. PRIME cue colours require
        // SysEx. Only the selected layer owns the shared transport lamps.
        if kind == ScLive4 {
            self.button(0x90 + i as u8, 13, p.phones.cue[i], 0);
        }
        if !active {
            return;
        }
        let status = 0x94 + (i & 1) as u8;
        let d = &p.board.decks[i];
        for (note, on) in [
            (8, p.sync(i)),
            (9, lamps.cue),
            (10, lamps.play),
            (34, d.lock),
            (35, !p.bend_only[i]),
            (36, d.jog.slip),
            (39, d.looping()),
        ] {
            self.button(status, note, on, 1);
        }
        for (note, bank) in [(11, 0), (12, 6), (14, 2)] {
            let on = p.modes[i] == bank;
            if kind == ScLive4 {
                self.button(status, note, on, 1);
            } else {
                self.note(status, note, if on { 3 } else { 21 }, 0);
            }
        }
        if kind == ScLive4 {
            for slot in 0..8 {
                self.note(status, 15 + slot, lamps.pad(p, i, slot, kind), 0);
            }
        }
    }

    pub fn draw(&mut self, kind: Kind, p: Panel) {
        self.packets.clear();
        // Check controls selects a test deck directly, outside live routing.
        let mut active = self.active;
        if p.sources.is_none()
            && let Some(test) = p.lead.filter(|&i| i < 4)
        {
            active[test & 1] = test;
        }
        for i in 0..4 {
            let lamps = DeckLights::read(&p, i);
            match kind {
                Mc6000 | Mc6000Mk2 => self.legacy(&p, i, &lamps),
                Mc7000 | Mcx8000 => self.mc(kind, &p, i, &lamps),
                Prime4 | Prime4Plus | ScLive4 => {
                    self.engine(kind, &p, i, &lamps, active[i & 1] == i)
                }
            }
        }
    }

    pub fn invalidate(&mut self) {
        self.sent.clear();
    }

    pub fn dark(&mut self) {
        self.packets.clear();
        self.packets.extend(self.sent.keys().copied());
        self.invalidate();
    }
}
