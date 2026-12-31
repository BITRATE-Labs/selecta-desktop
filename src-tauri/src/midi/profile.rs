//! One decoder per input and a matching output driver. Route MIDI Learn first.
//! Several models use identical bytes for different controls.
use super::Instant;
use super::{
    Gesture, Key, Preferences, ddj, denon, feedback, flx4, flx6,
    flx10::{self, Wire},
    kontrol, numark, xdj_az,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Model {
    Flx2,
    Flx4,
    Flx6,
    #[default]
    Flx10,
    Grv6,
    #[serde(rename = "400")]
    Ddj400,
    #[serde(rename = "1000")]
    Ddj1000,
    #[serde(rename = "XDJ-AZ")]
    XdjAz,
    #[serde(untagged)]
    Denon(denon::Kind),
    #[serde(untagged)]
    Kontrol(kontrol::Kind),
    #[serde(untagged)]
    Numark(numark::Kind),
}

impl Model {
    pub fn detect(label: &str) -> Option<Self> {
        if flx4::matches_port(label) {
            Some(Self::Flx4)
        } else if flx6::matches_port(label) {
            Some(Self::Flx6)
        } else if flx10::matches_port(label) {
            Some(Self::Flx10)
        } else {
            ddj::detect(label)
                .or_else(|| denon::detect(label).map(Self::Denon))
                .or_else(|| kontrol::detect(label).map(Self::Kontrol))
                .or_else(|| numark::detect(label).map(Self::Numark))
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Flx2 => "FLX2",
            Self::Grv6 => "GRV6",
            Self::Ddj400 => "400",
            Self::Ddj1000 => "1000",
            Self::XdjAz => "XDJ-AZ",
            Self::Denon(kind) => kind.name(),
            Self::Kontrol(kind) => kind.name(),
            Self::Numark(kind) => kind.name(),
            Self::Flx4 => "FLX4",
            Self::Flx6 => "FLX6",
            Self::Flx10 => "FLX10",
        }
    }
    /// Asks the controller to send every fader, knob and switch position, so
    /// the desk starts where the hardware is. FLX10: answered on a real unit
    /// (about 120 messages within 10 ms). FLX4: Mixxx's DDJ-FLX4 mapping.
    /// No documented request for the FLX6.
    /// Numark controllers also leave their light show.
    pub fn state_request(self) -> &'static [&'static [u8]] {
        match self {
            Self::Flx4 => &[&[
                0xf0, 0x00, 0x40, 0x05, 0x00, 0x00, 0x04, 0x05, 0x00, 0x50, 0x02, 0xf7,
            ]],
            Self::Flx6
            | Self::Flx2
            | Self::Grv6
            | Self::Ddj400
            | Self::Ddj1000
            | Self::XdjAz
            | Self::Denon(_)
            | Self::Kontrol(_) => &[],
            Self::Numark(kind) => kind.state_request(),
            Self::Flx10 => &[&[
                0xf0, 0x00, 0x40, 0x05, 0x00, 0x00, 0x04, 0x01, 0x00, 0x03, 0x01, 0xf7,
            ]],
        }
    }
    pub fn decks(self) -> usize {
        match self {
            Self::Flx2 | Self::Flx4 | Self::Ddj400 => 2,
            Self::Flx6
            | Self::Flx10
            | Self::Grv6
            | Self::Ddj1000
            | Self::XdjAz
            | Self::Denon(_) => 4,
            Self::Kontrol(kind) => kind.decks(),
            Self::Numark(kind) => kind.decks(),
        }
    }
    pub(super) fn decoder(self) -> Decoder {
        match self {
            Self::Flx4 => Decoder::Four(Default::default()),
            Self::Flx6 => Decoder::Six(Default::default()),
            Self::Flx10 => Decoder::Ten(Default::default()),
            Self::XdjAz => Decoder::Az(Default::default()),
            Self::Denon(kind) => Decoder::Denon(kind, Default::default()),
            Self::Kontrol(kind) => Decoder::Kontrol(kind, Default::default()),
            Self::Numark(kind) => Decoder::Numark(kind, Default::default()),
            model => Decoder::Ddj(model, Default::default()),
        }
    }
    pub(super) fn lights(self) -> Lights {
        match self {
            Self::Flx4 => Lights::Four(Default::default()),
            Self::Flx6 => Lights::Six(Default::default()),
            Self::Flx10 => Lights::Ten(Default::default()),
            Self::XdjAz => Lights::Az(Default::default()),
            Self::Denon(kind) => Lights::Denon(kind, Default::default()),
            Self::Kontrol(kind) => Lights::Kontrol(kind, Default::default()),
            Self::Numark(kind) => Lights::Numark(kind, Default::default()),
            model => Lights::Ddj(model, Default::default()),
        }
    }
    pub(super) fn continuous(self, k: &Key) -> bool {
        match self {
            Self::Flx4 => flx4::continuous(k),
            Self::Flx6 => flx6::continuous(k),
            Self::Flx10 => flx10::continuous(k),
            Self::XdjAz | Self::Kontrol(_) => false,
            Self::Denon(kind) => kind.continuous(k),
            Self::Numark(kind) => kind.selector(k.status, k.number),
            model => ddj::continuous(model, k),
        }
    }
    pub(super) fn native(self, k: &Key, w: &Wire) -> Option<Gesture> {
        match self {
            Self::Flx4 => flx4::native(k, w),
            Self::Flx6 => flx6::native(k, w),
            Self::Flx10 => flx10::native(k, w),
            Self::XdjAz => xdj_az::native(k, w),
            Self::Denon(kind) => kind.native(k, w),
            Self::Kontrol(kind) => kind.native(k, w),
            Self::Numark(kind) => kind.native(k, w),
            model => ddj::native(model, k, w),
        }
    }
}

