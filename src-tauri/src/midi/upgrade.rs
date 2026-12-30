//! Connect a previously learned port to a newly supported controller.
//! Compare the actual messages, including direction, before retiring overrides.
use super::{
    Desk, Mapping, Midi, Model,
    flx10::Wire,
    learn::{self, Binding},
};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use serde_json::Value;
use std::{collections::BTreeMap, fs, path::Path, time::Instant};

#[derive(Serialize)]
pub(super) struct Review {
    ticket: u32,
    model: Model,
    port: String,
    changes: Vec<Difference>,
}
#[derive(Serialize)]
struct Difference {
    target: String,
    native: Option<String>,
    reverse: bool,
    status: u8,
    number: u8,
}

impl Mapping {
    pub(super) fn check_profile(&mut self, path: &Path) {
        self.upgrade = None;
        let Some((port, decoder)) = self.flx.iter().next() else {
            return;
        };
        let model = decoder.model();
        // These models already supported intentional overrides before this
        // preference existed. Do not ask those DJs about an existing setup.
        if matches!(model, Model::Flx4 | Model::Flx6 | Model::Flx10) {
            return;
        }
        let mut found = false;
        let mut changes = vec![];
        for (target, b) in &self.controls {
            if b.key.port != *port || b.profile.is_some() {
                continue;
            }
            found = true;
            let key = &b.key;
            let decode = |n| model.native(key, &Wire::plain(key.number, n));
            let native = decode(127).map(|g| self.routing.target(&g.target, true));
            // A fixed deck and a side that follows a switch are different
            // even if they happen to address the same deck right now.
            let same = native
                .as_ref()
                .is_some_and(|name| learn::matches_action(name, target))
                && if learn::shape(target) == Some("axis") {
                    [19, 107].into_iter().all(|n| {
                        decode(n).is_some_and(|g| {
                            let v = f64::from(n) / 127.;
                            (g.value - if b.reverse { 1. - v } else { v }).abs() < 1e-6
                        })
                    })
                } else {
                    !b.reverse
                };
            if !same {
                changes.push(Difference {
                    target: target.clone(),
                    native,
                    reverse: b.reverse,
                    status: key.status,
                    number: key.number,
                });
            }
        }
        if !found {
            return;
        }
        let automatic = changes.is_empty();
        self.upgrade = Some(Review {
            ticket: learn::ticket(),
            model,
            port: port.clone(),
            changes,
        });
        // A read-only or externally changed file leaves the old mapping active.
        if automatic {
            let _ = self.apply_profile(path, true);
        }
    }

