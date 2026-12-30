//! AlphaTheta XDJ-AZ E1. The deck and browser share channel 1. Pads are
//! addressed by row, then deck, then a block of 19 notes per physical pad.
use super::{
    Gesture, Key,
    feedback::{Panel, angle},
    flx10::Wire,
};
use selecta_engine::beat;
use std::collections::BTreeMap;

const STRIPS: [[u8; 4]; 6] = [
    [17, 18, 19, 20], // Channel faders run from 0 at the top to 127 at the bottom.
    [1, 6, 12, 80],
    [2, 7, 14, 81],
    [3, 8, 15, 92],
    [4, 9, 21, 82],
    [5, 10, 22, 83],
];
const AXES: [&str; 6] = ["fader", "trim", "high", "mid", "low", "color"];

// Ch 5 buttons use Control Change. Repeated values on an axis or encoder
// are meaningful, but a second identical button press is not.
pub(super) fn cc_button(n: u8) -> bool {
    matches!(n, 70..=74 | 76 | 77 | 85..=87 | 105 | 107 | 114)
}

#[derive(Debug, Clone, Copy)]
pub(super) struct Pad {
    pub deck: u8,
    pub slot: u8,
    pub mode: u8,
    pub page: u8,
    pub shift: bool,
}

// Deck mode note, pad address within its block, Selecta bank, page.
// Outside rekordbox the Slip Loop bank sends Pad FX bank 1, page 1.
// Gate Cue has no equivalent here. Never turn it into a saved Hot Cue.
const BANKS: [(u8, u8, u8, u8); 7] = [
    (34, 0, 0, 0),
    (35, 2, 6, 0),
    (36, 4, 1, 0),
    (37, 9, 2, 0),
    (39, 13, 6, 1),
    (40, 15, 7, 0),
    (41, 17, 2, 1),
];

pub(super) fn pad(status: u8, note: u8) -> Option<Pad> {
    if !(0x95..=0x9c).contains(&status) || note >= 76 {
        return None;
    }
    let row = (status - 0x95) / 4;
    let offset = note % 19;
    let &(_, base, mode, page) = BANKS.iter().find(|&&(_, base, _, _)| {
        offset == base || offset == base + if base == 4 { 4 } else { 1 }
    })?;
    Some(Pad {
        deck: (status - 0x95) % 4,
        slot: row * 4 + note / 19,
        mode,
        page,
        shift: offset != base,
    })
}

pub(super) fn native(k: &Key, w: &Wire) -> Option<Gesture> {
    let n = k.number;
    if w.number != n || n > 127 || w.raw > 127 {
        return None;
    }
    let down = w.raw != 0;
    let mut value = w.amount;
    let mut deck = (k.status & 15).min(4);
    let mut bank = None;
    let name = match k.status {
        0x90..=0x93 => match n {
            0 => "play",
            1 => "hold",
            2 | 3 => {
                value = if n == 2 { 8. } else { -8. };
                "scan"
            }
            6 => "loopin",
            7 => "loopout",
            8 => "loop",
            10 => "memory",
            11 => "next",
            12 => "prev",
            16 => "range",
            17 => "lock",
            18 => "vinyl",
            19 => "reset",
            20 => "keysync",
            21 => "layer",
            22 => "right4",
            23 => "right16",
            24 => "left4",
            25 => "left16",
            26 => "quantize",
            30 => "syncmaster",
            31 => "sync",
            32 | 72 => "touch",
            33 | 82 => "reverse",
            34..=41 => {
                let &(_, _, mode, page) = BANKS.iter().find(|row| row.0 == n)?;
                bank = Some((mode, page));
                match n {
                    34 => "bankhot",
                    35 => "bankloop",
                    36 => "bankfx",
                    37 => "bankjump",
                    40 => "bankkey",
                    _ => "page",
                }
            }
            44 => "slip",
            50 | 51 | 95 | 97 if deck == 0 => {
                deck = 4;
                match n {
                    50 => "backview",
                    51 => "view",
                    95 => "prevpane",
                    _ => "nextpane",
                }
            }
            63 => "shift",
            67 => "four",
            68 => "eight",
            71 => "realign",
            81 => "load",
            _ => return None,
        },
        0xb0..=0xb3 => match n {
            0 => "pitch",
            // Zero is a finger release, not the beginning of the track.
            28 if down => {
                value = f64::from(w.raw - 1) / 126.;
                "needle"
            }
            33 | 34 | 38 | 41 if w.raw != 64 => {
                value = f64::from(w.raw) - 64.;
                match n {
                    33 => "bend",
                    34 => "wheel",
                    _ => "scan",
                }
            }
            79 | 96 if deck == 0 => {
                deck = 4;
                value = match w.raw {
                    1..=30 => f64::from(w.raw),
                    98..=127 => f64::from(w.raw) - 128.,
                    _ => return None,
                };
                if n == 79 { "browse" } else { "zoom" }
            }
            // A deck can return to standalone playback without unplugging.
            100 if !down => "leave",
            _ => return None,
        },
        0x95..=0x9c => {
            let p = pad(k.status, n)?;
            let prefix = if p.shift { "shiftpad" } else { "pad" };
            return Some(Gesture {
                other: None,
                target: format!("{}.{prefix}{}", char::from(b'a' + p.deck), p.slot + 1),
                value,
                down,
                bank: Some((p.mode, p.page)),
                fine: false,
            });
        }
        0xb4 => {
            if let Some((row, i)) = STRIPS
                .iter()
                .enumerate()
                .find_map(|(row, ids)| ids.iter().position(|&id| n == id).map(|i| (row, i)))
            {
                deck = i as u8;
                if row == 0 {
                    value = 1. - value;
                }
                AXES[row]
            } else {
                match n {
                    11 => "cross",
                    24 => "master",
                    25 => "booth",
                    26 => "phones",
                    27 => "blend",
                    65..=68 => {
                        deck = n - 65;
                        value = match w.raw {
                            0 => -1.,
                            64 => 0.,
                            127 => 1.,
                            _ => return None,
                        };
                        "assign"
                    }
                    91 => "beatdepth",
                    _ if w.raw != 127 => return None,
                    70..=73 => {
                        deck = n - 70;
                        "cue"
                    }
                    74 => "mastercue",
                    76 => "beatminus",
                    77 => "beatplus",
                    85 => "fxnoise",
                    86 => "fxcrush",
                    87 => "fxfilter",
                    105 => "fxspace",
                    107 => "fxdub",
                    114 => "beattoggle",
                    34..=37 | 28 | 41 => {
                        value = match n {
                            34 => 2.,
                            35 => 0.,
                            36 => 1.,
                            37 => 3.,
                            41 => 4.,
                            _ => 5.,
                        };
                        "beattarget"
                    }
                    // Match by name. The selector order differs from the DDJs.
                    55 | 43 | 54 | 53 | 50 | 57 | 46 => {
                        value = match n {
                            55 => 1., // Echo
                            43 => 3., // Spiral
                            54 => 4., // Reverb
                            53 => 5., // Trans
                            50 => 7., // Flanger
                            57 => 8., // Phaser
                            _ => 11., // Roll
                        };
                        "beatselect"
                    }
                    _ => return None,
                }
            }
        }
        _ => return None,
    };
    if !down && k.status < 0xb0 && !matches!(name, "hold" | "reverse" | "touch" | "shift") {
        return None;
    }
    let label = ["a", "b", "c", "d", "mix"][usize::from(deck)];
    Some(Gesture {
        other: None,
        target: format!("{label}.{name}"),
        value,
        down,
        bank,
        fine: w.fine,
    })
}