pub(super) enum Decoder {
    Ddj(Model, flx10::Decoder),
    Denon(denon::Kind, Box<denon::Decoder>),
    Kontrol(kontrol::Kind, flx10::Decoder),
    Numark(numark::Kind, numark::Decoder),
    Az(flx10::Decoder),
    Four(flx4::Decoder),
    Six(flx6::Decoder),
    Ten(flx10::Decoder),
}

impl Default for Decoder {
    fn default() -> Self {
        Model::default().decoder()
    }
}
impl Decoder {
    pub fn model(&self) -> Model {
        match self {
            Self::Az(_) => Model::XdjAz,
            Self::Denon(kind, _) => Model::Denon(*kind),
            Self::Kontrol(kind, _) => Model::Kontrol(*kind),
            Self::Numark(kind, _) => Model::Numark(*kind),
            Self::Four(_) => Model::Flx4,
            Self::Six(_) => Model::Flx6,
            Self::Ten(_) => Model::Flx10,
            Self::Ddj(model, _) => *model,
        }
    }
    pub fn sampler(&self) -> bool {
        matches!(self, Self::Six(d) if d.sampler())
    }
    // Only a jog packet is consumed during calibration. Deck selection
    // and releases still go through the desktop input boundary.
    pub fn measure(
        &mut self,
        turn: &mut selecta_desk::jog::Turn,
        msg: &[u8],
        now: Instant,
    ) -> bool {
        if let Self::Denon(kind, decoder) = self {
            return decoder.measure(*kind, turn, msg, now);
        }
        if let Self::Numark(kind, decoder) = self {
            return decoder.measure(*kind, turn, msg);
        }
        turn.read(msg);
        false
    }
    // A physical selector can move during a control check, raw input trace or
    // jog calibration. Track only the routing switch, never queued gestures.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn layer(&mut self, msg: &[u8]) {
        if let Self::Six(d) = self {
            match msg {
                [0x93, 13, v @ (0 | 127)] => {
                    d.decode(0x93, 13, *v, Instant::now());
                }
                [0x83, 13, _] => {
                    d.decode(0x93, 13, 0, Instant::now());
                }
                _ => {}
            }
        }
    }
    pub fn reset(&mut self) {
        match self {
            Self::Six(d) => d.reset(),
            Self::Numark(_, d) => d.reset(),
            _ => *self = self.model().decoder(),
        }
    }
    pub fn decode(&mut self, status: u8, number: u8, value: u8, now: Instant) -> Option<Wire> {
        match self {
            Self::Denon(kind, d) => d.decode(*kind, status, number, value, now),
            Self::Kontrol(kind, d) => {
                d.decode_with(status, number, value, now, |n| kind.paired(status, n))
            }
            Self::Numark(kind, d) => d.decode(*kind, status, number, value, now),
            Self::Four(d) => d.decode(status, number, value, now),
            Self::Six(d) => d.decode(status, number, value, now),
            Self::Ten(d) => d.decode(status, number, value, now),
            Self::Az(d) => d.decode_with(status, number, value, now, |n| {
                (0xb0..=0xb3).contains(&status) && n == 0
            }),
            Self::Ddj(model, d) => d.decode_with(status, number, value, now, |n| {
                ddj::paired(*model, status, n)
            }),
        }
    }
    pub fn native(&self, k: &Key, w: &Wire) -> Option<Gesture> {
        match self {
            Self::Six(d) => d.native(k, w),
            _ => self.model().native(k, w),
        }
    }
}

