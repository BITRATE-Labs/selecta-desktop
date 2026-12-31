//! Numark controllers. Decks, pads and the center section share one MIDI
//! layout. Each table lists only what the sources in docs/ORIGINS.md confirm.
use super::{
    Gesture, Instant, Key,
    feedback::Panel,
    flx10::{self, Wire},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub enum Kind {
    #[serde(rename = "Mixtrack Platinum FX")]
    PlatinumFx,
    #[serde(rename = "Mixtrack Pro FX")]
    ProFx,
    #[serde(rename = "Mixtrack Go")]
    Go,
    #[serde(rename = "NS4FX")]
    Ns4Fx,
    #[serde(rename = "DJ2GO2 Touch")]
    Dj2Go2Touch,
    #[serde(rename = "Party Mix")]
    PartyMix,
    #[serde(rename = "Party Mix MKII")]
    PartyMix2,
    #[serde(rename = "Party Mix III")]
    PartyMix3,
}
use Kind::*;
pub(super) const KINDS: [Kind; 8] = [
    PlatinumFx,
    ProFx,
    Go,
    Ns4Fx,
    Dj2Go2Touch,
    PartyMix,
    PartyMix2,
    PartyMix3,
];

fn plain(label: &str) -> String {
    label
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_uppercase())
        .collect()
}
pub(super) fn detect(label: &str) -> Option<Kind> {
    let name = plain(label);
    let name = name.trim_start_matches(|c: char| c.is_ascii_digit());
    let name = name.strip_prefix("NUMARK").unwrap_or(name);
    let name = ["MIDIIN", "MIDIOUT", "MIDI", "IN", "OUT"]
        .iter()
        .find_map(|s| name.strip_suffix(s))
        .unwrap_or(name);
    // The second one is sold as Party Mix II and connects as MKII.
    if name == "PARTYMIXII" {
        return Some(PartyMix2);
    }
    KINDS.into_iter().find(|k| plain(k.name()) == name)
}

type Table = &'static [(u8, &'static str)];
struct Layout {
    /// Notes on MIDI channels 1 to 4, one channel per deck.
    keys: Table,
    /// Notes on channels 5 to 8, where the pads are too.
    loops: Table,
    /// Pad mode notes and Selecta's code for that bank.
    modes: &'static [(u8, u8)],
    pads: u8,
    shift_pads: bool,
    knobs: Table,
    center: &'static [(u8, u8, &'static str)],
}

/// The controller has this pad mode and Selecta doesn't. Its pads still send
/// their usual notes, so they must not play the bank that was open before.
const NO_BANK: u8 = u8::MAX;
fn bank(mode: u8) -> Option<&'static str> {
    match mode {
        0 => Some("bankhot"),
        2 => Some("bankjump"),
        3 => Some("banksampler"),
        6 => Some("bankloop"),
        7 => Some("bankkey"),
        _ => None,
    }
}

