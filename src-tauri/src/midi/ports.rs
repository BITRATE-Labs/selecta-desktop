//! Optional, explicit endpoint selection. A pinned port never falls back to
//! another device with the same name. Looking at the list opens no streams.
use super::{Midi, Port, flx10};
use crate::Desk;
use anyhow::{Result, ensure};
use midir::{MidiInput, MidiOutput};
use serde::{Deserialize, Serialize};
use std::fs;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Patch {
    input: Option<Port>,
    output: Option<Port>,
}
#[derive(Serialize)]
pub struct Choices {
    inputs: Vec<Port>,
    outputs: Vec<Port>,
    selected: Patch,
}
impl Patch {
    pub(super) fn manual(&self) -> bool {
        self.input.is_some()
    }
    pub(super) fn accepts(&self, input: bool, id: &str, label: &str) -> bool {
        if !self.manual() {
            return flx10::matches_port(label);
        }
        let pin = if input { &self.input } else { &self.output };
        pin.as_ref().is_some_and(|p| p.id == id)
    }
    pub(super) fn has_output(&self) -> bool {
        !self.manual() || self.output.is_some()
    }
    fn validate(&self, inventory: &Choices) -> Result<()> {
        ensure!(
            self.input.is_some() || self.output.is_none(),
            "Choose an FLX10 input before its lights"
        );
        for (pin, available) in [
            (&self.input, &inventory.inputs),
            (&self.output, &inventory.outputs),
        ] {
            if let Some(p) = pin {
                ensure!(
                    available.iter().filter(|v| v.id == p.id).count() == 1 && available.contains(p),
                    "The selected MIDI port changed. Refresh the list and choose again."
                );
            }
        }
        Ok(())
    }
}
impl Midi {
    pub fn port_choices(&self, desk: &Desk) -> Result<Choices> {
        let selected = self.patch.lock().clone();
        if Self::isolated(desk) {
            ensure!(
                desk.flx_fixture(),
                "Physical MIDI is disabled for this practice copy"
            );
            return Ok(Choices {
                inputs: vec![
                    Port {
                        id: "lab-flx".into(),
                        label: "DDJ-FLX10 (simulated)".into(),
                    },
                    Port {
                        id: "lab-alt".into(),
                        label: "Studio input (simulated)".into(),
                    },
                ],
                outputs: vec![Port {
                    id: "lab-led".into(),
                    label: "Studio lights (simulated)".into(),
                }],
                selected,
            });
        }
        let input = MidiInput::new("Selecta port list")?;
        let output = MidiOutput::new("Selecta feedback list")?;
        let inputs = input
            .ports()
            .into_iter()
            .filter_map(|p| {
                Some(Port {
                    id: p.id(),
                    label: input.port_name(&p).ok()?,
                })
            })
            .collect();
        let outputs = output
            .ports()
            .into_iter()
            .filter_map(|p| {
                Some(Port {
                    id: p.id(),
                    label: output.port_name(&p).ok()?,
                })
            })
            .collect();
        Ok(Choices {
            inputs,
            outputs,
            selected,
        })
    }
    pub fn choose_ports(&self, desk: &Desk, patch: Patch) -> Result<()> {
        {
            let _g = self.guard.lock();
            let _s = self.serial.lock();
            desk.check_calibration()?;
            ensure!(
                !self.checking() && !self.measuring() && self.state.lock().learn.is_none(),
                "Finish the current controller check or MIDI Learn first"
            );
            let choices = self.port_choices(desk)?;
            patch.validate(&choices)?;
            let _write = self.writer.lock();
            let path = self.path.with_file_name("controller-ports.json");
            fs::write(
                path.with_extension("tmp"),
                serde_json::to_vec_pretty(&patch)?,
            )?;
            fs::rename(path.with_extension("tmp"), path)?;
            *self.patch.lock() = patch;
            self.runtime.lock().stopped = false;
            if Self::isolated(desk) {
                self.reset_input(desk);
                self.test_ports();
                return Ok(());
            }
        }
        self.rescan(desk)
    }
    pub(super) fn mock_input(&self) -> Port {
        self.patch.lock().input.clone().unwrap_or_else(|| Port {
            id: "lab-flx".into(),
            label: "DDJ-FLX10 (simulated)".into(),
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn port(id: &str) -> Port {
        Port {
            id: id.into(),
            label: "DDJ-FLX10".into(),
        }
    }
    #[test]
    fn pinned_device_does_not_fall_back_to_a_duplicate_or_other_lights() {
        let inv = Choices {
            inputs: vec![port("in1"), port("in2")],
            outputs: vec![port("led1"), port("led2")],
            selected: Patch::default(),
        };
        let mut p = Patch {
            input: Some(port("in2")),
            output: None,
        };
        assert!(p.validate(&inv).is_ok());
        assert!(!p.accepts(true, "in1", "DDJ-FLX10"));
        assert!(p.accepts(true, "in2", "Studio"));
        assert!(!p.has_output());
        assert!(!p.accepts(false, "led2", "DDJ-FLX10"));
        p.output = Some(port("led2"));
        assert!(p.validate(&inv).is_ok());
        assert!(p.accepts(false, "led2", "Studio"));
        assert!(!p.accepts(false, "led1", "DDJ-FLX10"));
        let restored: Patch = serde_json::from_slice(&serde_json::to_vec(&p).unwrap()).unwrap();
        assert_eq!(p, restored);
        p.output.as_mut().unwrap().label = "Other".into();
        assert!(p.validate(&inv).is_err());
        p.input = None;
        p.output = Some(port("led1"));
        assert!(p.validate(&inv).is_err());
        p.output = None;
        assert!(p.accepts(true, "in1", "DDJ-FLX10"));
        assert!(!p.accepts(true, "in2", "Studio"));
    }
}
