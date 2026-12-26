//! A snapshot assembled from an explicit list of measurements. Never serialize
//! an audio route, raw exception, room state, collection or access settings.
//! The reviewed report adds the scrubbed local log and crash records.
use super::*;
use std::{
    io::Write,
    time::{SystemTime, UNIX_EPOCH},
};

pub(super) struct Preview {
    id: String,
    report: String,
}

impl Desk {
    fn diagnostic_session(&self) -> Value {
        let mode = self.mode.lock();
        let Ok(s) = mode.session() else {
            return json!({"kind":"review"});
        };
        let mut stats = {
            let room = s.status.lock();
            if room.role == Actor::Solo {
                json!({"kind":"solo"})
            } else {
                json!({
                    "kind":"room",
                    "connected":room.online,
                    "participants":room.group.as_ref().map(|g|g.people.iter().filter(|p|p.live).count()),
                    "last_interruption":room.group.as_ref().and_then(|g|g.interruption),
                    "recovered_room_frames":room.group.as_ref().map(|g|g.recovered),
                    "rtt_ms":room.rtt_ms.round(),"lead_ms":room.lead_ms.round(),
                    "reconnects":room.reconnects,"missed":room.missed,
                    "blocked":room.blocked,"stale":room.stale
                })
            }
        };
        let (playing, clock, recording, writer_backlog, writer_failed) = {
            let live = s.live.lock();
            let c = live
                .clock
                .as_ref()
                .map(|c| (c.gaps, c.held, c.during_play, c.target, c.ratio()));
            (
                live.mix.board.decks.iter().filter(|d| d.playing).count(),
                c,
                live.recorder.is_some(),
                live.recorder.as_ref().map(|r| r.backlog()),
                live.recorder.as_ref().is_some_and(|r| r.failed),
            )
        };
        stats["playing"] = json!(playing);
        stats["recording"] = json!(recording);
        stats["writer_backlog"] = json!(writer_backlog);
        stats["writer_failed"] = json!(writer_failed);
        if let Some((gaps, held, during, target, ratio)) = clock {
            stats["clock"] = json!({"waits":gaps,"held_frames":held,"held_while_playing_frames":during,
                "target_frames":target,"rate_adjustment_ppm":((ratio-1.0)*1e6).round()})
        }
        stats
    }
    fn diagnostic_snapshot(&self, display: Option<Value>) -> Value {
        json!({
            "schema":1,"build":selecta_room::version::Build::default(),
            "test_profile":!self.qa.is_empty(),
            "features":crate::flags::report(&self.root),
            "computer":{"system":std::env::consts::OS,"arch":std::env::consts::ARCH,
                "logical_processors":std::thread::available_parallelism().ok().map(|v|v.get())},
            "window":display,
            "audio":self.audio.diagnostic(),
            "midi":self.midi.diagnostic(),
            "session":self.diagnostic_session(),
            "health":self.health.report(),
            "headset_active":self.headset.status().active,
            "usage_enabled":self.usage.settings()["enabled"],
            "controls":self.activity.snapshot(),
            "beatport":self.beatport_diagnostic(),
        })
    }
    pub fn diagnostics(&self, v: &Value, display: Option<Value>) -> Result<Value> {
        let action = v["action"].as_str().unwrap_or("status");
        match action {
            "count" | "pause_count" | "clear_count" => {
                if action == "clear_count" {
                    self.activity.clear();
                } else {
                    self.activity.enable(action == "count");
                }
                self.diagnostic_preview.lock().take();
            }
            "listen" | "stop" | "clear" => {
                self.midi.trace(self, action)?;
                self.diagnostic_preview.lock().take();
            }
            "preview" => {
                let mut snapshot = self.diagnostic_snapshot(display);
                snapshot["logs"] = crate::logs::report();
                let report = serde_json::to_string_pretty(&snapshot)?;
                let id = format!("{:032x}", rand::random::<u128>());
                let result = json!({"id":id,"text":report});
                *self.diagnostic_preview.lock() = Some(Preview { id, report });
                return Ok(result);
            }
            "save" => {
                let mut slot = self.diagnostic_preview.lock();
                let preview = slot
                    .as_ref()
                    .filter(|p| Some(p.id.as_str()) == v["id"].as_str())
                    .context("Review the report again before saving")?;
                let dir = self.root.join("Checks");
                fs::create_dir_all(&dir)?;
                let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
                let path = dir.join(format!("Diagnostics-{now}.json"));
                let mut file = fs::File::create_new(&path)?;
                file.write_all(preview.report.as_bytes())?;
                file.sync_all()?;
                slot.take();
                self.usage.capture(Metric::DiagnosticsSaved);
                return Ok(json!(path));
            }
            "status" => {}
            _ => bail!("Unknown diagnostics option"),
        }
        Ok(self.diagnostic_snapshot(display))
    }
}