const PRO_KEYS: Table = &[
    (0, "play"),
    (1, "hold"),
    (2, "sync"),
    (4, "return"),
    (5, "start"),
    (6, "touch"),
    (7, "vinyl"),
    (11, "nudgeahead"),
    (12, "nudgeback"),
    (27, "cue"),
    (32, "shift"),
    (43, "lock"),
    (44, "range"),
];
const PRO_LOOPS: Table = &[
    (52, "half"),
    (53, "double"),
    (54, "loopin"),
    (55, "loopout"),
    (64, "loop"),
];
const PRO_KNOBS: Table = &[
    (6, "wheel"),
    (9, "pitch"),
    (22, "trim"),
    (23, "high"),
    (24, "mid"),
    (25, "low"),
    (26, "color"),
    (28, "fader"),
];
// Cue, Beat Jump, Fader Cuts, Sampler, Auto Loop and the second sampler page.
// In Fader Cuts the controller itself moves the crossfader.
const FX_MODES: &[(u8, u8)] = &[
    (0, 0),
    (2, 2),
    (7, NO_BANK),
    (11, 3),
    (13, 6),
    (15, NO_BANK),
];
static PLATINUM_FX: Layout = Layout {
    keys: PRO_KEYS,
    loops: PRO_LOOPS,
    modes: FX_MODES,
    pads: 8,
    shift_pads: true,
    knobs: PRO_KNOBS,
    center: &[
        (0x9f, 6, "browsepress"),
        (0xbe, 35, "master"),
        (0xbf, 0, "browse"),
        (0xbf, 1, "zoom"),
        (0xbf, 8, "cross"),
        (0xbf, 12, "phones"),
        (0xbf, 13, "blend"),
    ],
};
static PRO_FX: Layout = Layout {
    center: &[
        (0x9f, 6, "browsepress"),
        (0xbe, 35, "master"),
        (0xbe, 39, "blend"),
        (0xbe, 47, "phones"),
        (0xbf, 0, "browse"),
        (0xbf, 1, "zoom"),
        (0xbf, 8, "cross"),
    ],
    ..PLATINUM_FX
};
static NS4FX: Layout = Layout {
    // Cue, Pitch Play, Roll, Fader Cuts, Sampler, Auto Loop, Slicer and
    // Scratch Banks.
    modes: &[
        (0, 0),
        (2, 7),
        (6, 6),
        (7, NO_BANK),
        (11, 3),
        (13, 6),
        (14, 2),
        (15, NO_BANK),
    ],
    center: &[
        (0x9f, 6, "browsepress"),
        (0xbf, 0, "browse"),
        (0xbf, 1, "zoom"),
        (0xbf, 8, "cross"),
        (0xbf, 10, "master"),
        (0xbf, 12, "phones"),
        (0xbf, 13, "blend"),
    ],
    ..PLATINUM_FX
};
// The main level knob is left out: sources disagree on whether the hardware
// already applies it to the output.
static PARTY_MIX_3: Layout = Layout {
    keys: &[
        (0, "play"),
        (1, "hold"),
        (2, "sync"),
        (4, "return"),
        (5, "start"),
        (27, "cue"),
        (32, "shift"),
        (80, "touch"),
    ],
    loops: &[],
    modes: &[],
    pads: 4,
    shift_pads: true,
    knobs: &[
        (6, "wheel"),
        (9, "pitch"),
        (23, "high"),
        (24, "mid"),
        (25, "low"),
        (26, "color"),
        (28, "fader"),
        (43, "scan"),
    ],
    center: &[
        (0x9f, 7, "browsepress"),
        (0xbf, 0, "browse"),
        (0xbf, 1, "zoom"),
        (0xbf, 8, "cross"),
        (0xbf, 12, "phones"),
    ],
};
static GO: Layout = Layout {
    // No channel faders and no EQ: Level is the volume, next to Filter/Low.
    knobs: &[
        (6, "wheel"),
        (9, "pitch"),
        (22, "fader"),
        (26, "color"),
        (43, "scan"),
    ],
    ..PARTY_MIX_3
};
static PARTY_MIX_2: Layout = Layout {
    keys: &[
        (0, "play"),
        (1, "hold"),
        (2, "sync"),
        (6, "touch"),
        (27, "cue"),
    ],
    loops: &[],
    // Cue, Sampler, Loop, Effects.
    modes: &[(0, 0), (11, 3), (14, 6), (15, NO_BANK)],
    pads: 4,
    shift_pads: true,
    knobs: &[
        (6, "wheel"),
        (9, "pitch"),
        (23, "trim"),
        (24, "high"),
        (25, "low"),
        (26, "color"),
        (28, "fader"),
    ],
    center: &[
        (0x9f, 7, "browsepress"),
        (0xbf, 0, "browse"),
        (0xbf, 8, "cross"),
        (0xbf, 10, "master"),
        (0xbf, 12, "phones"),
    ],
};
static PARTY_MIX: Layout = Layout {
    // No touch sensor, so its Scratch button has nothing to switch.
    keys: &[(0, "play"), (1, "hold"), (2, "sync"), (27, "cue")],
    loops: &[],
    // Cue, Loop, Sampler, Effects. Two notes swap places on the MKII.
    modes: &[(0, 0), (11, 6), (14, 3), (24, NO_BANK)],
    pads: 4,
    shift_pads: false,
    knobs: &[
        (6, "wheel"),
        (9, "pitch"),
        (23, "trim"),
        (24, "high"),
        (25, "low"),
        (28, "fader"),
    ],
    center: &[
        (0x9f, 0, "browsepress"),
        (0xbf, 0, "browse"),
        (0xbf, 8, "cross"),
        (0xbf, 10, "master"),
        (0xbf, 12, "phones"),
        (0xbf, 13, "blend"),
    ],
};
static DJ2GO2_TOUCH: Layout = Layout {
    keys: &[
        (0, "play"),
        (1, "hold"),
        (2, "sync"),
        (6, "touch"),
        (27, "cue"),
    ],
    loops: &[(33, "loopin"), (34, "loopout"), (35, "loop")],
    // Every mode has its own pad notes. See own_pad.
    modes: &[],
    pads: 0,
    shift_pads: false,
    // Level is the only volume control of a deck.
    knobs: &[(6, "wheel"), (9, "pitch"), (22, "fader")],
    center: &[
        (0x9f, 6, "browsepress"),
        (0xbf, 0, "browse"),
        (0xbf, 8, "cross"),
        (0xbf, 10, "master"),
        (0xbf, 12, "phones"),
    ],
};

