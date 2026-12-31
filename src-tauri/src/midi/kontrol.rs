//! Native Instruments Traktor Kontrol S2 MK3 and S4 MK3. Both are USB HID, not
//! MIDI. runtime/hid.rs turns their reports into the channel messages named
//! here, so assignments, checks and pickup work as on any other controller.
//! See docs/ORIGINS.md for the report references.
use super::{Gesture, Key, feedback::Panel, flx10::Wire};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Kind {
    S2Mk3,
    S4Mk3,
}
use Kind::*;

const DECK: [&str; 4] = ["a", "b", "c", "d"];
const SIDE: [&str; 2] = ["left", "right"];

// Channels 1 to 4 are mixer strips, 5 and 6 the two sides, 16 the rest.
pub(super) const STRIP: u8 = 0x90;
pub(super) const HAND: u8 = 0x94;
pub(super) const DESK: u8 = 0x9f;
pub(super) const STRIP_AXIS: u8 = 0xb0;
pub(super) const HAND_AXIS: u8 = 0xb4;
pub(super) const DESK_AXIS: u8 = 0xbf;

// Notes on a side.
pub(super) const PLAY: u8 = 0;
pub(super) const CUE: u8 = 1;
pub(super) const SYNC: u8 = 2;
pub(super) const LOCK: u8 = 3;
pub(super) const SHIFT: u8 = 4;
pub(super) const TOUCH: u8 = 5;
pub(super) const SLIP: u8 = 6;
pub(super) const REVERSE: u8 = 7;
pub(super) const LOAD: u8 = 8;
pub(super) const LOOP: u8 = 9;
pub(super) const HALF: u8 = 10;
pub(super) const DOUBLE: u8 = 11;
pub(super) const JUMP_BACK: u8 = 12;
pub(super) const JUMP_AHEAD: u8 = 13;
pub(super) const HOT_CUES: u8 = 14;
pub(super) const SAMPLES: u8 = 15;
pub(super) const LEADER: u8 = 16;
pub(super) const VINYL: u8 = 17;
/// Eight pads, then the same eight with Shift.
pub(super) const PADS: u8 = 32;
pub(super) const SHIFT_PADS: u8 = 40;
// Note on a strip.
pub(super) const PHONES: u8 = 0;
// Notes for the whole desk.
pub(super) const BACK: u8 = 0;
pub(super) const FX: u8 = 1;
pub(super) const DECKS: u8 = 28;
// Control changes. The least significant half of a position is 32 higher.
pub(super) const BROWSE: u8 = 1;
pub(super) const TEMPO: u8 = 8;
pub(super) const TRIM: u8 = 9;
pub(super) const HIGH: u8 = 10;
pub(super) const MID: u8 = 11;
pub(super) const LOW: u8 = 12;
pub(super) const COLOR: u8 = 13;
pub(super) const FADER: u8 = 14;
pub(super) const CROSS: u8 = 16;
pub(super) const BLEND: u8 = 17;
pub(super) const SAMPLER: u8 = 18;
/// Steps from 64 on the side's own channel, like the DDJ wheels.
pub(super) const WHEEL: u8 = 34;

const HAND_NOTES: [&str; 18] = [
    "play",
    "hold",
    "sync",
    "lock",
    "shift",
    "touch",
    "slip",
    "reverse",
    "load",
    "loop",
    "half",
    "double",
    "left4",
    "right4",
    "bankhot",
    "banksampler",
    "syncmaster",
    "vinyl",
];
const DESK_NOTES: [&str; 6] = [
    "backview", "fxfilter", "fxspace", "fxdub", "fxcrush", "fxnoise",
];
const STRIP_AXES: [&str; 6] = ["trim", "high", "mid", "low", "color", "fader"];
const DESK_AXES: [&str; 3] = ["cross", "blend", "samplelevel"];

pub(super) fn detect(label: &str) -> Option<Kind> {
    [S2Mk3, S4Mk3].into_iter().find(|k| k.label() == label)
}

