//! E1 data bytes for the deck lights, colour buttons and jog screens.
//! Send a pair together even when only the low seven bits changed.
use super::Preferences;
use selecta_engine::{Board, DECKS, HZ, Phones, beat};

#[derive(Default, Clone, Copy, serde::Deserialize)]
#[serde(default)]
pub struct Panel {
    pub board: Board,
    pub phones: Phones,
    pub level: [f32; DECKS],
    pub external: [bool; DECKS],
    pub key: [u8; DECKS],
    pub cue_bits: [u16; DECKS],
    pub modes: [u8; DECKS],
    pub jumps: [[i16; 8]; 2],
    pub shift: [bool; DECKS],
    pub pages: [u8; DECKS],
    pub quant: [bool; DECKS],
    pub lead: Option<usize>,
    #[serde(skip)]
    pub sources: Option<[usize; 4]>,
    pub flash: [u32; DECKS],
    pub camelot: bool,
    pub guidance: bool,
    /// 0 in use. 1 to 5 pick a KEY_STEPS row for the jog key check.
    pub key_step: u8,
    pub time: [Option<bool>; DECKS],
    pub bend_only: [bool; DECKS],
    /// Dark half of a blinking lamp.
    pub blink: bool,
}
/// Which of the three places that can carry the notation ask for Camelot.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Notation {
    /// Note 5B on channel 16. E1 page 7, status column.
    pub shared: bool,
    /// Note 5B on the deck's channel. The same E1 row, channel column.
    pub deck: bool,
    /// Bit 7 of the key byte in the HID state packet.
    pub hid: bool,
}
const fn notation(shared: bool, deck: bool, hid: bool) -> Notation {
    Notation { shared, deck, hid }
}
/// Every combination the jog key check shows, in order. Step 1 is what 0.7.12 sent.
pub const KEY_STEPS: [Notation; 5] = [
    notation(true, false, true),
    notation(false, true, true),
    notation(true, true, true),
    notation(false, false, true),
    notation(true, true, false),
];
impl Panel {
    pub fn master(&self, i: usize) -> bool {
        self.lead == Some(self.sources.map_or(i, |s| s[i]))
    }
    /// Draw in physical channel order. Work from a copy so a swap, a cycle,
    /// or two mirrored strips always see the same instant of the mix.
    pub fn project(&mut self, slots: [usize; 4]) {
        self.sources = Some(slots);
        if slots == [0, 1, 2, 3] {
            return;
        }
        project(&mut self.board.decks, slots);
        project(&mut self.phones.cue, slots);
        project(&mut self.level, slots);
        project(&mut self.external, slots);
        project(&mut self.key, slots);
        project(&mut self.cue_bits, slots);
        project(&mut self.modes, slots);
        project(&mut self.shift, slots);
        project(&mut self.pages, slots);
        project(&mut self.quant, slots);
        project(&mut self.flash, slots);
        project(&mut self.time, slots);
        project(&mut self.bend_only, slots);
    }
    /// Lit with Sync on, blinking while a hand has the deck off the beat.
    pub fn sync(&self, i: usize) -> bool {
        let d = &self.board.decks[i];
        if d.loose { !self.blink } else { d.sync }
    }
    pub fn notation(&self) -> Notation {
        let on = self.camelot;
        KEY_STEPS
            .get(usize::from(self.key_step).wrapping_sub(1))
            .copied()
            .unwrap_or(notation(on, on, on))
    }
}
pub(super) fn project<T: Copy>(values: &mut [T; DECKS], slots: [usize; 4]) {
    let channels = slots.map(|i| values[i]);
    values[..4].copy_from_slice(&channels);
}
pub fn key(raw: &str) -> u8 {
    let s = raw
        .split_whitespace()
        .collect::<String>()
        .replace('♯', "#")
        .replace('♭', "b");
    if let Some(w) = s.strip_suffix(['A', 'a', 'B', 'b'])
        && let Ok(circle) = w.parse::<u8>()
    {
        let Some(i) = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1]
            .iter()
            .position(|n| *n == circle)
        else {
            return 0;
        };
        return 1 + i as u8 * 2 + u8::from(s.ends_with(['A', 'a']));
    }
    // Open Key, as other DJ software tags it. 1m is A minor, or 8A.
    if let Some(w) = s.strip_suffix(['m', 'd'])
        && let Ok(n @ 1..=12) = w.parse::<u8>()
    {
        let letter = if s.ends_with('m') { 'A' } else { 'B' };
        return key(&format!("{}{letter}", (n + 6) % 12 + 1));
    }
    let mut iter = s.chars();
    let Some(first) = iter.next() else { return 0 };
    let mut pitch = match first.to_ascii_uppercase() {
        'C' => 0,
        'D' => 2,
        'E' => 4,
        'F' => 5,
        'G' => 7,
        'A' => 9,
        'B' => 11,
        _ => return 0,
    };
    let mut rest = iter.as_str();
    if let Some(r) = rest.strip_prefix('b') {
        pitch += 11;
        rest = r;
    } else if let Some(r) = rest.strip_prefix('#') {
        pitch += 1;
        rest = r;
    }
    let minor = match rest.to_ascii_lowercase().as_str() {
        "" | "maj" | "major" => false,
        "m" | "min" | "minor" => rest != "M",
        _ => return 0,
    };
    1 + 2 * ((pitch + if minor { 3 } else { 0 }) % 12) + u8::from(minor)
}
pub(super) fn angle(pos: f64) -> u16 {
    ((pos / HZ * 200.).round() as u64 % 360) as u16
}
fn light(on: bool) -> u8 {
    if on { 127 } else { 0 }
}
fn meter(peak: f32) -> u8 {
    ((20. * peak.max(0.00001).log10() + 48.) * (127. / 48.))
        .round()
        .clamp(0., 127.) as u8
}
const KEY_REFRESH: u8 = 64; // frames of 32 ms
pub struct Driver {
    seen: Box<[[u16; 128]; 32]>,
    flash: [u32; DECKS],
    hold: [u8; DECKS],
    levels: [u8; DECKS],
    pad_page: [u8; DECKS],
    notation: Notation,
    age: u8,
    pub packets: Vec<[u8; 3]>,
}
impl Default for Driver {
    fn default() -> Self {
        Self {
            seen: Box::new([[u16::MAX; 128]; 32]),
            flash: [0; DECKS],
            hold: [0; DECKS],
            levels: [0; DECKS],
            pad_page: [255; DECKS],
            notation: Notation::default(),
            age: 0,
            packets: Vec::with_capacity(420),
        }
    }
}
impl Driver {
    pub fn invalidate(&mut self) {
        self.seen.fill([u16::MAX; 128]);
        self.flash.fill(0);
        self.hold.fill(0);
        self.levels.fill(0);
        self.pad_page.fill(255)
    }
    fn send(&mut self, status: u8, number: u8, value: u8) {
        let row = usize::from((status & 15) + if status >= 0xb0 { 16 } else { 0 });
        let prior = &mut self.seen[row][number as usize];
        if *prior != value as u16 {
            *prior = value as u16;
            self.packets.push([status, number, value]);
        }
    }
    fn wide(&mut self, number: u8, value: u16) {
        let prior = &mut self.seen[31][number as usize];
        if *prior != value {
            *prior = value;
            self.packets.push([0xbf, number, (value >> 7) as u8]);
            self.packets.push([0xbf, number + 32, (value & 127) as u8]);
        }
    }
    pub fn draw(&mut self, p: Panel, pref: Preferences) {
        self.packets.clear();
        let b = p.board;
        // The screens change mode after the port opens and can drop a flag sent
        // once. Repeat it about every two seconds, and send the key after it
        // so a loaded deck is drawn again in the new notation.
        let notation = p.notation();
        self.age = (self.age + 1) % KEY_REFRESH;
        if self.age == 0 || self.notation != notation {
            self.notation = notation;
            self.seen[15][0x5b] = u16::MAX;
            for i in 0..4 {
                self.seen[i][0x5b] = u16::MAX;
                self.seen[16 + i][0x49] = u16::MAX;
            }
        }
        // E1 lists the format on MIDI channels 1 to 4, like the key itself, but
        // with status 9F. Send both readings of that row. During the check they
        // can differ: clear one before setting the other, so screens that take
        // the note on any channel still end up in Camelot.
        if !notation.shared {
            self.send(0x9f, 0x5b, 0);
        }
        for i in 0..4 {
            self.send(0x90 | i, 0x5b, light(notation.deck));
        }
        if notation.shared {
            self.send(0x9f, 0x5b, 127);
        }
        // Mirror the monitor state on the unshifted M9 note. E1 does not
        // document lamp reception, so never infer monitor state from the LED.
        self.send(0x96, 99, light(p.phones.master));
        self.send(0x96, 105, light(p.phones.sampler));
        self.send(0x96, 110, light(p.phones.sampler));
        for (n, fx) in [2, 3, 4, 5, 6, 1].into_iter().enumerate() {
            // E1 has independent feedback addresses for shifted controls.
            // Mirror the current selection without manufacturing a second input.
            let active = light(b.fx.index() == fx);
            self.send(0x96, n as u8, active);
            self.send(0x96, 8 + n as u8, active);
        }
        self.send(0x94, 71, light(b.beat_fx.on));
        self.send(0x94, 67, light(b.beat_fx.on));
        for (n, bit) in [(27, 2), (28, 1), (29, 4)] {
            self.send(
                0x96,
                n,
                light(selecta_engine::parts::overlaps(b.beat_fx.parts, bit)),
            );
            self.send(0x96, n + 3, light(b.beat_fx.parts == bit));
        }
        for i in 0..4 {
            let d = b.decks[i];
            let idx = i as u8;
            let note = 0x90 | idx;
            let remaining = p.time[i].unwrap_or(pref.remaining);
            for (n, bit) in [(0, 1), (1, 2), (2, 4)] {
                self.send(
                    note,
                    13 + n,
                    light(d.ready() && selecta_engine::parts::overlaps(d.parts, bit)),
                );
                let other = &b.decks[i ^ 2];
                self.send(
                    0x96,
                    36 + n * 4 + idx,
                    light(
                        d.ready()
                            && other.ready()
                            && d.id == other.id
                            && other.parts == bit
                            && !selecta_engine::parts::overlaps(d.parts, bit),
                    ),
                );
            }
            let master = p.master(i);
            for (n, on) in [
                (11, d.playing && !d.holding),
                (71, d.playing && !d.holding),
                (
                    12,
                    d.holding || d.ready() && !d.playing && (d.pos - d.marks.cue).abs() < 1.,
                ),
                (84, p.phones.cue[i]),
                (57, d.part_eq),
                (92, master),
                (88, p.sync(i)),
                (120, p.sync(i)),
                (65, d.ready() && d.tempo_lock),
                (96, d.ready() && d.tempo_lock),
                (100, d.lock),
                (101, d.key_shift != 0),
                (26, d.key_shift != 0),
                (16, d.jog.pin.is_some() || d.looping()),
                (17, d.looping()),
                (20, d.looping()),
                (76, d.looping()),
                (77, d.looping()),
                (80, d.looping()),
                (21, d.jog.reverse),
                (56, d.jog.reverse),
                (64, d.jog.slip),
                (53, p.quant[i]),
                (104, p.quant[i]),
                (23, !p.bend_only[i]),
                (72, d.holding),
                (74, false), // Clear the unassigned Mix Point Link lamp on reconnect.
                (67, p.guidance),
            ] {
                self.send(note, n, light(on))
            }
            // M22 is for computer inputs only. Forget the previous reading so
            // returning to USB refreshes even if the digital level is unchanged.
            if p.external[i] {
                self.levels[i] = 0;
                self.seen[16 + i][2] = u16::MAX;
            } else {
                self.levels[i] = meter(p.level[i]).max(self.levels[i].saturating_sub(9));
                self.send(0xb0 | idx, 2, self.levels[i]);
            }
            self.send(0x9f, 93 + idx, light(!d.ready()));
            self.send(0xbf, 9 + idx, u8::from(d.playing));
            if d.ready() {
                self.wide(0x10 + idx, angle(d.pos));
                self.wide(0x1c + idx, angle(d.marks.cue));
                self.wide(
                    0x14 + idx,
                    (b.tempo(i).unwrap_or(0.) * 10.).round().clamp(0., 9999.) as u16,
                );
                // Tenths of a percent from -100%, so 1000 is 0.0%, as in the
                // community FLX10 mapping. E1 prints 9999 as +100%, but 5000
                // wraps the screen's 16-bit hundredths to -255%.
                self.wide(
                    0x18 + idx,
                    (b.base_speed(i) * 1000.).round().clamp(0., 2000.) as u16,
                );
                let second = if remaining {
                    ((d.length as f64 - d.pos) / HZ).ceil()
                } else {
                    (d.pos / HZ).floor()
                } as u32;
                self.send(0xbf, 0x42 + idx * 2, (second / 60).min(99) as u8);
                self.send(0xbf, 0x43 + idx * 2, (second % 60) as u8);
                self.send(0x9f, 0x14 + idx, light(remaining));
                self.send(0xb0 | idx, 0x49, p.key[i]);
                self.send(0xb0 | idx, 0x4a, (13 + d.semitones()) as u8);
            } else {
                self.wide(0x1c + idx, 16383);
            }
            self.send(0x9f, 0x20 + idx, light(d.lock));
            self.send(0x9f, 0x18 + idx, light(master));
            self.send(0x9f, 0x1c + idx, light(p.sync(i)));
            let mode = p.modes[i].min(7);
            let page = p.pages[i].min(1);
            for (m, n) in [27, 30, 32, 34, 105, 107, 109, 111].into_iter().enumerate() {
                self.send(note, n, light(m == mode as usize));
            }
            self.send(note, 75, light(mode == 0));
            let offset = mode * 16 + page * 8;
            // P13 and P14 select a page only in the current hardware bank.
            self.send(note, 36 + mode, light(page == 0));
            self.send(note, 44 + mode, light(page == 1));
            self.send(note, 1 + mode, light(!remaining));
            self.send(
                note,
                [9, 122, 123, 124, 125, 126, 127, 0][mode as usize],
                light(remaining),
            );
            if self.flash[i] != p.flash[i] {
                self.flash[i] = p.flash[i];
                self.hold[i] = 4;
            }
            if self.pad_page[i] != offset {
                self.pad_page[i] = offset;
                self.seen[7 + i * 2][offset as usize..offset as usize + 8].fill(u16::MAX);
                self.seen[8 + i * 2][offset as usize..offset as usize + 8].fill(u16::MAX);
            }
            for slot in 0u8..8 {
                let hit = page * 8 + slot;
                let held = match mode {
                    1 => d.pad_fx == hit + 1,
                    3 => b.sampler.mask & (1 << hit) != 0,
                    4 => d.key_pad == hit + 1,
                    5 => d.pad_fx == hit + 17,
                    7 => selecta_engine::KEYS[hit as usize] == d.key_shift,
                    _ => false,
                };
                let lit = held || (self.hold[i] > 0 && (p.flash[i] % 16) == slot as u32 + 1);
                let hot = p.cue_bits[i] & (1u16 << (page * 8 + slot)) != 0;
                let scale = if page == 0 { 1. } else { 1. / 16. };
                let looping = d.looping()
                    && ((d.loop_out - d.loop_in)
                        - beat(d.marks.bpm) * (1u32 << slot) as f64 * scale)
                        .abs()
                        < 0.5;
                let tint = match mode {
                    0 if hot => [5, 9, 13, 21, 37, 45, 49, 57][slot as usize],
                    2 => {
                        let jump = p.jumps[page as usize][slot as usize];
                        let backward = jump < 0 || (jump == 0 && slot.is_multiple_of(2));
                        if backward ^ p.shift[i] { 41 } else { 9 }
                    }
                    3 => {
                        if page == 0 {
                            21
                        } else {
                            45
                        }
                    }
                    6 => {
                        if looping {
                            21
                        } else {
                            37
                        }
                    }
                    1 | 5 => 49,
                    4 | 7 => 13,
                    _ => 0,
                };
                self.send(0x97 + idx * 2, offset + slot, if lit { 127 } else { tint });
                self.send(
                    0x98 + idx * 2,
                    offset + slot,
                    light(lit || mode == 0 && hot),
                );
            }
            self.hold[i] = self.hold[i].saturating_sub(1);
        }
    }
    pub fn dark(&mut self) {
        self.packets.clear();
        for row in 0..32 {
            let status = if row < 16 {
                0x90 | row as u8
            } else {
                0xb0 | (row - 16) as u8
            };
            for n in 0..128 {
                if self.seen[row][n] == u16::MAX {
                    continue;
                }
                if row < 16 {
                    self.packets.push([
                        status,
                        n as u8,
                        if row == 15 && (93..=96).contains(&n) {
                            127
                        } else {
                            0
                        },
                    ]);
                } else if row < 20 && n == 2 || row == 31 && (9..=12).contains(&n) {
                    self.packets.push([status, n as u8, 0]);
                }
            }
        }
        self.invalidate()
    }
}

#[test]
fn flx10_instrument_led_follows_either_studio_instrument() {
    for mask in [0, 3, 4, 7, 8, 16, 11, 19] {
        let mut p = Panel::default();
        p.board.decks[0].length = 48000;
        p.board.decks[0].parts = mask;
        let mut driver = Driver::default();
        driver.draw(p, Preferences::default());
        assert!(driver.packets.contains(&[0x90, 15, light(mask > 3)]));
    }
}