/// The desk's default counts for one turn of a wheel.
const COUNTS: i32 = 3600;

fn relative(raw: u8) -> f64 {
    f64::from(raw) - if raw < 64 { 0. } else { 128. }
}
/// DJ2GO2 Touch: slot, shifted, bank.
fn own_pad(n: u8) -> Option<(u8, bool, u8)> {
    match n {
        1..=4 => Some((n - 1, false, 0)),
        9..=12 => Some((n - 9, true, 0)),
        17..=20 => Some((n - 17, false, 6)),
        49..=52 => Some((n - 49, false, 3)),
        _ => None,
    }
}

const EXIT_DEMO: &[u8] = &[0xf0, 0x7e, 0x00, 0x06, 0x01, 0xf7];
const REPORT: &[u8] = &[0xf0, 0x00, 0x20, 0x7f, 0x03, 0x01, 0xf7];

impl Kind {
    fn layout(self) -> &'static Layout {
        match self {
            PlatinumFx => &PLATINUM_FX,
            ProFx => &PRO_FX,
            Ns4Fx => &NS4FX,
            Go => &GO,
            Dj2Go2Touch => &DJ2GO2_TOUCH,
            PartyMix => &PARTY_MIX,
            PartyMix2 => &PARTY_MIX_2,
            PartyMix3 => &PARTY_MIX_3,
        }
    }
    pub(super) fn name(self) -> &'static str {
        match self {
            PlatinumFx => "Mixtrack Platinum FX",
            ProFx => "Mixtrack Pro FX",
            Go => "Mixtrack Go",
            Ns4Fx => "NS4FX",
            Dj2Go2Touch => "DJ2GO2 Touch",
            PartyMix => "Party Mix",
            PartyMix2 => "Party Mix MKII",
            PartyMix3 => "Party Mix III",
        }
    }
    pub(super) fn decks(self) -> usize {
        if matches!(self, PlatinumFx | Ns4Fx) {
            4
        } else {
            2
        }
    }
    /// Stops the light show, then asks for every control position.
    /// The Party Mix MKII sources each send something else.
    pub(super) fn state_request(self) -> &'static [&'static [u8]] {
        match self {
            PlatinumFx | ProFx | PartyMix3 => &[EXIT_DEMO, REPORT],
            Go => &[&[0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7], REPORT],
            Ns4Fx => &[&[
                0xf0, 0x00, 0x01, 0x3f, 0x7f, 0x3a, 0x60, 0x00, 0x04, 0x04, 0x01, 0x00, 0x00, 0xf7,
            ]],
            Dj2Go2Touch => &[&[0xf0, 0x00, 0x01, 0x3f, 0x3c, 0x48, 0xf7]],
            PartyMix => &[&[0xf0, 0x00, 0x01, 0x3f, 0x38, 0x48, 0xf7]],
            PartyMix2 => &[],
        }
    }
    /// Reports the deck it switched to with 127. The deck it left and the
    /// button's own release follow with other values.
    pub(super) fn selector(self, status: u8, note: u8) -> bool {
        self.decks() == 4 && matches!(status, 0x90..=0x93) && note == 8
    }
    pub(super) fn leaving(self, status: u8, note: u8, value: u8) -> Option<[u8; 2]> {
        (value == 127 && self.selector(status, note)).then_some([status ^ 2, (status ^ 2) + 4])
    }
    /// What the wheel sends in one turn. The Go and Party Mix III numbers
    /// were counted. The others are what public mappings scratch with.
    pub(super) fn turn(self) -> i32 {
        match self {
            PlatinumFx | ProFx => 1024,
            Ns4Fx => 1240,
            Go => 242,
            Dj2Go2Touch => 236,
            PartyMix => 340,
            PartyMix2 => 300,
            PartyMix3 => 170,
        }
    }
    fn fine_pitch(self) -> bool {
        matches!(self, PlatinumFx | ProFx | Ns4Fx | Go | PartyMix3)
    }

    fn pad(self, n: u8) -> Option<(u8, bool, Option<u8>)> {
        if self == Dj2Go2Touch {
            return own_pad(n).map(|(slot, shift, mode)| (slot, shift, Some(mode)));
        }
        let m = self.layout();
        match n {
            20..=27 if n - 20 < m.pads => Some((n - 20, false, None)),
            28..=35 if n - 28 < m.pads && m.shift_pads => Some((n - 28, true, None)),
            _ => None,
        }
    }

    fn action(self, status: u8, n: u8) -> Option<&'static str> {
        let m = self.layout();
        let find = |table: Table| table.iter().find(|t| t.0 == n).map(|t| t.1);
        match status {
            0x90..=0x93 if self.selector(status, n) => Some("layer"),
            0x90..=0x93 => find(m.keys),
            0x94..=0x97 => find(m.loops).or_else(|| bank(m.modes.iter().find(|t| t.0 == n)?.1)),
            0xb0..=0xb3 => find(m.knobs),
            0x9f if (2..2 + self.decks()).contains(&usize::from(n)) => Some("load"),
            _ => m
                .center
                .iter()
                .find(|t| (t.0, t.1) == (status, n))
                .map(|t| t.2),
        }
    }

    pub(super) fn native(self, k: &Key, w: &Wire) -> Option<Gesture> {
        let n = k.number;
        if n != w.number || n > 127 || w.raw > 127 {
            return None;
        }
        let own = matches!(k.status, 0x90..=0x97 | 0xb0..=0xb3);
        let deck = usize::from(k.status & 3);
        if own && deck >= self.decks() {
            return None;
        }
        let pad = self.pad(n).filter(|_| (0x94..=0x97).contains(&k.status));
        let (deck, action, bank) = if let Some((slot, shift, mode)) = pad {
            let kind = if shift { "shiftpad" } else { "pad" };
            let bank = mode.map(|m| (m, 0));
            (deck, format!("{kind}{}", slot + 1), bank)
        } else {
            let action = self.action(k.status, n)?;
            if !answers(k.status, w.raw, action) {
                return None;
            }
            let deck = match action {
                "load" => usize::from(n - 2),
                _ if own => deck,
                _ => MIX,
            };
            (deck, action.to_owned(), None)
        };
        Some(Gesture {
            other: None,
            value: self.value(&action, w),
            target: format!("{}.{action}", ["a", "b", "c", "d", "mix"][deck]),
            down: w.raw != 0,
            bank,
            fine: w.fine,
        })
    }
    fn value(self, action: &str, w: &Wire) -> f64 {
        match action {
            "wheel" => relative(w.raw) * f64::from(COUNTS) / f64::from(self.turn()),
            "scan" | "browse" | "zoom" => relative(w.raw),
            // Minus is at the top, where these two send their highest value.
            "pitch" if matches!(self, PartyMix | PartyMix2) => 1. - w.amount,
            _ => w.amount,
        }
    }
}
const MIX: usize = 4;
/// Buttons act on the press. Turns without a step do nothing.
fn answers(status: u8, raw: u8, action: &str) -> bool {
    match action {
        "wheel" | "scan" | "browse" | "zoom" => raw != 0,
        "layer" => raw == 127,
        "hold" | "touch" | "shift" => true,
        _ => status >= 0xb0 || raw != 0,
    }
}

