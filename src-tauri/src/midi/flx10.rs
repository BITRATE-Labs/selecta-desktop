//! DDJ-FLX10 MIDI Message List E1, AlphaTheta, pp. 1-6.
//! The table numbers are hexadecimal data bytes. No application preset is read.
//! Windows sometimes prefixes an endpoint with a device index.
use super::{Gesture, Instant, Key};
use std::{collections::HashMap, time::Duration};

pub fn matches_port(label: &str) -> bool {
    let mut name: String = label
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect();
    name = name
        .trim_start_matches(|c: char| c.is_ascii_digit())
        .to_owned();
    matches!(
        name.as_str(),
        "DDJFLX10"
            | "DDJFLX10MIDI"
            | "DDJFLX10MIDIIN"
            | "DDJFLX10MIDIOUT"
            | "DDJFLX10IN"
            | "DDJFLX10OUT"
    )
}

pub struct Wire {
    pub number: u8,
    pub raw: u8,
    pub amount: f64,
    pub fine: bool,
}
impl Wire {
    pub fn plain(number: u8, raw: u8) -> Self {
        Self {
            number,
            raw,
            amount: raw as f64 / 127.,
            fine: false,
        }
    }
}

#[derive(Default)]
pub(super) struct Decoder {
    // A missing half is never combined with a much later gesture.
    msb: HashMap<(u8, u8), (u8, Instant)>,
}
fn pair(status: u8, n: u8) -> bool {
    match status {
        0xb0..=0xb3 => matches!(n, 0 | 5 | 4 | 7 | 11 | 15 | 19),
        0xb4 => n == 2,
        0xb6 => matches!(n, 3 | 7 | 8 | 9 | 12 | 13 | 15 | 23..=26 | 31),
        _ => false,
    }
}
impl Decoder {
    pub(super) fn decode(&mut self, status: u8, n: u8, v: u8, now: Instant) -> Option<Wire> {
        self.decode_with(status, n, v, now, |n| pair(status, n))
    }
    pub(super) fn decode_with(
        &mut self,
        status: u8,
        n: u8,
        v: u8,
        now: Instant,
        paired: impl Fn(u8) -> bool,
    ) -> Option<Wire> {
        if n >= 128 || v >= 128 {
            return None;
        }
        if paired(n) {
            self.msb.insert((status, n), (v, now));
            return None;
        }
        // Deck 1..4 CC 0x21-23 and 0x26 are relative jog messages.
        if n >= 32 && paired(n - 32) {
            let (high, at) = self.msb.remove(&(status, n - 32))?;
            if now.checked_duration_since(at)? > Duration::from_millis(60) {
                return None;
            }
            let raw = u16::from(high) * 128 + u16::from(v);
            return Some(Wire {
                number: n - 32,
                amount: raw as f64 / 16383.,
                raw: high,
                fine: true,
            });
        }
        Some(Wire::plain(n, v))
    }
}
pub(super) fn continuous(k: &Key) -> bool {
    (k.status == 0x94 && (16..=45).contains(&k.number))
        || (k.status <= 0x93 && matches!(k.number, 22 | 24 | 29 | 60 | 85..=87))
        || (matches!(k.status, 0x92 | 0x93) && k.number == 70)
        || (k.status == 0x96 && (106..=108).contains(&k.number))
}
pub fn native(k: &Key, w: &Wire) -> Option<Gesture> {
    let side = (k.status & 15) as usize;
    let n = k.number;
    let down = w.raw != 0;
    let mut value = w.amount;
    let mut bank = None;
    let mut deck = side.min(4);
    let target = match k.status {
        0x90..=0x93 => match n {
            // Deck. The two layer messages must never act as two presses.
            11 => "play",
            12 => "hold",
            // Pioneer convention: Shift + Cue returns to the track start,
            // Shift + Play to the saved cue.
            71 => "return",
            72 => "start",
            54 | 103 => "touch",
            // D25 is a display modifier. Physical pads still carry their own
            // shifted channel, so their operation does not depend on timing here.
            63 => "shift",
            60 => {
                if down {
                    "layer"
                } else {
                    "leave"
                }
            }
            114 if side >= 2 => {
                deck = side - 2;
                "layerkey"
            }
            88 => "sync",
            120 => "realign",
            92 => "syncmaster",
            65 => "reset",
            96 => "range",
            101 => "keysync",
            26 => "keyreset",
            100 => "lock",
            81 => "prev",
            83 => "next",
            61 => "prevhot",
            62 => "nexthot",
            16 => "loopin",
            17 => "loopout",
            20 => "four",
            76 => "half",
            77 => "double",
            80 => "loop",
            89 => "return",
            73 => "markcue",
            90 => "drop",
            66 => "markdrop",
            67 => "guidance",
            21 => "reverse",
            56 => "reverse",
            53 | 104 => "quantize",
            64 => "slip",
            23 => "vinyl",
            94 => "left4",
            95 => "right4",
            112 => "repeatleft",
            113 => "repeatright",
            97 => "left16",
            98 => "right16",
            // Channel cue and the three independent selector notes.
            84 => "cue",
            57 => "parteq",
            70 if side >= 2 => "line",
            102 => "faderplay",
            93 => "fadersync",
            82 => "fadercue",
            22 | 24 | 29 if down => {
                value = match n {
                    22 => -1.,
                    24 => 1.,
                    _ => 0.,
                };
                "assign"
            }
            85..=87 if down => {
                value = (n - 85) as f64;
                "input"
            }
            // The panel sends a mode and page as well as mode-specific pad notes.
            27 | 75 => "bankhot",
            30 => "bankfx",
            32 => "bankjump",
            109 => "bankloop",
            105 => "bankkeyboard",
            107 => "bankfx2",
            111 => "bankkey",
            34 => "banksampler",
            36..=51 => {
                bank = Some(((n - 36) % 8, (n - 36) / 8));
                "page"
            }
            1..=8 => "elapsed",
            0 | 9 | 122..=127 => "remaining",
            13 => "drums",
            14 => "vocal",
            15 => "inst",
            _ => return None,
        },
        0xb0..=0xb3 => match n {
            0 | 5 => "pitch",
            4 => "trim",
            7 => "high",
            11 => "mid",
            15 => "low",
            19 => "fader",
            31 | 33..=35 | 38 | 41 => {
                value = w.raw as f64 - 64.;
                if value == 0. {
                    return None;
                }
                if n == 31 || n == 38 {
                    "scan"
                } else if n == 41 {
                    "beatwheel"
                } else if n == 35 {
                    "bend"
                } else {
                    "wheel"
                }
            }
            _ => return None,
        },
        0x94 => match n {
            74 | 102 => "beatminus",
            75 | 107 => "beatplus",
            32..=45 if down => {
                value = (n - 32) as f64;
                "beatselect"
            }
            16..=22 if down => {
                value = (n - 16) as f64;
                "beattarget"
            }
            71 | 67 => "beattoggle",
            _ => return None,
        },
        0xb4 if n == 2 => "beatdepth",
        0xb6 => match n {
            31 => "cross",
            8 => "master",
            9 => "booth",
            7 => "michigh",
            15 => "miclow",
            12 => "blend",
            13 => "phones",
            3 => "samplelevel",
            23..=26 => {
                deck = (n - 23) as usize;
                "color"
            }
            64 | 100 => {
                value = match w.raw {
                    1..=30 => w.raw as f64,
                    98..=127 => w.raw as f64 - 128.,
                    _ => return None,
                };
                // Shift + turn zooms the waveforms, as on the hardware.
                if n == 100 { "zoom" } else { "browse" }
            }
            _ => return None,
        },
        0x96 => match n {
            0 => "fxspace",
            1 => "fxdub",
            2 => "fxcrush",
            3 => "fxpitch",
            4 => "fxnoise",
            5 => "fxfilter",
            8..=13 => "fxoff",
            99 | 98 => "mastercue",
            105 | 110 => "samplecue",
            70..=73 => {
                deck = (n - 70) as usize;
                "load"
            }
            93 | 109 | 94 | 111 => {
                deck = match n {
                    93 => 0,
                    109 => 1,
                    94 => 2,
                    _ => 3,
                };
                "copydeck"
            }
            101 => "backview",
            102 => "prevpane",
            122 => "view",
            104 => "nextpane",
            103 => "fullview",
            27 => "sendvocal",
            28 => "senddrums",
            29 => "sendinst",
            30 => "solovocal",
            31 => "solodrums",
            32 => "soloinst",
            36..=47 => {
                deck = ((n - 36) % 4) as usize;
                match n {
                    36..=39 => "splitdrums",
                    40..=43 => "splitvocal",
                    _ => "splitinst",
                }
            }
            106..=108 if down => {
                value = (n - 106) as f64;
                "mic"
            }
            124 | 125 => {
                deck = (n - 124) as usize;
                "dual"
            }
            _ => return None,
        },
        0x97..=0x9e => {
            deck = (side - 7) / 2;
            bank = Some((n / 16, (n / 8) % 2));
            // Preserve the page carried by the pad itself. No stale UI mode
            // can turn a jump into a new hot cue or a different deck's pad.
            let pad = n % 8;
            let name = if side.is_multiple_of(2) {
                "shiftpad"
            } else {
                "pad"
            };
            return Some(Gesture {
                other: None,
                target: format!("{}.{}{}", label(deck), name, pad + 1),
                value,
                down,
                bank,
                fine: false,
            });
        }
        _ => return None,
    };
    if !down
        && k.status < 0xb0
        && !matches!(
            target,
            "touch"
                | "hold"
                | "reverse"
                | "leave"
                | "shift"
                | "line"
                | "repeatleft"
                | "repeatright"
                | "layerkey"
        )
    {
        return None;
    }
    Some(Gesture {
        other: None,
        target: format!("{}.{}", label(deck), target),
        down,
        value,
        bank,
        fine: w.fine,
    })
}
fn label(i: usize) -> &'static str {
    ["a", "b", "c", "d", "mix"][i]
}

pub fn bipolar(value: f64) -> f64 {
    // Both codes beside the physical detent are a real centre.
    let v = (value.clamp(0., 1.) * 16383.).round();
    if v < 8191. {
        (v - 8191.) / 8191.
    } else if v > 8192. {
        (v - 8192.) / 8191.
    } else {
        0.
    }
}
