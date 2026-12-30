use super::*;

const DECK: [&str; 4] = ["a", "b", "c", "d"];
const SIDE: [&str; 2] = ["left", "right"];

fn relative(raw: u8) -> Option<f64> {
    match raw {
        1..=63 => Some(f64::from(raw)),
        65..=127 => Some(f64::from(raw) - 128.),
        _ => None,
    }
}

// Some pads carry their own address for each mode. On the MC7000,
// MCX8000 and PRIME, one set of notes follows the selected software bank.
fn pad(side: &str, slot: u8, shifted: bool, bank: Option<u8>, w: &Wire) -> Gesture {
    let action = if shifted { "shiftpad" } else { "pad" };
    Gesture {
        target: format!("{side}.{action}{}", slot + 1),
        value: w.amount,
        down: w.raw != 0,
        bank: bank.map(|mode| (mode, 0)),
        fine: false,
        other: None,
    }
}

type Target = (&'static str, &'static str);

// Fixed note assignments by MIDI channel group. Selectors, jogs and
// model-specific switches have their own decoding below.
const LEGACY_TRANSPORT: &[(u8, &str)] = &[
    (6, "lock"),
    (12, "nudgeahead"),
    (13, "nudgeback"),
    (29, "loop"),
    (55, "loopin"),
    (57, "loopout"),
    (66, "hold"),
    (67, "play"),
    (81, "touch"),
    (105, "half"),
    (106, "double"),
    (107, "sync"),
];

const MC_TRANSPORT: &[(u8, &str)] = &[
    (0, "play"),
    (1, "hold"),
    (2, "sync"),
    (6, "touch"),
    (7, "vinyl"),
    (8, "layer"),
    (11, "nudgeahead"),
    (12, "nudgeback"),
    (13, "lock"),
    (15, "slip"),
    (16, "reverse"),
    (27, "cue"),
];

const MC_PERFORMANCE: &[(u8, &str)] = &[
    (0, "bankhot"),
    (3, "bankloop"),
    (7, "bankloop"),
    (9, "bankjump"),
    (10, "bankjump"),
    (11, "banksampler"),
    (12, "banksampler"),
    (13, "bankloop"),
    (15, "bankkey"),
    (50, "loop"),
    (51, "loop"),
    (52, "half"),
    (53, "double"),
    (56, "loopin"),
    (57, "loopout"),
];

const ENGINE_TRANSPORT: &[(u8, &str)] = &[
    (1, "reverse"),
    (6, "left4"),
    (7, "right4"),
    (8, "sync"),
    (9, "hold"),
    (10, "play"),
    (11, "bankhot"),
    (12, "bankloop"),
    (13, "bankloop"),
    (14, "bankjump"),
    (28, "shift"),
    (29, "nudgeback"),
    (30, "nudgeahead"),
    (33, "touch"),
    (34, "lock"),
    (35, "vinyl"),
    (36, "slip"),
    (37, "loopin"),
    (38, "loopout"),
    (39, "loop"),
];