#[derive(Default)]
pub(super) struct Decoder {
    wire: flx10::Decoder,
    /// Decks whose pads are in a mode without a bank.
    off: [bool; 4],
    /// Steps so far, so that a measured turn loses no fractions.
    turned: [i32; 4],
}
impl Decoder {
    pub(super) fn reset(&mut self) {
        self.wire = Default::default();
    }
    pub(super) fn measure(
        &mut self,
        kind: Kind,
        turn: &mut selecta_desk::jog::Turn,
        msg: &[u8],
    ) -> bool {
        let [status @ 0xb0..=0xb3, 6, v @ 0..=127] = *msg else {
            return false;
        };
        if v != 0 {
            let turned = &mut self.turned[usize::from(status & 3)];
            // Only the position within a turn matters. It can't overflow.
            let next = *turned + relative(v) as i32;
            let counts = |steps: i32| (steps * COUNTS).div_euclid(kind.turn());
            turn.add(status & 3, counts(next) - counts(*turned));
            *turned = next.rem_euclid(kind.turn());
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
        if (0x94..=0x97).contains(&status) && value != 0 {
            let off = &mut self.off[usize::from(status & 3)];
            if let Some((_, mode)) = kind.layout().modes.iter().find(|m| m.0 == n) {
                *off = *mode == NO_BANK;
            } else if *off && kind.pad(n).is_some() {
                return None;
            }
        }
        self.wire.decode_with(status, n, value, now, |n| {
            kind.fine_pitch() && (0xb0..=0xb3).contains(&status) && n == 9
        })
    }
}

/// Lamps set while the light show ends can go dark again. Send them once more
/// after about two seconds.
const SETTLED: u8 = 64;
#[derive(Default)]
pub(super) struct Driver {
    pub packets: Vec<[u8; 3]>,
    sent: BTreeMap<(u8, u8), u8>,
    frames: u8,
}
impl Driver {
    fn lamp(&mut self, status: u8, n: u8, on: bool, off: u8) {
        let value = if on { 127 } else { off };
        if self.sent.insert((status, n), value) != Some(value) {
            self.packets.push([status, n, value]);
        }
    }
    pub fn draw(&mut self, kind: Kind, p: &Panel) {
        self.packets.clear();
        self.frames = self.frames.saturating_add(1);
        if self.frames == SETTLED {
            self.sent.clear();
        }
        for i in 0..kind.decks() {
            self.deck(kind, p, i);
            self.pads(kind, p, i);
        }
    }
    fn deck(&mut self, kind: Kind, p: &Panel, i: usize) {
        let d = &p.board.decks[i];
        let status = 0x90 + i as u8;
        // 1 keeps the button dimly lit.
        let dim = u8::from(kind != Dj2Go2Touch);
        let cue = d.holding || d.ready() && !d.playing && (d.pos - d.marks.cue).abs() < 1.;
        for (n, shifted, on) in [
            (0, 4, d.playing && !d.holding),
            (1, 5, cue),
            (2, 3, p.sync(i)),
        ] {
            self.lamp(status, n, on, dim);
            // Holding Shift shows the lamp of the shifted note.
            if kind.fine_pitch() {
                self.lamp(status, shifted, on, dim);
            }
        }
        let pro = matches!(kind, PlatinumFx | ProFx | Ns4Fx);
        self.lamp(status, 27, p.phones.cue[i], u8::from(pro));
        if pro {
            self.lamp(status, 7, !p.bend_only[i], dim);
            for n in [64, 65] {
                self.lamp(status + 4, n, d.looping(), dim);
            }
            for &(n, mode) in kind.layout().modes.iter().filter(|m| m.1 != NO_BANK) {
                self.lamp(status + 4, n, p.modes[i] == mode, dim);
            }
        }
        if kind.decks() == 4 {
            self.lamp(status, 13, d.lock, 0);
        }
        if kind == Dj2Go2Touch {
            self.lamp(status + 4, 35, d.looping(), dim);
        }
    }
    fn pads(&mut self, kind: Kind, p: &Panel, i: usize) {
        let status = 0x94 + i as u8;
        for n in 0..=127 {
            let Some((slot, _, mode)) = kind.pad(n) else {
                continue;
            };
            if mode.is_some_and(|m| m != 0) {
                continue;
            }
            let page = if mode.is_none() { p.pages[i] } else { 0 };
            let hot = p.board.decks[i].ready() && p.cue_bits[i] & (1 << (slot + 8 * page)) != 0;
            let on = hot && (mode.is_some() || p.modes[i] == 0);
            self.lamp(status, n, on, u8::from(kind != Dj2Go2Touch));
        }
    }
    pub fn invalidate(&mut self) {
        self.sent.clear();
    }
    pub fn dark(&mut self) {
        self.packets.clear();
        self.packets
            .extend(self.sent.keys().map(|&(status, n)| [status, n, 0]));
        self.invalidate();
    }
}
