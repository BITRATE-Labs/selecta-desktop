//! AlphaTheta DDJ-FLX4, MIDI Message List E1 v1.0, pages 1-5.
//! Only the wire format comes from the chart. Actions are Selecta choices.
use super::{Gesture, Instant, Key, flx10::Wire};
use std::{collections::HashMap, time::Duration};

#[path = "flx4/lights.rs"]
mod lights;
pub use lights::Driver;
#[cfg(test)]
#[path = "flx4/tests.rs"]
mod tests;

pub fn matches_port(label: &str) -> bool {
    let name = label
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_uppercase())
        .collect::<String>();
    let name = name.trim_start_matches(|c: char| c.is_ascii_digit());
    matches!(
        name.strip_prefix("DDJFLX4"),
        Some("" | "IN" | "OUT" | "MIDI" | "MIDIIN" | "MIDIOUT")
    )
}

// E1 p2. Follow hexadecimal status where the reference channel disagrees.
// E.g. FX depth is B4. The mic gain is B6 05/25, never a deck pitch.
fn paired(status: u8, number: u8) -> bool {
    match status {
        0xb0 | 0xb1 => matches!(number, 0x00 | 0x04 | 0x07 | 0x0b | 0x0f | 0x13),
        0xb4 => number == 0x02,
        0xb6 => matches!(number, 0x05 | 0x08 | 0x0c | 0x0d | 0x17 | 0x18 | 0x1f),
        _ => false,
    }
}

const FRESH: Duration = Duration::from_millis(60);

#[derive(Default)]
pub(super) struct Decoder {
    high: HashMap<(u8, u8), (u8, Instant)>,
    selector: Option<(u8, bool, Instant)>,
}

impl Decoder {
    pub(super) fn decode(&mut self, status: u8, n: u8, v: u8, now: Instant) -> Option<Wire> {
        if n >= 128 || v >= 128 {
            return None;
        }
        if matches!(status, 0x94 | 0x95) && matches!(n, 0x10 | 0x11) {
            return self.select(status, n, v, now);
        }
        if paired(status, n) {
            self.high.insert((status, n), (v, now));
            return None;
        }
        if n >= 0x20 && paired(status, n - 0x20) {
            let (msb, at) = self.high.remove(&(status, n - 0x20))?;
            if now.checked_duration_since(at)? > FRESH {
                return None;
            }
            return Some(Wire {
                number: n - 0x20,
                raw: msb,
                amount: f64::from((u16::from(msb) << 7) | u16::from(v)) / 16383.,
                fine: true,
            });
        }
        Some(Wire::plain(n, v))
    }

    // E1 2-1 uses a four-message switch. Wait for all four bytes of state.
    // A+B starts like A. Applying the first message could send a live effect
    // to the wrong channel. Reject interrupted, stale and all-off selections.
    fn select(&mut self, s: u8, n: u8, v: u8, now: Instant) -> Option<Wire> {
        let prior = self.selector.take();
        if !matches!(v, 0 | 127) {
            return None;
        }
        if (s, n) == (0x94, 0x10) {
            self.selector = Some((1, v == 127, now));
            return None;
        }
        let (step, a, at) = prior?;
        if now.checked_duration_since(at)? > FRESH {
            return None;
        }
        match (step, s, n, v) {
            (1, 0x94, 0x11, 0) | (2, 0x95, 0x10, 0) => {
                self.selector = Some((step + 1, a, at));
                None
            }
            (3, 0x95, 0x11, _) if a || v == 127 => Some(Wire {
                number: n,
                // Flags are local to this decoded wire. Keep all three
                // switch positions active, including A (final velocity 0).
                raw: u8::from(a) | (u8::from(v == 127) << 1),
                amount: 1.,
                fine: false,
            }),
            _ => None,
        }
    }
}

pub(super) fn continuous(k: &Key) -> bool {
    // A physical selector does not release the previous position as a button.
    matches!((k.status, k.number), (0x95, 0x11) | (0x96, 0x6d))
}