fn lookup(notes: &[(u8, &'static str)], n: u8) -> Option<&'static str> {
    notes
        .iter()
        .find(|&&(note, _)| note == n)
        .map(|&(_, action)| action)
}

fn legacy_deck(status: u8) -> &'static str {
    DECK[LEGACY[usize::from(status & 3)]]
}

fn pad_message(kind: Kind, k: &Key, w: &Wire) -> Option<Gesture> {
    let n = k.number;
    let (side, slot, shifted, bank) = match (kind, k.status, n) {
        (Mc6000 | Mc6000Mk2, 0x90..=0x93, 23..=25) => {
            (legacy_deck(k.status), n - 23, false, Some(0))
        }
        (Mc6000 | Mc6000Mk2, 0x90..=0x93, 32) => (legacy_deck(k.status), 3, false, Some(0)),
        (Mc6000 | Mc6000Mk2, 0x90..=0x93, 33..=36) => {
            (legacy_deck(k.status), n - 33, false, Some(3))
        }
        (Mc7000 | Mcx8000, 0x94..=0x97, 20..=35) => {
            (DECK[usize::from(k.status & 3)], (n - 20) % 8, n >= 28, None)
        }
        (Prime4 | Prime4Plus | ScLive4, 0x94 | 0x95, 15..=22) => {
            (SIDE[usize::from(k.status & 1)], n - 15, false, None)
        }
        _ => return None,
    };
    Some(pad(side, slot, shifted, bank, w))
}

impl Kind {
    pub(in crate::midi) fn native(self, k: &Key, w: &Wire) -> Option<Gesture> {
        if k.number != w.number || k.number > 127 || w.raw > 127 {
            return None;
        }
        if let Some(pad) = pad_message(self, k, w) {
            return Some(pad);
        }
        let mut value = w.amount;
        let (side, action) = match self {
            Mc6000 | Mc6000Mk2 => self.legacy(k, w, &mut value),
            Mc7000 | Mcx8000 => self.mc(k, w, &mut value),
            Prime4 | Prime4Plus | ScLive4 => self.engine(k, w, &mut value),
        }?;
        let down = w.raw != 0;
        if k.status < 0xb0
            && !down
            && !matches!(action, "hold" | "touch" | "shift" | "reverse" | "input")
        {
            return None;
        }
        Some(Gesture {
            target: format!("{side}.{action}"),
            value,
            down,
            bank: None,
            fine: w.fine,
            other: None,
        })
    }

    fn legacy(self, k: &Key, w: &Wire, value: &mut f64) -> Option<Target> {
        let n = k.number;
        let action = match (k.status, n) {
            (0x90, 1 | 2 | 5 | 7) => {
                let strip = [1, 2, 5, 7].iter().position(|&v| n == v)?;
                return Some((DECK[strip], "cue"));
            }
            (0x90, 40) => return Some(("mix", "browsepress")),
            (0x90, 48) => return Some(("mix", "backview")),
            (0x90, 46 | 47 | 49..=54 | 58..=63 | 78 | 79 | 108..=111) if self == Mc6000Mk2 => {
                return mk2_switch(n, value);
            }
            (0x90..=0x93, _) => self.legacy_button(k)?,
            (0xb0..=0xb3, 81 | 82) => self.legacy_wheel(n, w.raw, value)?,
            (0xb0, _) => return legacy_mixer(n, w.raw, value),
            (0xe0..=0xe3, 0) => "pitch",
            _ => return None,
        };
        Some((legacy_deck(k.status), action))
    }

    fn legacy_button(self, k: &Key) -> Option<&'static str> {
        if self.selector(k.status, k.number) {
            return Some("layer");
        }
        match (k.status, k.number) {
            (_, 4) if self == Mc6000Mk2 => Some("vinyl"),
            (0x90 | 0x91, 96) | (0x92 | 0x93, 97) => Some("shift"),
            (0x90 | 0x91, 98) | (0x92 | 0x93, 99) => Some("load"),
            _ => lookup(LEGACY_TRANSPORT, k.number),
        }
    }

    fn legacy_wheel(self, n: u8, raw: u8, value: &mut f64) -> Option<&'static str> {
        if matches!(raw, 0 | 64) || (n == 82 && self != Mc6000Mk2) {
            return None;
        }
        *value = f64::from(raw) - 64.;
        Some(if n == 81 { "wheel" } else { "bend" })
    }

    fn mc(self, k: &Key, w: &Wire, value: &mut f64) -> Option<Target> {
        let action = match k.status {
            0x90..=0x93 if self == Mc7000 && k.number == 50 => "shift",
            0x90..=0x93 => lookup(MC_TRANSPORT, k.number)?,
            0x94..=0x97 => lookup(MC_PERFORMANCE, k.number)?,
            0xb0..=0xb3 => self.mc_axis(k.number, w.raw, value)?,
            0xbf | 0x9f => return self.mc_global(k, w.raw, value),
            _ => return None,
        };
        Some((DECK[usize::from(k.status & 3)], action))
    }

    fn mc_axis(self, n: u8, raw: u8, value: &mut f64) -> Option<&'static str> {
        let action = match n {
            6 => {
                *value = relative(raw)?;
                "wheel"
            }
            9 if self == Mc7000 => {
                *value = 1. - *value;
                "pitch"
            }
            119 if self == Mcx8000 => "pitch",
            22 => "trim",
            23 => "high",
            24 => "mid",
            25 => "low",
            26 => "color",
            28 => "fader",
            _ => return None,
        };
        Some(action)
    }

    fn mc_global(self, k: &Key, raw: u8, value: &mut f64) -> Option<Target> {
        match (k.status, k.number) {
            (0xbf, 8) => Some(("mix", "cross")),
            (0xbf, 26) => Some(("mix", "samplelevel")),
            (0xbf, 0 | 1 | 68 | 69) if k.number < 2 || self == Mcx8000 => {
                *value = relative(raw)?;
                Some(("mix", "browse"))
            }
            (0x9f, 2..=5) => Some((DECK[usize::from(k.number - 2)], "load")),
            (0x9f, 7) => Some(("mix", "backview")),
            (0x9f, _) if self == Mcx8000 => mcx_input(k.number, raw, value),
            _ => None,
        }
    }

    fn engine(self, k: &Key, w: &Wire, value: &mut f64) -> Option<Target> {
        let strip = DECK[usize::from(k.status & 3)];
        let side = SIDE[usize::from(k.status & 1)];
        match (k.status, k.number) {
            (0x9f, 28..=31) if self != ScLive4 => Some((DECK[usize::from(k.number - 28)], "layer")),
            (0x94 | 0x95, 31) if self == ScLive4 => Some((side, "layer")),
            (0x9f, 1 | 2) => Some((SIDE[usize::from(k.number - 1)], "load")),
            (0x9f, 3) => Some(("mix", "backview")),
            (0x9f, 6) => Some(("mix", "browsepress")),
            (0xbf, _) => self.engine_mixer(k.number, w.raw, value),
            (0x90..=0x93, 13) => Some((strip, "cue")),
            (0xb0..=0xb3, _) => engine_strip(k.number).map(|action| (strip, action)),
            (0x94 | 0x95, _) => lookup(ENGINE_TRANSPORT, k.number).map(|action| (side, action)),
            (0xb4 | 0xb5, _) => self.engine_motion(k, value).map(|action| (side, action)),
            _ => None,
        }
    }

    fn engine_mixer(self, n: u8, raw: u8, value: &mut f64) -> Option<Target> {
        let sc = self == ScLive4;
        let action = match n {
            5 => {
                *value = relative(raw)?;
                "browse"
            }
            14 => "cross",
            9 if !sc => "blend",
            10 if !sc => "phones",
            15 if !sc => "master",
            18 if sc => "blend",
            20 if sc => "master",
            _ => return None,
        };
        Some(("mix", action))
    }

    fn engine_motion(self, k: &Key, value: &mut f64) -> Option<&'static str> {
        match k.number {
            31 => {
                if self != ScLive4 {
                    *value = 1. - *value;
                }
                Some("pitch")
            }
            17 | 55 if self.pair(k.status, k.number).is_some() => Some("wheel"),
            _ => None,
        }
    }
}

