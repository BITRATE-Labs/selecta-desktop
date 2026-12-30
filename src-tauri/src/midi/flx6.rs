//! DDJ-FLX6 and DDJ-FLX6-GT. Manufacturer MIDI list E1, pp. 1-10.
//! The numbers below follow each direction's hexadecimal column. Hardware
//! pad mode is part of the message, not the last page painted by the UI.
use super::{Gesture, Instant, Key, Preferences, feedback::Panel, flx10::Wire};
use selecta_engine::{DECKS, HZ, KEYS, beat};
use std::{collections::HashMap, time::Duration};

pub fn matches_port(label: &str) -> bool {
    let id: String = label
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_uppercase())
        .collect();
    let id = id.trim_start_matches(|c: char| c.is_ascii_digit());
    let Some(tail) = id.strip_prefix("DDJFLX6") else {
        return false;
    };
    matches!(
        tail.strip_prefix("GT").unwrap_or(tail),
        "" | "IN" | "OUT" | "MIDI" | "MIDIIN" | "MIDIOUT"
    )
}

// Only the documented MSBs. In particular, B4/B5 08 and 28 are two
// independent relative controls. No two Merge FX turns form a 14-bit CC.
fn paired(status: u8, n: u8) -> bool {
    match status {
        0xb0..=0xb3 => matches!(n, 0 | 5 | 4 | 7 | 11 | 15 | 19),
        0xb4 | 0xb5 => matches!(n, 2 | 4 | 6),
        0xb6 => matches!(n, 5 | 8 | 9 | 12 | 13 | 23..=26 | 31),
        _ => false,
    }
}

#[derive(Default)]
pub(super) struct Decoder {
    high: HashMap<(u8, u8), (u8, Instant)>,
    sampler: bool,
}

impl Decoder {
    pub(super) fn reset(&mut self) {
        // Clearing a partial control message must not change the physical
        // sampler selector when the user exits Learn or calibration.
        self.high.clear();
    }
    pub(super) fn sampler(&self) -> bool {
        self.sampler
    }

    pub(super) fn decode(&mut self, status: u8, n: u8, v: u8, now: Instant) -> Option<Wire> {
        if n > 127 || v > 127 {
            return None;
        }
        if (status, n) == (0x93, 0x0d) && matches!(v, 0 | 127) {
            // E1 3-1 sends switch *state*. Do not carry a half-fader from
            // an old destination into a different mix.
            let sampler = v == 127;
            if self.sampler != sampler {
                self.high.retain(|&(s, c), _| {
                    !matches!((s, c), (0xb3, 4 | 7 | 11 | 15 | 19) | (0xb6, 26))
                });
                self.sampler = sampler;
            }
        }
        if (0x90..=0x93).contains(&status) && n == 60 && v == 0 {
            // A tempo gesture cannot span a change of the physical layer.
            self.high.remove(&(status + 0x20, 0));
            self.high.remove(&(status + 0x20, 5));
        }
        if paired(status, n) {
            self.high.insert((status, n), (v, now));
            return None;
        }
        if n >= 32 && paired(status, n - 32) {
            let (msb, at) = self.high.remove(&(status, n - 32))?;
            if now.checked_duration_since(at)? > Duration::from_millis(60) {
                return None;
            }
            let sample = (u16::from(msb) << 7) | u16::from(v);
            return Some(Wire {
                number: n - 32,
                raw: msb,
                amount: f64::from(sample) / 16383.,
                fine: true,
            });
        }
        Some(Wire::plain(n, v))
    }

    pub(super) fn native(&self, k: &Key, w: &Wire) -> Option<Gesture> {
        if self.sampler {
            match (k.status, k.number) {
                (0xb3, 19) => return Some(gesture(4, "samplelevel", w)),
                (0x93, 84 | 104) if w.raw > 0 => return Some(gesture(4, "samplecue", w)),
                // The sampler has no EQ strip, trim, filter or fader start.
                // Never use the live deck as a fallback for a missing control.
                (0xb3, 4 | 7 | 11 | 15) | (0xb6, 26) | (0x93, 82 | 102) => return None,
                _ => {}
            }
        }
        native(k, w)
    }
}