pub(super) enum Lights {
    Ddj(Model, Box<ddj::Driver>),
    Denon(denon::Kind, Box<denon::Driver>),
    Kontrol(kontrol::Kind, Box<kontrol::Driver>),
    Numark(numark::Kind, Box<numark::Driver>),
    Az(Box<xdj_az::Driver>),
    Four(Box<flx4::Driver>),
    Six(Box<flx6::Driver>),
    Ten(Box<feedback::Driver>),
}
impl Default for Lights {
    fn default() -> Self {
        Model::default().lights()
    }
}
impl Lights {
    pub fn model(&self) -> Model {
        match self {
            Self::Denon(kind, _) => Model::Denon(*kind),
            Self::Kontrol(kind, _) => Model::Kontrol(*kind),
            Self::Numark(kind, _) => Model::Numark(*kind),
            Self::Az(_) => Model::XdjAz,
            Self::Four(_) => Model::Flx4,
            Self::Six(_) => Model::Flx6,
            Self::Ten(_) => Model::Flx10,
            Self::Ddj(model, _) => *model,
        }
    }
    pub fn active(&mut self, active: [usize; 2]) {
        match self {
            Self::Denon(_, d) => d.active = active,
            Self::Kontrol(_, d) => d.active = active,
            _ => {}
        }
    }
    pub fn draw(&mut self, p: feedback::Panel, prefs: Preferences, sampler: bool) {
        match self {
            Self::Denon(kind, d) => d.draw(*kind, p),
            Self::Kontrol(kind, d) => d.draw(*kind, p),
            Self::Numark(kind, d) => d.draw(*kind, &p),
            Self::Four(d) => d.draw(p, prefs),
            Self::Six(d) => {
                d.set_sampler(sampler);
                d.draw(p, prefs);
            }
            Self::Ten(d) => d.draw(p, prefs),
            Self::Az(d) => d.draw(p),
            Self::Ddj(model, d) => d.draw(*model, p),
        }
    }
    pub fn packets(&self) -> &[[u8; 3]] {
        match self {
            Self::Denon(_, d) => &d.packets,
            Self::Kontrol(_, d) => &d.packets,
            Self::Numark(_, d) => &d.packets,
            Self::Four(d) => &d.packets,
            Self::Six(d) => &d.packets,
            Self::Ten(d) => &d.packets,
            Self::Az(d) => &d.packets,
            Self::Ddj(_, d) => &d.packets,
        }
    }
    pub fn invalidate(&mut self) {
        match self {
            Self::Denon(_, d) => d.invalidate(),
            Self::Kontrol(_, d) => d.invalidate(),
            Self::Numark(_, d) => d.invalidate(),
            Self::Four(d) => d.invalidate(),
            Self::Six(d) => d.invalidate(),
            Self::Ten(d) => d.invalidate(),
            Self::Az(d) => d.invalidate(),
            Self::Ddj(_, d) => d.invalidate(),
        }
    }
    pub fn dark(&mut self) {
        match self {
            Self::Denon(_, d) => d.dark(),
            Self::Kontrol(_, d) => d.dark(),
            Self::Numark(_, d) => d.dark(),
            Self::Four(d) => d.dark(),
            Self::Six(d) => d.dark(),
            Self::Ten(d) => d.dark(),
            Self::Az(d) => d.dark(),
            Self::Ddj(_, d) => d.dark(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Mapping, learn};
    use super::*;
    #[test]
    fn overrides_block_fader_start_and_leave_shift_sync_alone() {
        for model in [Model::Flx4, Model::Flx6, Model::Flx10] {
            let mut m = Mapping::default();
            m.flx.insert("primary".into(), model.decoder());
            let target = if model == Model::Flx4 {
                "mix.cross"
            } else {
                "d.fader"
            };
            m.controls.insert(
                target.into(),
                learn::Binding {
                    profile: None,
                    key: Key {
                        port: "other".into(),
                        status: 0xb0,
                        number: 10,
                    },
                    reverse: false,
                },
            );
            let side = if model == Model::Flx4 { 1 } else { 3 };
            assert!(m.parse("primary", &[0x90 + side, 102, 127]).is_none());
            assert!(m.parse("primary", &[0x90 + side, 82, 127]).is_none());
            assert_eq!(m.parse("other", &[0xb0, 10, 65]).unwrap().target, target);
            let action = m
                .parse("primary", &[0x90 + side, 93, 127])
                .map(|g| g.target);
            assert_eq!(
                action,
                (model == Model::Flx6).then(|| "d.realign".to_owned())
            );
            if model == Model::Flx6 {
                m.parse("primary", &[0x93, 13, 127]);
                assert!(m.parse("primary", &[0xb3, 19, 127]).is_none());
                assert!(m.parse("primary", &[0xb3, 51, 40]).is_none());
                m.flx.get_mut("primary").unwrap().reset();
                assert!(m.flx["primary"].sampler());
                m.flx.get_mut("primary").unwrap().layer(&[0x83, 13, 64]);
                assert!(!m.flx["primary"].sampler());
            }
        }
    }
}
