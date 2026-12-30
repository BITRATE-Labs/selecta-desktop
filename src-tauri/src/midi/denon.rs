//! Denon DJ control surfaces. The MC6000 generations, MC7000/MCX8000
//! and Engine DJ hardware use three different MIDI channel layouts.
//! See docs/Controllers.md for the message references and setup switches.
use super::{Gesture, Instant, Key, flx10::Wire};
use serde::{Deserialize, Serialize};
use std::time::Duration;

#[path = "denon/lights.rs"]
mod lights;
pub(super) use lights::Driver;
#[path = "denon/input.rs"]
mod input;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Kind {
    Mc7000,
    Mcx8000,
    #[serde(rename = "DN-MC6000")]
    Mc6000,
    Mc6000Mk2,
    Prime4,
    #[serde(rename = "PRIME4+")]
    Prime4Plus,
    ScLive4,
}
use Kind::*;

pub(super) fn detect(label: &str) -> Option<Kind> {
    // Keep the plus sign. The PRIME also exposes separate jog and display ports.
    let normalized: String = label
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '+')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    let name = normalized.trim_start_matches(|c: char| c.is_ascii_digit());
    let name = name
        .strip_prefix("DENONDJ")
        .or_else(|| name.strip_prefix("DENON"))
        .unwrap_or(name);
    let suffixes = ["MIDIIN", "MIDIOUT", "MIDI", "IN", "OUT"];
    let name = suffixes
        .iter()
        .find_map(|s| name.strip_suffix(s))
        .unwrap_or(name);
    match name {
        "MC7000" => Some(Mc7000),
        "MCX8000" => Some(Mcx8000),
        "DNMC6000" | "MC6000" => Some(Mc6000),
        "DNMC6000MK2" | "MC6000MK2" => Some(Mc6000Mk2),
        _ => match name.strip_suffix("CONTROLSURFACE").unwrap_or(name) {
            "PRIME4" => Some(Prime4),
            "PRIME4+" | "PRIME4PLUS" => Some(Prime4Plus),
            "SCLIVE4" => Some(ScLive4),
            _ => None,
        },
    }
}

// The MC6000's left-hand layers are MIDI channels 1 and 2. Its right-hand
// layers are 3 and 4. Its mixer controls all use channel 1.
const LEGACY: [usize; 4] = [0, 2, 1, 3];

impl Kind {
    pub(super) fn name(self) -> &'static str {
        match self {
            Mc7000 => "MC7000",
            Mcx8000 => "MCX8000",
            Mc6000 => "DN-MC6000",
            Mc6000Mk2 => "MC6000MK2",
            Prime4 => "PRIME4",
            Prime4Plus => "PRIME4+",
            ScLive4 => "SCLIVE4",
        }
    }

    pub(super) fn selector(self, status: u8, note: u8) -> bool {
        match self {
            Mc7000 | Mcx8000 => matches!(status, 0x90..=0x93) && note == 8,
            Mc6000 => matches!(status, 0x90..=0x93) && note == 3,
            Mc6000Mk2 => {
                matches!(status, 0x90..=0x93) && note == [3, 9, 8, 10][usize::from(status & 3)]
            }
            Prime4 | Prime4Plus => status == 0x9f && (28..=31).contains(&note),
            ScLive4 => matches!(status, 0x94 | 0x95) && note == 31,
        }
    }

    pub(super) fn continuous(self, k: &Key) -> bool {
        match (self, k.status, k.number) {
            (Mcx8000, 0x9f, 87..=89 | 96) => true,
            (Mc6000Mk2, 0x90, 46 | 47 | 49..=54 | 58..=63 | 78 | 79 | 108..=111) => true,
            _ => self != ScLive4 && self.selector(k.status, k.number),
        }
    }

    pub(super) fn leaving(self, status: u8, note: u8, value: u8) -> Option<[u8; 2]> {
        if value == 0 || !self.selector(status, note) {
            return None;
        }
        match self {
            Mc7000 | Mcx8000 => Some([status ^ 2, (status ^ 2) + 4]),
            Mc6000 | Mc6000Mk2 => Some([status ^ 1; 2]),
            // The PRIME and SC LIVE share the same physical keys on both
            // layers. The handoff suppresses these until they are released.
            _ => None,
        }
    }

    // (MSB, LSB). The MCX8000 chart labels its pitch bytes in the
    // opposite order to the MC7000. Neither uses the standard CC + 32.
    fn pair(self, status: u8, number: u8) -> Option<(u8, u8)> {
        match (self, status, number) {
            (Mc7000, 0xb0..=0xb3, 9 | 119) => Some((9, 119)),
            (Mcx8000, 0xb0..=0xb3, 9 | 119) => Some((119, 9)),
            (Prime4 | Prime4Plus | ScLive4, 0xb4 | 0xb5, 31 | 75) => Some((31, 75)),
            (Prime4 | Prime4Plus, 0xb4 | 0xb5, 55 | 77) => Some((55, 77)),
            (ScLive4, 0xb4 | 0xb5, 17 | 49) => Some((17, 49)),
            _ => None,
        }
    }
}

