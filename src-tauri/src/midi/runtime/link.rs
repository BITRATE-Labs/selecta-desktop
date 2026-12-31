//! A controller's two directions, whether it speaks MIDI or USB HID.
use super::hid;
use crate::midi::kontrol::Kind;
use anyhow::Result;
use midir::{Ignore, MidiInput, MidiInputPort, MidiOutput, MidiOutputConnection, MidiOutputPort};
use std::sync::{Arc, atomic::AtomicBool};

pub(super) enum Source {
    Midi(MidiInputPort),
    Hid(String, Kind),
}
impl Source {
    pub(super) fn id(&self) -> String {
        match self {
            Self::Midi(port) => port.id(),
            Self::Hid(path, _) => path.clone(),
        }
    }
    pub(super) fn open(
        &self,
        lost: Arc<AtomicBool>,
        mut send: impl FnMut(&[u8]) + Send + 'static,
    ) -> Result<Box<dyn Send>> {
        Ok(match self {
            Self::Midi(port) => {
                let mut input = MidiInput::new("Selecta")?;
                input.ignore(Ignore::TimeAndActiveSense);
                let connection = input.connect(port, "Selecta", move |_, msg, _| send(msg), ());
                Box::new(connection.map_err(|e| anyhow::anyhow!("{e}"))?)
            }
            Self::Hid(path, kind) => Box::new(hid::listen(path, *kind, lost, send)?),
        })
    }
}
pub(super) enum Lamps {
    Midi(MidiOutput, MidiOutputPort),
    Hid(String, Kind),
}
impl Lamps {
    pub(super) fn id(&self) -> String {
        match self {
            Self::Midi(_, port) => port.id(),
            Self::Hid(path, _) => path.clone(),
        }
    }
    pub(super) fn open(self, name: &str) -> Result<Sink> {
        Ok(match self {
            Self::Midi(output, port) => Sink::Midi(
                output
                    .connect(&port, name)
                    .map_err(|e| anyhow::anyhow!("{e}"))?,
            ),
            Self::Hid(path, kind) => Sink::Hid(hid::Lamps::open(&path, kind)?),
        })
    }
}
pub(super) enum Sink {
    Midi(MidiOutputConnection),
    Hid(hid::Lamps),
}
impl Sink {
    pub(super) fn send(&mut self, packet: &[u8]) -> Result<()> {
        match self {
            Self::Midi(port) => port.send(packet)?,
            Self::Hid(lamps) => lamps.set(packet),
        }
        Ok(())
    }
    /// HID lamps go out together.
    pub(super) fn show(&mut self) -> Result<()> {
        match self {
            Self::Midi(_) => Ok(()),
            Self::Hid(lamps) => lamps.show(),
        }
    }
}