#[derive(Default)]
pub(super) struct Driver {
    pub packets: Vec<[u8; 3]>,
    lamps: BTreeMap<(u8, u8), u8>,
    angles: [Option<u16>; 8],
}

impl Driver {
    fn light(&mut self, status: u8, note: u8, value: u8) {
        if self.lamps.insert((status, note), value) != Some(value) {
            self.packets.push([status, note, value]);
        }
    }

    fn position(&mut self, cc: u8, degree: u16) {
        if self.angles[usize::from(cc)].replace(degree) != Some(degree) {
            // The AZ expects both halves even if just the low byte changed.
            self.packets.push([0xbd, cc, (degree >> 7) as u8]);
            self.packets.push([0xbd, cc + 0x20, (degree & 127) as u8]);
        }
    }

    pub fn draw(&mut self, p: Panel) {
        self.packets.clear();
        for id in 0u8..4 {
            let i = usize::from(id);
            let note = 0x90 + id;
            let d = p.board.decks[i];
            let cue = d.holding || d.ready() && !d.playing && (d.pos - d.marks.cue).abs() < 1.;
            for (n, on) in [
                (0, d.playing && !d.holding),
                (1, cue),
                (6, d.looping() || d.jog.pin.is_some()),
                (7, d.looping()),
                (8, d.looping()),
                (17, d.lock),
                (18, !p.bend_only[i]),
                (19, d.ready() && d.tempo_lock),
                (20, d.key_shift != 0),
                (26, p.quant[i]),
                (30, p.master(i)),
                (31, p.sync(i)),
                (33, d.jog.reverse),
                (44, d.jog.slip),
                (69, d.looping()),
                (81, d.ready()),
                (82, d.jog.reverse),
            ] {
                self.light(note, n, if on { 127 } else { 0 });
            }
            self.position(id, if d.ready() { angle(d.pos) } else { 0 });
            self.position(id + 4, if d.ready() { angle(d.marks.cue) } else { 16383 });
            for (key, offset, mode, page) in BANKS {
                let active = mode == p.modes[i] && page == p.pages[i];
                self.light(note, key, if active { 127 } else { 0 });
                if !active {
                    continue;
                }
                for slot in 0u8..8 {
                    let status = 0x95 + id + 4 * (slot / 4);
                    let n = offset + (slot % 4) * 19;
                    let tint = match mode {
                        0 if d.ready() && p.cue_bits[i] & (1 << slot) != 0 => {
                            [5, 9, 13, 21, 37, 45, 49, 57][slot as usize]
                        }
                        1 if d.pad_fx == slot + 1 => 127,
                        1 => 9,
                        2 => {
                            let backwards = p.jumps[page as usize][slot as usize] < 0;
                            if backwards ^ p.shift[i] { 41 } else { 9 }
                        }
                        6 => {
                            let beats = (1u32 << slot) as f64 / if page == 0 { 1. } else { 16. };
                            if d.looping()
                                && (d.loop_out - d.loop_in - beat(d.marks.bpm) * beats).abs() < 0.5
                            {
                                21
                            } else {
                                9
                            }
                        }
                        7 if d.ready() && selecta_engine::KEYS[slot as usize] == d.key_shift => 127,
                        7 => 37,
                        _ => 0,
                    };
                    self.light(status, n, tint);
                    self.light(status, n + if mode == 1 { 4 } else { 1 }, tint);
                }
            }
        }
    }

    pub fn invalidate(&mut self) {
        self.lamps.clear();
        self.angles.fill(None);
    }
    pub fn dark(&mut self) {
        self.packets.clear();
        for &(status, note) in self.lamps.keys() {
            self.packets.push([status, note, 0]);
        }
        for cc in 0u8..8 {
            if self.angles[cc as usize].is_some() {
                self.position(cc, if cc < 4 { 0 } else { 16383 });
            }
        }
        self.invalidate();
    }
}