impl Kind {
    pub(super) fn name(self) -> &'static str {
        match self {
            S2Mk3 => "S2MK3",
            S4Mk3 => "S4MK3",
        }
    }
    /// In MIDI mode the S2 MK3 is a port of its own with other messages.
    pub(super) fn label(self) -> &'static str {
        match self {
            S2Mk3 => "Traktor Kontrol S2 MK3 (HID)",
            S4Mk3 => "Traktor Kontrol S4 MK3 (HID)",
        }
    }
    pub(super) fn decks(self) -> usize {
        match self {
            S2Mk3 => 2,
            S4Mk3 => 4,
        }
    }
    pub(super) fn selector(self, status: u8, note: u8) -> bool {
        self == S4Mk3 && status == DESK && (DECKS..DECKS + 4).contains(&note)
    }
    /// Positions that arrive as two halves.
    pub(super) fn paired(self, status: u8, n: u8) -> bool {
        match status {
            0xb0..=0xb3 => usize::from(status & 3) < self.decks() && (TRIM..=FADER).contains(&n),
            0xb4 | 0xb5 => n == TEMPO,
            DESK_AXIS => n == CROSS || self == S2Mk3 && matches!(n, BLEND | SAMPLER),
            _ => false,
        }
    }
    fn button(self, status: u8, n: u8) -> Option<(&'static str, &'static str)> {
        let (deck, at) = (usize::from(status & 3), usize::from(n));
        let only = match (status, n) {
            (DESK, 0..DECKS) => n != FX + 4 || self == S4Mk3,
            (DESK, _) => self.selector(status, n),
            (_, LOCK) => self == S2Mk3,
            (_, LEADER | VINYL) => self == S4Mk3,
            _ => true,
        };
        let found = match status {
            0x90..=0x93 => (n == PHONES && deck < self.decks()).then_some((DECK[deck], "cue")),
            0x94 | 0x95 => HAND_NOTES.get(at).map(|action| (SIDE[deck & 1], *action)),
            DESK if n >= DECKS => DECK
                .get(at - usize::from(DECKS))
                .map(|deck| (*deck, "layer")),
            DESK => DESK_NOTES.get(at).map(|action| ("mix", *action)),
            _ => None,
        };
        found.filter(|_| only)
    }
    fn axis(self, status: u8, n: u8) -> Option<(&'static str, &'static str)> {
        let deck = usize::from(status & 3);
        match (status, n) {
            (0xb0 | 0xb1, WHEEL) => return Some((SIDE[deck], "wheel")),
            (DESK_AXIS, BROWSE) => return Some(("mix", "browse")),
            _ if !self.paired(status, n) => return None,
            _ => {}
        }
        Some(match status {
            0xb0..=0xb3 => (DECK[deck], STRIP_AXES[usize::from(n - TRIM)]),
            DESK_AXIS => ("mix", DESK_AXES[usize::from(n - CROSS)]),
            _ => (SIDE[deck & 1], "pitch"),
        })
    }
    pub(super) fn native(self, k: &Key, w: &Wire) -> Option<Gesture> {
        let n = k.number;
        if w.number != n || n > 127 || w.raw > 127 {
            return None;
        }
        let gesture = |target, value| Gesture {
            target,
            value,
            down: w.raw != 0,
            bank: None,
            fine: w.fine,
            other: None,
        };
        if matches!(k.status, 0x94 | 0x95) && (PADS..SHIFT_PADS + 8).contains(&n) {
            let side = SIDE[usize::from(k.status & 1)];
            let action = if n < SHIFT_PADS { "pad" } else { "shiftpad" };
            return Some(gesture(format!("{side}.{action}{}", n % 8 + 1), w.amount));
        }
        let button = k.status < STRIP_AXIS;
        let (side, action) = if button {
            self.button(k.status, n)
        } else {
            self.axis(k.status, n)
        }?;
        let value = match action {
            "wheel" | "browse" => f64::from(w.raw) - 64.,
            _ => w.amount,
        };
        let held = matches!(action, "hold" | "touch" | "shift" | "reverse");
        let nothing = if button {
            w.raw == 0 && !held
        } else {
            matches!(action, "wheel" | "browse") && value == 0.
        };
        (!nothing).then(|| gesture(format!("{side}.{action}"), value))
    }
}

