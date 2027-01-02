//! An upgrade offers a different sound. Reading the notes never accepts it.
use super::*;

pub(super) const CHOICE: &str = "master-dynamics-v1";

impl Saved {
    /// An untouched profile omitted the output strip. Recover the sound of
    /// the last version it ran, before settling migrations or starting audio.
    pub(super) fn preserve_master(&mut self) {
        if self.values.contains_key("output")
            || self.about.as_ref().is_some_and(|a| a.done.contains(CHOICE))
        {
            return;
        }
        // The playhead migration ran even if the release notes were skipped.
        let full_mix = self.about.as_ref().is_some_and(|a| {
            a.done.contains("0.8.2-playhead")
                || Version::parse(&a.shown).is_ok_and(|v| v >= Version::new(0, 8, 2))
        });
        // Keep both historical strips independent of future preset tuning.
        let strip = MasterBus {
            compressor: true,
            clip: true,
            rider: true,
            lift_threshold: -36.,
            lift_max: 2.,
            lift_ratio: 1.5,
            lift_attack_ms: 300.,
            ..MasterBus::default()
        };
        let old = if full_mix {
            MasterBus {
                threshold: -1.,
                ratio: 4.,
                attack_ms: 1.5,
                headroom: 4.,
                rider_max: 0.,
                ..strip
            }
        } else {
            MasterBus {
                upward: true,
                multiband: true,
                makeup: 2.5,
                attack_ms: 8.,
                headroom: 5.,
                ..strip
            }
        };
        self.values.insert("output".into(), json!(old));
    }

    /// A strip that still has every value of the defaults of 0.8.8, EQ aside,
    /// was saved with the EQ or by a reset: nobody set its dynamics by hand.
    /// Move it to today's defaults, once. True if there is something to save.
    pub(super) fn steady_master(&mut self) -> bool {
        let Some(about) = &mut self.about else {
            return false;
        };
        if !about.done.insert("master-steady-v1".into()) {
            return false;
        }
        let old = self.section::<Settings>("").output;
        let with = |bus| MasterBus { eq: old.eq, ..bus };
        if old == with(MasterBus::banded()) {
            let now = with(MasterBus::performance());
            self.values.insert("output".into(), json!(now));
        }
        true
    }

    pub(super) fn choose_master(
        &mut self,
        choice: &Value,
        current: MasterBus,
        mode: &Mode,
    ) -> Result<MasterBus> {
        let history = self
            .about
            .as_mut()
            .context("Finish opening settings first")?;
        ensure!(
            history.done.insert(CHOICE.into()),
            "Master settings already chosen"
        );
        if choice == "keep" {
            return Ok(current);
        }
        ensure!(
            choice == "use",
            "Choose whether to keep your master settings"
        );
        let output = MasterBus {
            eq: current.eq,
            ..MasterBus::performance()
        };
        self.set("output", &json!(output), false);
        install(mode, current, output)?;
        Ok(output)
    }
}

impl Core {
    /// Hold the session steady across a choice or a legacy window import.
    pub fn settings_request(&self, v: &Value) -> Result<Value> {
        if v.get("master").is_some() || v.get("first").is_some() {
            self.preferences.request_in(v, Some(&self.mode.lock()))
        } else {
            self.preferences.request(v)
        }
    }
}

pub(super) fn install(mode: &Mode, before: MasterBus, after: MasterBus) -> Result<()> {
    let session = mode.session()?;
    {
        let status = session.status.lock();
        ensure!(
            status.role == Actor::Solo && status.group.is_none(),
            "Leave the room first"
        );
    }
    // Replace the strip in one idle audio boundary. A pending board could
    // otherwise put the old sound back immediately after the change.
    let mut live = session.live.lock();
    ensure!(
        live.idle_for_clip() && !live.clip.on_main(),
        "Stop playback, recording and streaming first"
    );
    ensure!(
        live.mix.pending().next().is_none() && live.mix.board.output == before,
        "The mixer changed. Try again."
    );
    live.mix.board.output = after;
    Ok(())
}