#[derive(Default)]
pub(super) struct Decoder {
    // Pitch has a slot per deck. Each physical PRIME/SC jog has its own
    // absolute counter, even while the selected software deck changes.
    pending: [Option<(u8, u8, Instant)>; 6],
    jog: [Option<u16>; 2],
}

impl Decoder {
    pub(super) fn measure(
        &mut self,
        kind: Kind,
        turn: &mut selecta_desk::jog::Turn,
        msg: &[u8],
        now: Instant,
    ) -> bool {
        let [status, number, value] = *msg else {
            return false;
        };
        let is_wheel = match kind {
            Mc6000 | Mc6000Mk2 => {
                matches!(status, 0xb0..=0xb3) && (number == 81 || number == 82 && kind == Mc6000Mk2)
            }
            Mc7000 | Mcx8000 => matches!(status, 0xb0..=0xb3) && number == 6,
            _ => matches!(kind.pair(status, number), Some((17 | 55, _))),
        };
        if !is_wheel {
            return false;
        }
        if let Some(w) = self.decode(kind, status, number, value, now) {
            let key = Key {
                port: String::new(),
                status,
                number: w.number,
            };
            if let Some(g) = kind.native(&key, &w) {
                turn.add(status & 3, g.value as i32);
            }
        }
        true
    }

    pub(super) fn decode(
        &mut self,
        kind: Kind,
        status: u8,
        n: u8,
        value: u8,
        now: Instant,
    ) -> Option<Wire> {
        if n > 127 || value > 127 {
            return None;
        }
        let Some((msb, _)) = kind.pair(status, n) else {
            return Some(Wire::plain(n, value));
        };
        let wheel = matches!(msb, 17 | 55);
        let i = usize::from(status & 3);
        let slot = &mut self.pending[if wheel { 4 + i } else { i }];
        let Some((other, previous, at)) = slot.take().filter(|(other, _, _)| *other != n) else {
            *slot = Some((n, value, now));
            return None;
        };
        if now.checked_duration_since(at)? > Duration::from_millis(60) {
            return None;
        }
        let (high, low) = if other == msb {
            (previous, value)
        } else {
            (value, previous)
        };
        let position = u16::from(high) * 128 + u16::from(low);
        let amount = if wheel {
            let last = self.jog[i].replace(position)?;
            // Shortest signed distance around the 14-bit position counter.
            let delta = (i32::from(position) - i32::from(last) + 8192).rem_euclid(16384) - 8192;
            if delta == 0 || delta == -8192 {
                return None;
            }
            f64::from(delta)
        } else {
            f64::from(position) / 16383.
        };
        Some(Wire {
            number: msb,
            raw: high,
            amount,
            fine: !wheel,
        })
    }
}
