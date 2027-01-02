//! An upgrade offers a different sound. Reading the notes never accepts it.
use super::*;

pub(super) const CHOICE: &str = "master-dynamics-v1";

/// The defaults of 0.8.2 and 0.8.3, or those before them. Keep both
/// independent of future preset tuning.
fn before_lift(full_mix: bool) -> MasterBus {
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
    if full_mix {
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
    }
}

/// Each strip, EQ aside, that 0.8.4 to 0.8.9 saved without a value set by hand:
/// the defaults of 0.8.8, and what "Use new defaults" made of `before_lift`,
/// first in 0.8.4 to 0.8.7, then in 0.8.8 and 0.8.9.
fn untouched() -> [MasterBus; 5] {
    let used = |full_mix, rider_max, lift_threshold, lift_max| MasterBus {
        multiband: true,
        upward: true,
        rider_max,
        lift_threshold,
        lift_max,
        ..before_lift(full_mix)
    };
    [
        MasterBus::banded(),
        used(false, 1., -36., 1.),
        used(true, 1., -36., 1.),
        used(false, 2., -22., 2.),
        used(true, 2., -22., 2.),
    ]
}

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
        self.values
            .insert("output".into(), json!(before_lift(full_mix)));
    }

    /// Move a strip whose dynamics nobody set by hand to today's defaults,
    /// once. True if there is something to save.
    pub(super) fn steady_master(&mut self) -> bool {
        let Some(about) = &mut self.about else {
            return false;
        };
        if !about.done.insert("master-steady-v1".into()) {
            return false;
        }
        let old = self.section::<Settings>("").output;
        let with = |bus| MasterBus { eq: old.eq, ..bus };
        if untouched().map(with).contains(&old) {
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