pub(super) fn continuous(k: &Key) -> bool {
    matches!(
        (k.status, k.number),
        (0x90..=0x93, 60) | (0x93, 13) | (0x94 | 0x95, 20 | 28..=31 | 112..=114)
    )
}

fn gesture(side: usize, action: &str, w: &Wire) -> Gesture {
    let label = ["a", "b", "c", "d", "mix"][side];
    Gesture {
        other: None,
        target: format!("{label}.{action}"),
        down: w.amount > 0.,
        value: w.amount,
        bank: None,
        fine: w.fine,
    }
}

// FLX6's physical 0x50 row is Key Shift. The app's bank 5 is a separate
// effects page. Hardware row 0x70 is SP Scratch, which has no equivalent.
const BANKS: [(u8, u8, u8); 7] = [
    // (hardware pad group, engine bank, mode LED)
    (0, 0, 0x1b),
    (1, 1, 0x1e),
    (2, 2, 0x20),
    (3, 3, 0x22),
    (4, 4, 0x69),
    (5, 7, 0x6f),
    (6, 6, 0x6d),
];

fn browser_button(n: u8, side: &mut usize) -> Option<&'static str> {
    Some(match n {
        98 | 99 => "mastercue",
        65 => "browsepush",
        101 => "backview",
        66 | 104 => "nextpane",
        102 => "prevpane",
        122 => "view",
        103 => "fullview",
        70..=73 => {
            *side = usize::from(n - 70);
            "load"
        }
        88 | 89 | 96 | 97 => {
            *side = usize::from(if n < 96 { n - 88 } else { n - 94 });
            "copydeck"
        }
        124 | 125 => {
            *side = usize::from(n - 124);
            "dual"
        }
        _ => return None,
    })
}

/// Default routing for reference labels. Use Decoder::native for live input.
pub fn native(k: &Key, w: &Wire) -> Option<Gesture> {
    let n = k.number;
    if n > 127 || w.raw > 127 || w.number != n {
        return None;
    }
    let down = w.raw != 0;
    let mut side = usize::from((k.status & 15).min(4));
    let mut value = w.amount;
    let name = match k.status {
        0x90..=0x93 => match n {
            11 => "play",
            71 => "return",
            12 => "hold",
            72 => "start",
            63 => "shift",
            54 | 103 => "touch",
            60 if down => "layer",
            60 => "leave",
            114 if side >= 2 => {
                side -= 2;
                "layerkey"
            }
            23 => "vinyl",
            16 => "loopin",
            20 => "four",
            76 => "half",
            17 => "loopout",
            119 => "double",
            77 | 80 => "loop",
            81 => "prev",
            83 => "next",
            97 => "prevhot",
            98 => "nexthot",
            61 => "memory",
            88 => "sync",
            93 => "realign",
            92 => "syncmaster",
            96 => "range",
            84 | 104 => "cue",
            102 => "faderplay",
            82 => "fadercue",
            27 => "bankhot",
            30 => "bankfx",
            32 => "bankjump",
            34 => "banksampler",
            105 => "bankkeyboard",
            107 => "bankkey",
            109 => "bankloop",
            _ => return None,
        },
        0xb0..=0xb3 => match n {
            0 => "pitch",
            // E1 1-17R duplicates deck 3 on the shifted deck 2 row.
            // Never guess the deck for that pair. Normal pitch is independent.
            5 if matches!(side, 0 | 3) => "pitch",
            4 => "trim",
            7 => "high",
            11 => "mid",
            15 => "low",
            19 => "fader",
            33..=35 | 38 | 41 => {
                value = f64::from(w.raw) - 64.;
                if value == 0. {
                    return None;
                }
                match n {
                    33 | 35 => "bend",
                    34 => "wheel",
                    38 => "scan",
                    _ => "beatwheel",
                }
            }
            _ => return None,
        },
        0x94 | 0x95 => match n {
            6 | 102 => "beatminus",
            7 | 107 => "beatplus",
            67 | 71..=73 => "beattoggle",
            112..=114 => {
                // Six slots on the controller select the first six entries
                // on Selecta's single Beat FX bus. Ignore the old OFF.
                value = f64::from((k.status - 0x94) * 3 + n - 112);
                "beatselect"
            }
            20 | 28..=31 => {
                value = if n == 20 { 4. } else { f64::from(n - 28) };
                "beattarget"
            }
            _ => return None,
        },
        0xb4 | 0xb5 if matches!(n, 2 | 4 | 6) => "beatdepth",
        0x96 => browser_button(n, &mut side)?,
        0xb6 => match n {
            5 => "miclevel",
            8 => "master",
            9 => "booth",
            12 => "blend",
            13 => "phones",
            23..=26 => {
                side = usize::from(n - 23);
                "color"
            }
            31 => "cross",
            64 | 100 => {
                let delta = match w.raw {
                    1..=63 => i16::from(w.raw),
                    65..=127 => i16::from(w.raw) - 128,
                    _ => return None,
                };
                value = f64::from(delta);
                if n == 100 { "zoom" } else { "browse" }
            }
            _ => return None,
        },
        0x97..=0x9e if n % 16 < 8 => {
            let (_, bank, _) = *BANKS.iter().find(|&&(group, _, _)| group == n / 16)?;
            let offset = k.status - 0x97;
            let prefix = if offset.is_multiple_of(2) {
                "pad"
            } else {
                "shiftpad"
            };
            let mut g = gesture(
                usize::from(offset / 2),
                &format!("{prefix}{}", n % 8 + 1),
                w,
            );
            g.bank = Some((bank, 0));
            return Some(g);
        }
        _ => return None,
    };
    if k.status < 0xb0
        && !down
        && !matches!(name, "hold" | "touch" | "shift" | "leave" | "layerkey")
    {
        return None;
    }
    Some(Gesture {
        other: None,
        value,
        ..gesture(side, name, w)
    })
}

