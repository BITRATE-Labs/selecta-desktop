//! Optional, explicit endpoint selection. A pinned port never falls back to
//! another device with the same name. Looking at the list opens no streams.
use super::{Midi, Model, Port};
use crate::Desk;
use anyhow::{Context, Result, ensure};
use midir::{MidiInput, MidiOutput};
use serde::{Deserialize, Serialize};
use std::fs;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Patch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<Model>,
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
            return Model::detect(label).is_some();
        }
        let pin = if input { &self.input } else { &self.output };
        pin.as_ref().is_some_and(|p| p.id == id)
    }
    // Every native profile starts here: auto-detection, pinned ports, lights,
    // Check controls and jog calibration all need a model from this.
    pub(super) fn input_model(&self, id: &str, label: &str) -> Option<Model> {
        if !crate::flags::on(crate::flags::Flag::Flx) || !self.accepts(true, id, label) {
            return None;
        }
        let detected = Model::detect(label);
        if !self.manual() {
            return detected;
        }
        // Pins made before model selection were for the FLX10. Do not
        // silently change their profile if Windows recycles a port ID.
        let model = self.model.unwrap_or_default();
        detected
            .is_none_or(|actual| actual == model)
            .then_some(model)
    }
    pub(super) fn accepts_lights(&self, id: &str, label: &str, model: Model) -> bool {
        self.accepts(false, id, label)
            && Model::detect(label).map_or(self.manual(), |actual| actual == model)
    }
    pub(super) fn has_output(&self) -> bool {
        !self.manual() || self.output.is_some()
    }
    fn validate(&self, inventory: &Choices) -> Result<()> {
        ensure!(
            self.input.is_some() || (self.output.is_none() && self.model.is_none()),
            "Choose a controller input before its lights"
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
        if let Some(input) = &self.input {
            let model = self
                .input_model(&input.id, &input.label)
                .context("Choose the profile for this controller")?;
            ensure!(
                self.output
                    .as_ref()
                    .is_none_or(|output| self.accepts_lights(&output.id, &output.label, model)),
                "Use a light output for the same controller model"
            );
        }
        Ok(())
    }
}
impl Midi {
    pub fn port_report(&self, desk: &Desk) -> Result<serde_json::Value> {
        let choices = self.port_choices(desk)?;
        let mut report = serde_json::to_value(&choices)?;
        report["models"] = serde_json::json!(
            choices
                .inputs
                .iter()
                .map(|p| Model::detect(&p.label))
                .collect::<Vec<_>>()
        );
        report["lightModels"] = serde_json::json!(
            choices
                .outputs
                .iter()
                .map(|p| Model::detect(&p.label))
                .collect::<Vec<_>>()
        );
        Ok(report)
    }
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
        // A HID controller is one device for its controls and its lights.
        let kontrols = super::runtime::kontrols();
        let inputs = input
            .ports()
            .into_iter()
            .filter_map(|p| {
                Some(Port {
                    id: p.id(),
                    label: input.port_name(&p).ok()?,
                })
            })
            .chain(kontrols.iter().cloned())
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
            .chain(kontrols.iter().cloned())
            .collect();
        Ok(Choices {
            inputs,
            outputs,
            selected,
        })
    }
    pub fn choose_ports(&self, desk: &Desk, patch: Patch) -> Result<()> {
        ensure!(
            crate::flags::on(crate::flags::Flag::Flx),
            "Controller profiles are off in this build"
        );
        {
            let _g = self.guard.lock();
            let _s = self.serial.lock();
            ensure!(
                !self.aside(),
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
    fn only_matching_profiles_drive_the_input_and_lights() {
        let auto = Patch::default();
        for (label, model) in [
            ("DDJ-FLX4", Model::Flx4),
            ("DDJ-FLX6-GT", Model::Flx6),
            ("DDJ-FLX10", Model::Flx10),
        ] {
            assert_eq!(auto.input_model("in", label), Some(model));
            assert!(auto.accepts_lights("out", label, model));
            assert!(!auto.accepts_lights("out", "Generic", model));
        }
        assert!(auto.input_model("in", "DDJ-FLX40").is_none());
        let inv = Choices {
            inputs: vec![Port {
                id: "in".into(),
                label: "Generic".into(),
            }],
            outputs: vec![Port {
                id: "led".into(),
                label: "DDJ-FLX4".into(),
            }],
            selected: Patch::default(),
        };
        let mut patch = Patch {
            model: Some(Model::Flx6),
            input: Some(inv.inputs[0].clone()),
            output: Some(inv.outputs[0].clone()),
        };
        assert!(patch.validate(&inv).is_err());
        assert!(patch.input_model("in", "DDJ-FLX4").is_none());
        assert!(!patch.accepts_lights("led", "DDJ-FLX4", Model::Flx6));
        patch.model = Some(Model::Flx4);
        patch.validate(&inv).unwrap();
        assert_eq!(patch.input_model("in", "Generic"), Some(Model::Flx4));
        let old: Patch =
            serde_json::from_str(r#"{"input":{"id":"in","label":"Studio"},"output":null}"#)
                .unwrap();
        assert_eq!(old.input_model("in", "Studio"), Some(Model::Flx10));
        assert!(old.input_model("in", "DDJ-FLX6").is_none());
    }
    #[test]
    fn pinned_device_does_not_fall_back_to_a_duplicate_or_other_lights() {
        let inv = Choices {
            inputs: vec![port("in1"), port("in2")],
            outputs: vec![port("led1"), port("led2")],
            selected: Patch::default(),
        };
        let mut p = Patch {
            model: None,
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