    fn apply_profile(&mut self, path: &Path, use_native: bool) -> Result<()> {
        let review = self
            .upgrade
            .as_ref()
            .context("Reconnect the controller to review its bindings.")?;
        ensure!(
            self.flx
                .get(&review.port)
                .is_some_and(|d| d.model() == review.model),
            "The controller changed. Reopen the review."
        );
        let old = fs::read(path)?;
        let stored: BTreeMap<String, Binding> = serde_json::from_slice(&old)?;
        ensure!(
            stored == self.controls,
            "The saved bindings changed. Reopen Selecta before changing them."
        );
        let mut next = stored;
        next.retain(|_, b| {
            if b.key.port != review.port || b.profile.is_some() {
                return true;
            }
            b.profile = Some(review.model);
            !use_native
        });
        if use_native {
            // Leave a byte-for-byte local copy, never replacing an earlier backup.
            use sha2::{Digest, Sha256};
            let id = format!("{:x}", Sha256::digest(&old));
            let backup = path.with_extension(format!("before-{}.json", &id[..16]));
            if !backup.exists() {
                fs::copy(path, &backup)?;
            }
            ensure!(
                fs::read(backup)? == old,
                "Could not back up controller bindings."
            );
        }
        let tmp = path.with_extension("profile.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(&next)?)?;
        fs::rename(tmp, path)?;
        self.controls = next;
        self.upgrade = None;
        Ok(())
    }
}

impl Midi {
    pub fn profile_offer(&self) -> Option<u32> {
        self.state.lock().upgrade.as_ref().map(|r| r.ticket)
    }
    pub(super) fn choose_profile(&self, desk: &Desk, v: &Value) -> Result<Value> {
        let mut serial = self.serial.lock();
        ensure!(
            !self.aside(),
            "Finish checking or assigning controls first."
        );
        let replace = v["action"] == "use_profile";
        ensure!(
            !replace || !desk.on_air(),
            "Pause playback and leave the room before changing controls."
        );
        {
            let mut m = self.state.lock();
            let review = m
                .upgrade
                .as_ref()
                .context("This controller is no longer waiting for review.")?;
            ensure!(
                v["ticket"].as_u64() == Some(u64::from(review.ticket)),
                "The controller changed. Reopen the review."
            );
            m.apply_profile(&self.path, replace)?;
        }
        if replace {
            self.set_aside(desk);
            self.give_back(desk);
        }
        *serial = Instant::now();
        Ok(Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn learned(path: &Path, hot: &str) -> Result<Mapping> {
        let controls = serde_json::from_value(json!({
            "a.play":{"port":"az","status":144,"number":0},
            "a.bankjump":{"port":"az","status":144,"number":37},
            (hot):{"port":"az","status":144,"number":34},
            "a.padhold1":{"port":"az","status":149,"number":9},
            "a.fader":{"port":"az","status":180,"number":17,"reverse":true},
            "b.sync":{"port":"spare","status":145,"number":13}
        }))?;
        let mut m = Mapping {
            controls,
            ..Default::default()
        };
        fs::write(path, serde_json::to_vec(&m.controls)?)?;
        m.flx.insert("az".into(), Model::XdjAz.decoder());
        m.restore(path);
        Ok(m)
    }
    #[test]
    fn exact_matches_yield_to_native_banks_and_keep_other_ports() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("midi.json");
        let mut m = learned(&path, "a.bankhot")?;
        assert!(m.upgrade.is_none());
        assert_eq!(m.controls.len(), 1);
        assert!(m.controls.contains_key("b.sync"));
        for (note, name) in [
            (37, "a.bankjump"),
            (34, "a.bankhot"),
            (37, "a.bankjump"),
            (34, "a.bankhot"),
        ] {
            assert_eq!(m.parse("az", &[144, note, 127]).unwrap().target, name);
        }
        assert_eq!(m.parse("az", &[149, 0, 127]).unwrap().bank, Some((0, 0)));
        assert_eq!(fs::read_dir(dir.path())?.count(), 2);
        Ok(())
    }
    #[test]
    fn review_all_or_none_and_remember_either_decision() -> Result<()> {
        for accept in [false, true] {
            let dir = tempfile::tempdir()?;
            let path = dir.path().join("midi.json");
            let mut m = learned(&path, "a.loop")?;
            let changes = &m.upgrade.as_ref().unwrap().changes;
            assert_eq!(changes.len(), 1);
            assert_eq!(changes[0].native.as_deref(), Some("a.bankhot"));
            assert_eq!(m.parse("az", &[144, 34, 127]).unwrap().target, "a.loop");
            assert_eq!(m.controls.len(), 6);
            m.apply_profile(&path, accept)?;
            let mut reopened = Mapping {
                controls: serde_json::from_slice(&fs::read(&path)?)?,
                ..Default::default()
            };
            reopened.flx.insert("az".into(), Model::XdjAz.decoder());
            reopened.restore(&path);
            assert!(reopened.upgrade.is_none());
            assert_eq!(
                reopened.parse("az", &[144, 34, 127]).unwrap().target,
                if accept { "a.bankhot" } else { "a.loop" }
            );
            assert!(reopened.controls.contains_key("b.sync"));
        }
        Ok(())
    }
    #[test]
    fn wrong_direction_or_later_edits_never_get_silently_replaced() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("midi.json");
        let mut m = learned(&path, "a.loop")?;
        let b = m.controls.remove("a.loop").unwrap();
        m.controls.insert("a.bankhot".into(), b);
        m.controls.get_mut("a.fader").unwrap().reverse = false;
        m.check_profile(&path);
        assert_eq!(m.upgrade.as_ref().unwrap().changes[0].target, "a.fader");
        assert!(m.apply_profile(&path, true).is_err());
        assert!(m.controls.contains_key("a.bankhot"));
        Ok(())
    }
}