fn legacy_mixer(n: u8, raw: u8, value: &mut f64) -> Option<Target> {
    let action = match n {
        1..=5 | 7..=21 => {
            let index = usize::from(if n < 6 { n - 1 } else { n - 2 });
            let action = ["trim", "high", "mid", "low", "fader"][index % 5];
            return Some((DECK[index / 5], action));
        }
        22 => "cross",
        25 => "master",
        27 => "booth",
        67 => "blend",
        68 => "phones",
        84 => {
            *value = match raw {
                0 => 1.,
                127 => -1.,
                _ => return None,
            };
            "browse"
        }
        _ => return None,
    };
    Some(("mix", action))
}

fn mk2_switch(n: u8, value: &mut f64) -> Option<Target> {
    if matches!(n, 49..=54 | 58..=63) {
        let index = if n < 55 { n - 49 } else { n - 52 };
        let action = ["routeleft", "routethru", "routeright"][usize::from(index % 3)];
        return Some((DECK[usize::from(index / 3)], action));
    }
    if *value <= 0. {
        return None;
    }
    let strip = [46, 78, 108, 110].iter().position(|&v| n & !1 == v)?;
    *value = if n.is_multiple_of(2) { 1. } else { 0. };
    Some((DECK[strip], "input"))
}

fn mcx_input(n: u8, raw: u8, value: &mut f64) -> Option<Target> {
    let strip = [88, 89, 87, 96].iter().position(|&note| note == n)?;
    // Engine is standalone playback. It isn't an ASIO line input.
    *value = match raw {
        0 => 0.,
        1 if strip < 2 => return Some((DECK[strip], "leave")),
        2 => 1.,
        _ => return None,
    };
    Some((DECK[strip], "input"))
}

fn engine_strip(n: u8) -> Option<&'static str> {
    match n {
        3 => Some("trim"),
        4 => Some("high"),
        6 => Some("mid"),
        8 => Some("low"),
        11 => Some("color"),
        14 => Some("fader"),
        _ => None,
    }
}
