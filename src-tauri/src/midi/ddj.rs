//! Common controls from AlphaTheta's DDJ-FLX2, GRV6, 400 and 1000 E1 charts.
//! Only pass a message to another profile when both charts agree on its
//! meaning. In particular, layer keys, loop buttons and pad banks differ.
use super::{
    Gesture, Key,
    Model::{self, Ddj400, Ddj1000, Flx2, Grv6},
    feedback::Panel,
    flx4,
    flx10::{self, Wire},
};
use selecta_engine::parts;
use std::collections::BTreeMap;

pub(super) fn detect(label: &str) -> Option<Model> {
    let name: String = label
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_uppercase())
        .collect();
    let name = name.trim_start_matches(|c: char| c.is_ascii_digit());
    let name = name
        .strip_prefix("PIONEERDJ")
        .or_else(|| name.strip_prefix("ALPHATHETA"))
        .unwrap_or(name);
    if let Some(suffix) = name.strip_prefix("XDJAZ") {
        return matches!(suffix, "" | "IN" | "OUT" | "MIDI" | "MIDIIN" | "MIDIOUT")
            .then_some(Model::XdjAz);
    }
    let name = name.strip_prefix("DDJ")?;
    [Flx2, Grv6, Ddj400, Ddj1000].into_iter().find(|model| {
        matches!(
            name.strip_prefix(model.name()),
            Some("" | "IN" | "OUT" | "MIDI" | "MIDIIN" | "MIDIOUT")
        )
    })
}

pub(super) fn paired(model: Model, status: u8, n: u8) -> bool {
    let four = model.decks() == 4;
    match status {
        0xb0..=0xb3 if usize::from(status - 0xb0) < model.decks() => match n {
            0 | 7 | 11 | 15 | 19 => true,
            4 => model != Flx2,
            5 => four,
            _ => false,
        },
        0xb4 => n == 2 && model != Flx2,
        0xb6 => match n {
            8 | 13 | 23 | 24 | 31 => true,
            12 => model != Flx2,
            9 | 25 | 26 => four,
            _ => false,
        },
        _ => false,
    }
}

pub(super) fn continuous(model: Model, k: &Key) -> bool {
    match k.status {
        0x90..=0x93 => model == Grv6 && k.number == 60 || model == Ddj400 && k.number == 20,
        0x94 => model != Flx2 && (16..=22).contains(&k.number),
        _ => false,
    }
}

pub(super) fn native(model: Model, k: &Key, w: &Wire) -> Option<Gesture> {
    let n = k.number;
    if w.number != n || n > 127 || w.raw > 127 {
        return None;
    }
    let count = model.decks() as u8;
    let cue = k.status & 15;
    let four = count == 4;
    if paired(model, k.status, n) {
        return flx10::native(k, w);
    }
    // Keep profile-specific button actions separate from their numeric note.
    let button = |i: u8, name: &str| {
        (w.raw != 0).then(|| Gesture {
            other: None,
            target: format!("{}.{name}", char::from(b'a' + i)),
            down: true,
            value: w.amount,
            bank: None,
            fine: false,
        })
    };
    match k.status {
        0x90..=0x93 if cue < count => match n {
            // Play, cue, shift, jog touch, channel cue, sync.
            11 | 71 | 12 | 72 | 63 | 54 | 103 | 84 | 88 => flx10::native(k, w),
            // FLX2 Shift+Sync selects the pad mode on the hardware.
            _ if model == Flx2 => None,
            // Common loop, tempo range and pad modes.
            16 | 17 | 20 | 76 | 80 | 92 | 96 | 27 | 32 | 34 | 105 | 107 | 109 | 111 => {
                flx10::native(k, w)
            }
            30 if model != Grv6 => flx10::native(k, w),
            77 if model != Ddj1000 => button(cue, "loop"),
            78 if model == Ddj400 => button(cue, "double"),
            119 if model == Grv6 => button(cue, "double"),
            81 | 83 if model != Ddj1000 => flx10::native(k, w),
            61 | 62 | 104 if model == Ddj400 => flx4::native(k, w),
            // Master Tempo is Key Lock. The FLX10 uses note 26 for Key Reset.
            26 if four => button(cue, "lock"),
            100 if four => button(cue, "keyreset"),
            61 if four => button(cue, "memory"),
            23 | 53 | 64 | 101 if four => flx10::native(k, w),
            60 | 97 | 98 if model == Grv6 => flx10::native(k, w),
            21 | 36..=51 | 56 | 77 | 94 | 95 | 112 | 113 if model == Ddj1000 => flx10::native(k, w),
            _ => None,
        },
        0xb0..=0xb3 if cue < count => {
            let name = match n {
                33 | 35 => "bend",
                34 => "wheel",
                31 if model == Ddj1000 => "scan",
                38 if four => "scan",
                41 if model == Ddj1000 => "beatwheel",
                41 => "scan",
                _ => return None,
            };
            let value = f64::from(w.raw) - 64.;
            (value != 0.).then(|| Gesture {
                target: format!("{}.{name}", char::from(b'a' + cue)),
                value,
                down: true,
                bank: None,
                fine: false,
                other: None,
            })
        }
        0x94 if model != Flx2 => match n {
            16 | 17 | 20 | 67 | 71 | 74 | 75 | 102 | 107 => flx10::native(k, w),
            18 | 19 if four => flx10::native(k, w),
            99 | 100 if model == Ddj400 => flx4::native(k, w),
            _ => None,
        },
        0x96 => match n {
            99 => flx10::native(k, w),
            // Two-deck load buttons, including shifted copies.
            65 | 66 | 70 | 71 | 104 | 122 if model == Ddj400 => flx4::native(k, w),
            0 | 8 | 65 | 66 if model == Grv6 => flx4::native(k, w),
            70..=73 | 101 | 102 | 122 if four => flx10::native(k, w),
            93 | 94 | 103 | 104 | 109 | 111 if model == Ddj1000 => flx10::native(k, w),
            _ => None,
        },
        0xb6 if model != Flx2 && matches!(n, 64 | 100) => flx10::native(k, w),
        0x97..=0x9e if (cue - 7) / 2 < count => {
            if model != Ddj1000 && n & 8 != 0 {
                return None;
            }
            let bank = n >> 4;
            if model == Flx2 && !matches!(bank, 0 | 1 | 3 | 6) {
                return None;
            }
            if model == Grv6 && bank == 1 {
                // GRV6 Stems: vocal, instrumental, drums, then their FX sends.
                if cue.is_multiple_of(2) {
                    return None;
                }
                return button(
                    (cue - 7) / 2,
                    match n & 7 {
                        0 => "vocal",
                        1 => "inst",
                        2 => "drums",
                        4 => "sendvocal",
                        5 => "sendinst",
                        6 => "senddrums",
                        _ => return None,
                    },
                );
            }
            flx10::native(k, w)
        }
        _ => None,
    }
}