// In E1 3-11 the five segments have discrete thresholds. Pick the lowest
// code for each segment. The dBFS scale is a Selecta choice.
fn meter(peak: f32) -> u8 {
    if !peak.is_finite() || peak <= 0. {
        return 0;
    }
    let db = 20. * peak.log10();
    [
        (-30., 0x26),
        (-18., 0x41),
        (-9., 0x57),
        (-3., 0x65),
        (0., 0x77),
    ]
    .into_iter()
    .rev()
    .find_map(|(floor, value)| (db >= floor).then_some(value))
    .unwrap_or(0)
}

fn lamp(on: bool) -> u8 {
    if on { 127 } else { 0 }
}

const UNSEEN: u8 = u8::MAX;

pub struct Driver {
    // Note and CC addresses live in distinct rows, even on one channel.
    previous: Box<[[u8; 128]; 32]>,
    flash: [u32; DECKS],
    hold: [u8; DECKS],
    bank: [u8; DECKS],
    sampler: bool,
    pub packets: Vec<[u8; 3]>,
}

impl Default for Driver {
    fn default() -> Self {
        Self {
            previous: Box::new([[UNSEEN; 128]; 32]),
            flash: [0; DECKS],
            hold: [0; DECKS],
            bank: [UNSEEN; DECKS],
            sampler: false,
            packets: Vec::with_capacity(180),
        }
    }
}

impl Driver {
    pub fn set_sampler(&mut self, enabled: bool) {
        self.sampler = enabled;
    }

    pub fn invalidate(&mut self) {
        self.previous.fill([UNSEEN; 128]);
        self.bank.fill(UNSEEN);
        self.hold.fill(0);
        self.flash.fill(0);
    }

    fn send(&mut self, status: u8, number: u8, value: u8) {
        debug_assert!(number <= 127 && value <= 127);
        let row = usize::from((status & 15) + if status >= 0xb0 { 16 } else { 0 });
        let last = &mut self.previous[row][number as usize];
        if *last != value {
            *last = value;
            self.packets.push([status, number, value]);
        }
    }