pub fn native(k: &Key, w: &Wire) -> Option<Gesture> {
    let n = k.number;
    let mut down = w.raw != 0;
    let mut value = w.amount;
    let mut side = match k.status {
        0x90 | 0xb0 => "a",
        0x91 | 0xb1 => "b",
        _ => "mix",
    };
    let action = match k.status {
        0x90 | 0x91 => match n {
            // E1 1-1 to 1-10. Shifted messages are distinct wire addresses.
            0x0b => "play",
            0x0e => "return",
            0x0c => "hold",
            0x48 => "start",
            0x3f => "shift",
            0x36 | 0x67 => "touch",
            0x10 => "loopin",
            0x4c => "half",
            0x11 => "loopout",
            0x4e => "double",
            0x4d => "four",
            0x50 => "loop",
            0x51 => "prev",
            0x3e => "prevhot",
            0x53 => "next",
            0x3d => "nexthot",
            0x58 => "sync",
            0x5c => "syncmaster",
            0x60 => "range",
            // E1 3-6, 3-7 and 3-8. The two fader-start sources share notes.
            0x54 => "cue",
            0x68 => "quantize",
            0x66 => "faderplay",
            0x52 => "fadercue",
            // E1 5-1 to 5-4.
            0x1b => "bankhot",
            0x1e => "bankfx",
            0x20 => "bankjump",
            0x22 => "banksampler",
            0x69 => "bankkeyboard",
            0x6b => "bankfx2",
            0x6d => "bankloop",
            0x6f => "bankkey",
            _ => return None,
        },
        0xb0 | 0xb1 => match n {
            0x00 => "pitch",
            0x04 => "trim",
            0x07 => "high",
            0x0b => "mid",
            0x0f => "low",
            0x13 => "fader",
            0x21..=0x23 | 0x29 => {
                value = f64::from(w.raw) - 64.;
                if value == 0. {
                    return None;
                }
                match n {
                    0x22 => "wheel",
                    0x29 => "scan",
                    _ => "bend",
                }
            }
            _ => return None,
        },
        0x94 | 0x95 => match (k.status, n) {
            (0x95, 0x11) => {
                value = match w.raw {
                    1 => 0.,
                    2 => 1.,
                    3 => 4.,
                    _ => return None,
                };
                "beattarget"
            }
            (0x94, 0x63 | 0x64) => {
                value = if n == 0x63 { 1. } else { -1. };
                "beatcycle"
            }
            (0x94, 0x4a | 0x66) => "beatminus",
            (0x94, 0x4b | 0x6b) => "beatplus",
            (_, 0x47 | 0x43) => "beattoggle",
            _ => return None,
        },
        0xb4 if n == 0x02 => "beatdepth",
        0xb6 => match n {
            0x05 => "miclevel",
            0x08 => "master",
            0x0c => "blend",
            0x0d => "phones",
            0x17 | 0x18 => {
                side = if n == 0x17 { "a" } else { "b" };
                "color"
            }
            0x1f => "cross",
            0x40 | 0x64 => {
                let steps = match w.raw {
                    1..=63 => i16::from(w.raw),
                    65..=127 => i16::from(w.raw) - 128,
                    _ => return None,
                };
                value = f64::from(steps);
                if n == 0x64 { "zoom" } else { "browse" }
            }
            _ => return None,
        },
        0x96 => match n {
            0x63 => "mastercue",
            0x78 => "samplecue",
            0x00 => "colortoggle",
            0x08 => "colorcycle",
            // Report both Smart Fader keys in the inspection log. No
            // automatic mix action. Users can assign either in MIDI Learn.
            0x01 => "smartfader",
            0x09 => "shiftsmartfader",
            // Mobile-only hardware switch. Expose its state in Check controls.
            0x6d => "mobilemono",
            0x41 => "browsepush",
            0x42 => "view",
            0x46 | 0x47 | 0x68 | 0x7a => {
                side = if matches!(n, 0x46 | 0x68) { "a" } else { "b" };
                if n < 0x68 { "load" } else { "copydeck" }
            }
            _ => return None,
        },
        // E1 5-5. No second page or C/D layers. Trust the bank and shift
        // in the actual message, including releases after a UI bank change.
        0x97..=0x9a if n < 128 && n & 0x08 == 0 => {
            side = if k.status < 0x99 { "a" } else { "b" };
            let name = if k.status & 1 == 0 { "shiftpad" } else { "pad" };
            return Some(Gesture {
                other: None,
                target: format!("{side}.{name}{}", 1 + (n & 7)),
                value,
                down,
                bank: Some((n >> 4, 0)),
                fine: false,
            });
        }
        _ => return None,
    };
    if k.status < 0xb0 && !down && !matches!(action, "hold" | "touch" | "shift" | "mobilemono") {
        return None;
    }
    if k.status >= 0xb0 {
        down = value != 0.;
    }
    Some(Gesture {
        other: None,
        target: format!("{side}.{action}"),
        value,
        down,
        bank: None,
        fine: w.fine,
    })
}