#[derive(Default)]
pub(super) struct Driver {
    pub packets: Vec<[u8; 3]>,
    last: BTreeMap<(u8, u8), u8>,
}
impl Driver {
    fn lamp(&mut self, status: u8, n: u8, on: bool) {
        let value = if on { 127 } else { 0 };
        if self.last.insert((status, n), value) != Some(value) {
            self.packets.push([status, n, value]);
        }
    }
    pub fn draw(&mut self, model: Model, p: Panel) {
        self.packets.clear();
        if model == Flx2 {
            self.lamp(0x96, 99, p.phones.master);
        }
        for i in 0..model.decks() {
            let status = 0x90 + i as u8;
            let d = p.board.decks[i];
            let cue = d.holding || d.ready() && !d.playing && (d.pos - d.marks.cue).abs() < 1.;
            for (n, on) in [
                (11, d.playing && !d.holding),
                (12, cue),
                (84, p.phones.cue[i]),
                (88, p.sync(i)),
            ] {
                self.lamp(status, n, on);
            }
            if model != Flx2 {
                self.lamp(status, 16, d.looping() || d.jog.pin.is_some());
                self.lamp(status, 17, d.looping());
            }
            if model.decks() == 4 {
                self.lamp(status, 26, d.lock);
                self.lamp(status, 53, p.quant[i]);
            }
            let pads = 0x97 + 2 * i as u8;
            let slots = if model == Ddj1000 { 16 } else { 8 };
            for n in 0..slots {
                let on = d.ready() && p.cue_bits[i] & (1u16 << n) != 0;
                self.lamp(pads, n, on);
                self.lamp(pads + 1, n, on);
            }
            if model == Grv6 {
                for (j, bit) in [parts::VOCAL, parts::INST, parts::DRUMS]
                    .into_iter()
                    .enumerate()
                {
                    self.lamp(
                        pads,
                        16 + j as u8,
                        d.ready() && parts::overlaps(d.parts, bit),
                    );
                    self.lamp(
                        pads,
                        20 + j as u8,
                        parts::overlaps(p.board.beat_fx.parts, bit),
                    );
                }
            }
        }
    }
    pub fn invalidate(&mut self) {
        self.last.clear();
    }
    pub fn dark(&mut self) {
        self.packets.clear();
        for &(status, n) in self.last.keys() {
            self.packets.push([status, n, 0]);
        }
        self.invalidate();
    }
}