    pub fn draw(&mut self, p: Panel, _prefs: Preferences) {
        self.packets.clear();
        for button in [98, 99] {
            self.send(0x96, button, lamp(p.phones.master));
        }
        // E1 2-3 and 2-4 have no documented LED pattern below 1/4 beat.
        let step = p.board.beat_fx.step;
        if (2..=8).contains(&step) {
            for status in [0xb4, 0xb5] {
                self.send(status, 0x64, step + 1);
            }
        }

        for (i, d) in p.board.decks.iter().take(4).enumerate() {
            let number = i as u8;
            let channel = 0x90 + number;
            let sampler = i == 3 && self.sampler;
            let cue = if sampler {
                p.phones.sampler
            } else {
                p.phones.cue[i]
            };
            let at_cue = d.ready() && !d.playing && (d.pos - d.marks.cue).abs() < 1.;
            for (n, on) in [
                (11, d.playing && !d.holding),
                (71, d.playing && !d.holding),
                (12, d.holding || at_cue),
                (72, d.holding || at_cue),
                (16, d.jog.pin.is_some() || d.looping()),
                (76, d.looping()),
                (17, d.looping()),
                (119, d.looping()),
                (88, p.sync(i)),
                (93, p.sync(i)),
                (92, p.master(i)),
                (84, cue),
                (104, cue),
            ] {
                self.send(channel, n, lamp(on));
            }
            // E1 1-16L prints the same shifted lamp for decks 1 and 3.
            // Their normal Master lamps remain individually addressable.
            if i % 2 == 1 {
                self.send(channel, 96, lamp(p.master(i)));
            }
            // The panel has no sampler meter. Do not display deck D's
            // unrelated level on a strip controlling the sampler.
            self.send(
                0xb0 + number,
                2,
                if sampler { 0 } else { meter(p.level[i]) },
            );
            let angle = if d.ready() {
                1 + ((d.pos / (HZ * 1.8) * 72.).floor() as u64 % 72) as u8
            } else {
                0
            };
            self.send(0xbb, number, angle);

            let mode = p.modes[i];
            for (_, bank, n) in BANKS {
                self.send(channel, n, lamp(mode == bank));
            }
            // Shifted Sampler would select SP Scratch, absent from the app.
            self.send(channel, 0x6b, 0);
            let Some(&(group, _, _)) = BANKS.iter().find(|&&(_, bank, _)| bank == mode) else {
                self.bank[i] = UNSEEN;
                continue;
            };
            let status = 0x97 + 2 * number;
            let base = group << 4;
            if self.bank[i] != mode {
                self.bank[i] = mode;
                self.hold[i] = 0;
                for channel in [status, status + 1] {
                    let start = base as usize;
                    self.previous[(channel & 15) as usize][start..start + 8].fill(UNSEEN);
                }
            }
            if self.flash[i] != p.flash[i] {
                self.flash[i] = p.flash[i];
                self.hold[i] = 4;
            }
            for slot in 0..8u8 {
                let active = match mode {
                    0 => p.cue_bits[i] & (1 << slot) != 0,
                    1 => d.pad_fx == slot + 1,
                    3 => p.board.sampler.mask & (1 << slot) != 0,
                    4 => d.key_pad == slot + 1,
                    6 => {
                        d.looping()
                            && (d.loop_out
                                - d.loop_in
                                - beat(d.marks.bpm) * f64::from(1u32 << slot))
                            .abs()
                                < 0.5
                    }
                    7 => d.ready() && d.key_shift == KEYS[slot as usize],
                    _ => false,
                };
                let flash = self.hold[i] > 0 && p.flash[i] % 16 == u32::from(slot) + 1;
                for st in [status, status + 1] {
                    self.send(st, base + slot, lamp(active || flash));
                }
            }
            self.hold[i] = self.hold[i].saturating_sub(1);
        }
    }

    pub fn dark(&mut self) {
        self.packets.clear();
        for (i, row) in self.previous.iter().enumerate() {
            let status = if i < 16 {
                0x90 + i as u8
            } else {
                0xb0 + (i - 16) as u8
            };
            for (n, &v) in row.iter().enumerate() {
                // Beat indicator accepts timing codes only, no off command.
                if v != UNSEEN && v != 0 && !matches!((status, n), (0xb4 | 0xb5, 0x64)) {
                    self.packets.push([status, n as u8, 0]);
                }
            }
        }
        self.invalidate();
    }
}