/// Byte positions in output report 0x80, counting its number.
struct Lamps {
    /// Play, Cue, Sync, Hot cues, Samples, Slip on each side.
    side: [[u8; 6]; 2],
    pads: [u8; 2],
    phones: &'static [u8],
    fx: &'static [u8],
    /// A button's dim backlight. Two steps up is lit.
    white: u8,
}
const S2: Lamps = Lamps {
    side: [[12, 11, 9, 7, 8, 2], [51, 50, 48, 46, 47, 41]],
    pads: [13, 52],
    phones: &[26, 27],
    fx: &[22, 23, 24, 25],
    white: 0x7c,
};
const S4: Lamps = Lamps {
    side: [[56, 9, 15, 10, 58, 62], [67, 32, 38, 33, 69, 73]],
    pads: [1, 24],
    phones: &[78, 82, 86, 90],
    // Filter comes last.
    fx: &[55, 51, 52, 53, 54],
    white: 0x44,
};
const S2_LOCK: [u8; 2] = [10, 49];
/// Leader and vinyl buttons, then the first of two deck buttons, on each side.
const S4_SIDE: [[u8; 3]; 2] = [[16, 17, 13], [39, 40, 36]];

// Palette entries are a hue times four plus a brightness from 0 to 3.
const ORANGE: u8 = 14;
const GREEN: u8 = 30;
const BLUE: u8 = 46;
const PURPLE: u8 = 50;
const WHITE: u8 = 70;

fn pad(p: &Panel, i: usize, slot: usize) -> u8 {
    let page = usize::from(p.pages[i].min(1));
    let d = &p.board.decks[i];
    match p.modes[i] {
        0 if d.ready() && p.cue_bits[i] & (1 << (slot + 8 * page)) != 0 => BLUE,
        0 => 0,
        2 if p.jumps[page][slot] < 0 => ORANGE,
        2 | 6 => GREEN,
        3 => PURPLE,
        _ => WHITE,
    }
}

/// Sends `[0x90, byte, value]`. The HID output keeps the whole report.
pub(super) struct Driver {
    pub packets: Vec<[u8; 3]>,
    pub active: [usize; 2],
    last: BTreeMap<u8, u8>,
}
impl Default for Driver {
    fn default() -> Self {
        Self {
            packets: vec![],
            active: [0, 1],
            last: BTreeMap::new(),
        }
    }
}
impl Driver {
    fn send(&mut self, lamp: u8, value: u8) {
        if self.last.insert(lamp, value) != Some(value) {
            self.packets.push([0x90, lamp, value]);
        }
    }
    pub fn draw(&mut self, kind: Kind, p: Panel) {
        self.packets.clear();
        let lamps = match kind {
            S2Mk3 => &S2,
            S4Mk3 => &S4,
        };
        let lit = |on| lamps.white + if on { 2 } else { 0 };
        let mut active = self.active;
        // Check controls selects a test deck directly, outside live routing.
        if p.sources.is_none()
            && let Some(test) = p.lead.filter(|&i| i < kind.decks())
        {
            active[test & 1] = test;
        }
        for (side, i) in active.into_iter().enumerate() {
            let d = &p.board.decks[i];
            let states = [
                d.playing && !d.holding,
                d.holding || d.ready() && !d.playing && (d.pos - d.marks.cue).abs() < 1.,
                p.sync(i),
                p.modes[i] == 0,
                p.modes[i] == 3,
                d.jog.slip,
            ];
            for (lamp, on) in lamps.side[side].into_iter().zip(states) {
                self.send(lamp, lit(on));
            }
            for slot in 0..8u8 {
                self.send(lamps.pads[side] + slot, pad(&p, i, slot.into()));
            }
            if kind == S2Mk3 {
                self.send(S2_LOCK[side], lit(d.lock));
                continue;
            }
            let [leader, vinyl, decks] = S4_SIDE[side];
            self.send(leader, lit(p.master(i)));
            self.send(vinyl, lit(!p.bend_only[i]));
            self.send(decks, lit(i < 2));
            self.send(decks + 1, lit(i >= 2));
        }
        for (i, &lamp) in lamps.phones.iter().enumerate() {
            self.send(lamp, lit(p.phones.cue[i]));
        }
        for (n, &lamp) in lamps.fx.iter().enumerate() {
            // The fifth button is Noise, past Pitch in the list of effects.
            let fx = [1, 2, 3, 4, 6][n];
            self.send(lamp, lit(p.board.fx.index() == fx));
        }
    }
    pub fn invalidate(&mut self) {
        self.last.clear();
    }
    pub fn dark(&mut self) {
        self.packets.clear();
        self.packets
            .extend(self.last.keys().map(|&lamp| [0x90, lamp, 0]));
        self.invalidate();
    }
}
