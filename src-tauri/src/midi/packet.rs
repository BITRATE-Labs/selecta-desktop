//! Common wire validation, physical key state and gesture mapping. Web MIDI
//! supplies its monotonic packet time. WinMM supplies a native instant.
use super::{Instant, Model, flx10, profile, xdj_az};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
#[derive(Debug, Clone, Serialize, Deserialize, Eq, PartialEq, Hash)]
pub struct Key {
    pub(super) port: String,
    pub(super) status: u8,
    pub(super) number: u8,
}
#[derive(Debug, Clone, Serialize)]
pub struct Gesture {
    /// Secondary logical deck for a routed pair or Beat FX channel selector.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub other: Option<usize>,
    pub target: String,
    pub value: f64,
    pub down: bool,
    pub bank: Option<(u8, u8)>,
    pub fine: bool,
}

pub(super) struct Event {
    pub k: Key,
    pub wire: flx10::Wire,
    pub old: bool,
    pub down: bool,
}
fn normalize_message(
    msg: &[u8],
    model: Option<Model>,
    held: &mut HashSet<Key>,
    port: &str,
) -> Option<(u8, u8)> {
    if msg.len() != 3 || msg[1] > 127 || msg[2] > 127 {
        return None;
    }
    let (status, value) = match msg[0] & 0xf0 {
        0x80 => (0x90 | msg[0] & 15, 0),
        0x90 | 0xb0 | 0xe0 => (msg[0], msg[2]),
        _ => return None,
    };
    let leaving = match model {
        Some(Model::Denon(kind)) => kind.leaving(status, msg[1], value),
        Some(Model::Numark(kind)) => kind.leaving(status, msg[1], value),
        _ => None,
    };
    if let Some(Model::Denon(kind)) = model {
        // The MCX8000 sends PC as velocity zero. A separate Note Off
        // must never send the channel back to PC.
        if kind == super::denon::Kind::Mcx8000 && matches!(msg, [0x8f, 87..=89 | 96, _]) {
            return None;
        }
    }
    if let Some(leaving) = leaving {
        held.retain(|k| k.port != port || !leaving.contains(&k.status));
    }
    Some((status, value))
}

fn release_az(held: &mut HashSet<Key>, port: &str, status: u8, number: u8, value: u8) {
    // Mode buttons are mutually exclusive. A missing Note Off on the old
    // mode must not block a return to it. Never clear actual pad holds.
    if matches!(status, 0x90..=0x93) && matches!(number, 34..=41) && value != 0 {
        held.retain(|k| {
            k.port != port
                || k.status != status
                || !(34..=41).contains(&k.number)
                || k.number == number
        });
    }
    let leaving = match (status, number, value) {
        (0x90..=0x93, 21, 127) => Some((status & 3) ^ 2),
        (0xb0..=0xb3, 100, 0) => Some(status & 3),
        _ => None,
    };
    if let Some(i) = leaving {
        held.retain(|k| k.port != port || ![0x90 + i, 0x95 + i, 0x99 + i].contains(&k.status));
    }
}

pub(super) fn decode(
    decoder: Option<&mut profile::Decoder>,
    held: &mut HashSet<Key>,
    port: &str,
    msg: &[u8],
    now: Instant,
) -> Option<Event> {
    let model = decoder.as_deref().map(profile::Decoder::model);
    let (status, value) = normalize_message(msg, model, held, port)?;
    let wire = if status & 0xf0 == 0xe0 {
        flx10::Wire {
            number: 0,
            raw: value,
            amount: f64::from(u16::from(msg[1]) + 128 * u16::from(value)) / 16383.,
            fine: true,
        }
    } else if let Some(d) = decoder {
        d.decode(status, msg[1], value, now)?
    } else {
        flx10::Wire::plain(msg[1], value)
    };
    if matches!(model, Some(Model::Flx6 | Model::Flx10 | Model::Grv6))
        && (0x90..=0x93).contains(&status)
        && wire.number == 60
        && value == 0
    {
        // A held key may never issue a release on the old layer.
        let pad = 0x97 + (status & 3) * 2;
        held.retain(|k| {
            k.port != port || !(k.status == status || k.status == pad || k.status == pad + 1)
        });
    }
    if model == Some(Model::XdjAz) {
        release_az(held, port, status, wire.number, value);
    }
    let k = Key {
        port: port.to_owned(),
        status,
        number: wire.number,
    };
    let down = wire.amount > 0.;
    let old = held.contains(&k);
    if down {
        held.insert(k.clone());
    } else {
        held.remove(&k);
    }
    Some(Event { k, wire, old, down })
}
pub(super) fn native(
    decoder: &profile::Decoder,
    k: &Key,
    wire: &flx10::Wire,
    old: bool,
    down: bool,
) -> Option<Gesture> {
    let az_button =
        decoder.model() == Model::XdjAz && k.status == 0xb4 && xdj_az::cc_button(k.number);
    if (k.status < 0xb0 || az_button) && old == down && !decoder.model().continuous(k) {
        return None;
    }
    decoder.native(k, wire)
}
