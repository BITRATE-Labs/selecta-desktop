//! `/settings`: every user preference by stable key. Each key's label and
//! section come from the Settings page's registry, `src/settings-registry.json`,
//! so the page, its search and agents name a setting the same way. Desk keys are written
//! through the command the app's own control sends, so its guards hold;
//! `view.*` keys live in the window and go through the app bridge, which
//! updates the screen and its saved copy together. Each answer is the value
//! read back afterwards.
use super::*;
use std::sync::LazyLock;

#[derive(Clone, Copy)]
enum Kind {
    Bool,
    Num(f64, f64),
    Choice(&'static [&'static str]),
    /// Studio stems cache in GB, 0 for no limit.
    Gb,
    /// A JSON object the command checks itself.
    Object,
    AnalysisBpm,
}
struct Key {
    key: &'static str,
    level: Level,
    kind: Kind,
    /// What an agent needs beyond the label, if anything.
    note: &'static str,
    /// The control's `data-id`, flashed when an agent changes it.
    flash: &'static str,
}
const fn k(
    key: &'static str,
    level: Level,
    kind: Kind,
    note: &'static str,
    flash: &'static str,
) -> Key {
    Key {
        key,
        level,
        kind,
        note,
        flash,
    }
}
use Kind::*;
use Level::{Full, Play};
const KEYS: [Key; 29] = [
    k("sync", Play, Bool, "", "load-sync"),
    k("lock", Play, Bool, "", "load-lock"),
    k("remember", Play, Bool, "", "remember-decks"),
    // Safety rails for a live set: only the DJ, or an agent at Full.
    k("live_eject", Full, Bool, "", "live-eject"),
    k("smart_load", Play, Bool, "", "smart-load"),
    k("jog_breaks_sync", Play, Bool, "", "jog-breaks-sync"),
    k("solo_fader", Full, Bool, "", "solo-fader"),
    k("match_loudness", Play, Bool, "", "match-loudness"),
    k(
        "analysis_bpm",
        Play,
        AnalysisBpm,
        "New analysis only. Set min and max to whole BPM from 30 to 360 or null for no limit.",
        "",
    ),
    k("stop_memory", Play, Bool, "", "stop-memory"),
    k("stop_hot", Play, Bool, "", "stop-hot"),
    k("stop_loops", Play, Bool, "", "stop-loops"),
    k("stop_sections", Play, Bool, "", "stop-sections"),
    k("stop_phrases", Play, Bool, "", "stop-phrases"),
    k("stop_notes", Play, Bool, "", "stop-notes"),
    k("snap_cue", Full, Bool, "", "snap-cue"),
    k("phrase_call", Play, Bool, "", "phrase-call"),
    k("confirm_close", Full, Bool, "", ""),
    k("keep_in_tray", Full, Bool, "", ""),
    k("tray_ask", Full, Bool, "", ""),
    k("start_with_windows", Full, Bool, "", ""),
    k("studio", Play, Bool, "", "studio-stems"),
    k(
        "stem_cache",
        Full,
        Gb,
        "Studio stems cache in GB: 1, 2, 4, 8, 16 or 0 for no limit. Lowering it deletes stems: send confirm",
        "stem-cache",
    ),
    k("speakers", Full, Num(0., 1.), "", ""),
    k(
        "audio_outputs",
        Full,
        Object,
        "Outputs: {main, phones, pair, speaker_cue, asio?}, as in Audio outputs, without a microphone. Swaps the live device: send confirm",
        "",
    ),
    k(
        "obs.output",
        Full,
        Bool,
        "Selecta's audio feed for OBS. Turning it off cuts OBS's sound: send confirm",
        "obs-toggle",
    ),
    k("previews", Full, Bool, "", ""),
    k(
        "updates",
        Full,
        Choice(&["auto", "notify", "off"]),
        "",
        "update-policy",
    ),
    k("usage_analytics", Full, Bool, "", ""),
];
/// Keys an agent may never touch, and why.
pub(super) const REFUSED: [(&str, &str); 5] = [
    (
        "agent",
        "an agent never raises its own access. Lower it with POST /access",
    ),
    ("assistant", "what Ask may do stays with the DJ"),
    ("assistant.audio", "what Ask may hear stays with the DJ"),
    ("accounts", "sign-in and account tokens stay with the DJ"),
    ("usage_token", "the analytics project token is a secret"),
];

/// The Settings page's registry: key, label, search words and section.
static REGISTRY: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../../src/settings-registry.json"))
        .expect("src/settings-registry.json is a JSON object")
});
fn listed(key: &str) -> &'static Value {
    &REGISTRY[key]
}

fn row(key: &Key) -> Value {
    let listed = listed(key.key);
    let mut out = json!({
        "key": key.key, "label": listed["label"], "section": listed["section"],
        "level": key.level,
    });
    if !key.note.is_empty() {
        out["note"] = json!(key.note);
    }
    match key.kind {
        Bool => out["type"] = json!("bool"),
        Num(min, max) => out.as_object_mut().unwrap().extend([
            ("type".into(), json!("number")),
            ("min".into(), json!(min)),
            ("max".into(), json!(max)),
        ]),
        Choice(values) => {
            out["type"] = json!("choice");
            out["values"] = json!(values);
        }
        Gb => {
            out["type"] = json!("choice");
            out["values"] = json!(STEM_GB);
        }
        Object | AnalysisBpm => out["type"] = json!("object"),
    }
    out
}
const STEM_GB: [u64; 6] = [1, 2, 4, 8, 16, 0];

/// Validate one desk key and build the command the app's control sends.
/// `confirm` allows a change that deletes data or swaps a device.
pub(super) fn command(
    key: &str,
    value: &Value,
    level: Level,
    confirm: bool,
    current: &Value,
) -> Result<Option<Value>> {
    if let Some((_, why)) = REFUSED.iter().find(|(k, _)| *k == key) {
        bail!("Refused: {key}: {why}");
    }
    let Some(spec) = KEYS.iter().find(|k| k.key == key) else {
        return Ok(None);
    };
    ensure!(
        level >= spec.level,
        "Refused: {key} needs {}. Choose it under Settings > Privacy > Agent control",
        spec.level.name()
    );
    let cmd = match spec.kind {
        Bool => switch_command(key, value, confirm, current)?,
        Num(min, max) => {
            let n = value
                .as_f64()
                .filter(|n| (min..=max).contains(n))
                .with_context(|| format!("{key} is a number from {min} to {max}"))?;
            json!({"cmd": "speakers", "value": n})
        }
        Choice(values) => {
            let choice = value
                .as_str()
                .filter(|v| values.contains(v))
                .with_context(|| format!("{key} is one of {}", values.join(", ")))?;
            json!({"cmd": "updates", "action": "policy", "policy": choice})
        }
        Gb => stem_cache_command(key, value, confirm, current)?,
        AnalysisBpm => {
            let range: selecta_engine::rhythm::BpmRange = serde_json::from_value(value.clone())?;
            json!({"cmd": "deck_setting", "setting": key, "value": range})
        }
        Object => {
            ensure!(value.is_object(), "{key} is a JSON object");
            ensure!(
                confirm,
                "audio_outputs swaps the live output device. Send \"confirm\": true"
            );
            let cmd = json!({"cmd": "audio", "choice": value});
            if let Some(why) = never("audio", &cmd) {
                bail!("Refused: {why}");
            }
            cmd
        }
    };
    Ok(Some(cmd))
}

fn switch_command(key: &str, value: &Value, confirm: bool, current: &Value) -> Result<Value> {
    let on = value
        .as_bool()
        .with_context(|| format!("{key} is true or false"))?;
    Ok(match key {
        "previews" => json!({"cmd": "previews", "enabled": on}),
        "obs.output" => {
            ensure!(
                on || confirm,
                "Turning obs.output off cuts OBS's sound. Send \"confirm\": true"
            );
            json!({"cmd": "obs", "enable": on})
        }
        "usage_analytics" => json!({
            "cmd": "usage_set",
            "choice": {"enabled": on, "region": current["region"]},
        }),
        _ => json!({"cmd": "deck_setting", "setting": key, "on": on}),
    })
}

fn stem_cache_command(key: &str, value: &Value, confirm: bool, current: &Value) -> Result<Value> {
    let gb = value
        .as_u64()
        .filter(|n| STEM_GB.contains(n))
        .with_context(|| format!("{key} is one of 1, 2, 4, 8, 16 or 0"))?;
    let have = current.as_u64().unwrap_or(0);
    let smaller = gb != 0 && (have == 0 || gb < have);
    ensure!(
        !smaller || confirm,
        "Lowering stem_cache deletes prepared stems. Send \"confirm\": true, as the app asks first"
    );
    Ok(json!({"cmd": "stem_cache", "limit": gb}))
}

fn stop_value(key: &str, stops: &selecta_desk::preferences::Stops) -> Option<Value> {
    Some(match key {
        "stop_memory" => json!(stops.stop_memory),
        "stop_hot" => json!(stops.stop_hot),
        "stop_loops" => json!(stops.stop_loops),
        "stop_sections" => json!(stops.stop_sections),
        "stop_notes" => json!(stops.stop_notes),
        "stop_phrases" => json!(stops.stop_phrases),
        _ => return None,
    })
}

fn deck_value(key: &str, s: &selecta_desk::preferences::Settings) -> Option<Value> {
    Some(match key {
        "sync" => json!(s.sync),
        "lock" => json!(s.lock),
        "remember" => json!(s.remember),
        "live_eject" => json!(s.live_eject),
        "smart_load" => json!(s.smart_load),
        "jog_breaks_sync" => json!(s.jog_breaks_sync),
        "solo_fader" => json!(s.solo_fader),
        "match_loudness" => json!(s.match_loudness),
        "analysis_bpm" => json!(s.analysis_bpm),
        "snap_cue" => json!(s.snap_cue),
        "phrase_call" => json!(s.phrase_call),
        _ => return stop_value(key, &s.stops),
    })
}

struct CheckedSettings {
    desk: Vec<(String, Value)>,
    view: serde_json::Map<String, Value>,
}

fn feature_command(
    key: &str,
    name: &str,
    value: &Value,
    level: Level,
    features: &[Value],
) -> Result<Value> {
    ensure!(
        level >= Full,
        "Refused: {key} needs Full. Choose it under Settings > Privacy > Agent control"
    );
    ensure!(
        features.iter().any(|f| f["key"] == key),
        "Unknown setting {key}. See GET /settings"
    );
    let on = value
        .as_bool()
        .with_context(|| format!("{key} is true or false"))?;
    Ok(json!({"cmd": "feature_set", "name": name, "on": on}))
}

impl Desk {
    /// Current value of every desk key.
    fn setting_values(&self) -> serde_json::Map<String, Value> {
        let s = self.preferences.get();
        let previews = !self.data.lock().catalog.previews_off;
        let outputs = json!(self.audio.status.lock().choice);
        let usage = self.usage.settings();
        let obs = self.obs.lock().is_some();
        let updates = self.updates.settings()["policy"].clone();
        KEYS.iter()
            .map(|key| {
                let v = deck_value(key.key, &s).unwrap_or_else(|| match key.key {
                    "confirm_close" => json!(s.confirm_close),
                    "keep_in_tray" => json!(s.keep_in_tray),
                    "tray_ask" => json!(s.tray_ask),
                    "start_with_windows" => {
                        json!(self.start_with_windows.load(Ordering::Relaxed))
                    }
                    "studio" => json!(s.studio),
                    "stem_cache" => json!(s.stem_cache),
                    "speakers" => json!(s.speakers),
                    "audio_outputs" => outputs.clone(),
                    "obs.output" => json!(obs),
                    "previews" => json!(previews),
                    "updates" => updates.clone(),
                    _ => usage["enabled"].clone(),
                });
                (key.key.to_owned(), v)
            })
            .collect()
    }

    /// Feature flags a testing build lets the DJ change, as `feature.<name>`.
    fn feature_rows(&self) -> Vec<Value> {
        crate::flags::report(&self.root)["list"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|f| {
                json!({
                    "key": format!("feature.{}", f["name"].as_str().unwrap_or_default()),
                    "section": "features", "level": Full, "type": "bool",
                    "note": f["label"], "value": f["next"],
                })
            })
            .collect()
    }

    fn desk_settings(&self) -> Vec<Value> {
        let values = self.setting_values();
        KEYS.iter()
            .map(|key| {
                let mut r = row(key);
                r["value"] = values[key.key].clone();
                r
            })
            .collect()
    }

    // The in-app chat never opens the external control server. Keep account,
    // device, reporting, and external access choices out of its tool results.
    pub(in crate::desk) fn assistant_settings(
        self: &Arc<Self>,
        edit: Option<&Value>,
    ) -> Result<Value> {
        let rows: Vec<_> = self
            .desk_settings()
            .into_iter()
            .filter(|r| {
                !matches!(
                    r["key"].as_str(),
                    Some(
                        "agent"
                            | "audio_outputs"
                            | "usage_analytics"
                            | "updates"
                            | "start_with_windows"
                    )
                )
            })
            .collect();
        let Some(edit) = edit else {
            return Ok(json!(rows));
        };
        let key = edit["key"].as_str().context("Choose a setting")?;
        let current = rows
            .iter()
            .find(|row| row["key"] == key)
            .context("Unavailable setting")?;
        ensure!(
            current["value"] == edit["before"],
            "That setting changed. Review it again."
        );
        let cmd = command(key, &edit["value"], Full, false, &current["value"])?
            .context("Unavailable setting")?;
        self.agent_act(cmd)?;
        let target = KEYS
            .iter()
            .find(|k| k.key == key && !k.flash.is_empty())
            .map(|k| k.flash.to_owned());
        self.agent.flash(target, None);
        Ok(json!({"value": self.setting_values()[key]}))
    }

    /// `GET /settings`: desk keys, feature flags, and the window's `view.*`
    /// keys when the window answers.
    pub(super) fn agent_settings(&self, shared: &Shared) -> Result<(Value, String)> {
        let mut rows = self.desk_settings();
        rows.extend(self.feature_rows());
        let view = self
            .agent
            .app_action(shared, Level::Watch, "prefs", json!({}))
            .map(|(v, _)| v);
        match view {
            Ok(v) => rows.extend(v["settings"].as_array().cloned().unwrap_or_default()),
            Err(e) => rows.push(json!({"section": "view", "error": format!("{e:#}")})),
        }
        let refused: serde_json::Map<String, Value> = REFUSED
            .iter()
            .map(|(k, why)| (k.to_string(), json!(why)))
            .collect();
        Ok((json!({"settings": rows, "refused": refused}), String::new()))
    }

    fn check_settings(
        &self,
        object: &serde_json::Map<String, Value>,
        level: Level,
        confirm: bool,
    ) -> Result<CheckedSettings> {
        let values = self.setting_values();
        let usage = self.usage.settings();
        let features = self.feature_rows();
        let mut desk = vec![];
        let mut view = serde_json::Map::new();
        for (key, value) in object {
            if matches!(key.as_str(), "confirm" | "tint") {
                continue;
            }
            let current = if key == "usage_analytics" {
                &usage
            } else {
                values.get(key).unwrap_or(&Value::Null)
            };
            if let Some(cmd) = settings::command(key, value, level, confirm, current)? {
                desk.push((key.clone(), cmd));
            } else if let Some(name) = key.strip_prefix("feature.") {
                desk.push((
                    key.clone(),
                    feature_command(key, name, value, level, &features)?,
                ));
            } else if key.starts_with("view.")
                || matches!(
                    key.as_str(),
                    "record.minimumBars" | "record.repeats" | "record.review"
                )
            {
                // The DJ's own way to see what an agent does.
                ensure!(
                    (key.starts_with("view.") && key != "view.agentMoves") || level >= Full,
                    "Refused: {key} needs Full. Choose it under Settings > Privacy > Agent control"
                );
                view.insert(key.clone(), value.clone());
            } else {
                bail!("Unknown setting {key}. See GET /settings");
            }
        }
        ensure!(!desk.is_empty() || !view.is_empty(), "Nothing to change");
        Ok(CheckedSettings { desk, view })
    }

    /// `POST /settings {key: value, ..., confirm?, tint?}`. Every value is
    /// checked before anything changes; window keys apply first, together,
    /// then desk keys one by one. A desk command can still fail (a device
    /// that will not open): the error then names what already changed.
    pub(super) fn agent_set(
        self: &Arc<Self>,
        v: &Value,
        level: Level,
        shared: &Shared,
    ) -> Result<(Value, String)> {
        let object = v
            .as_object()
            .context("Send {\"key\": value, ...} from GET /settings")?;
        let confirm = v["confirm"] == true;
        let tint = v["tint"].as_str().filter(|t| tint_ok(t));
        let CheckedSettings { desk, view } = self.check_settings(object, level, confirm)?;
        if !view.is_empty() {
            self.agent.app_action(
                shared,
                Level::Play,
                "prefs",
                json!({"set": view, "tint": tint}),
            )?;
            for key in view.keys() {
                self.agent.note_setting(key, "agent");
            }
        }
        let mut done: Vec<&str> = view.keys().map(String::as_str).collect();
        for (key, cmd) in &desk {
            if let Err(e) = self.agent_act(cmd.clone()) {
                if done.is_empty() {
                    return Err(e);
                }
                bail!("{key}: {e:#}. Already changed: {}", done.join(", "));
            }
            done.push(key);
            let flash = KEYS
                .iter()
                .find(|k| k.key == key && !k.flash.is_empty())
                .map(|k| k.flash.to_owned());
            self.agent.flash(flash, tint);
        }
        let (read, _) = self.agent_settings(shared)?;
        let changed: Vec<&String> = object
            .keys()
            .filter(|k| !matches!(k.as_str(), "confirm" | "tint"))
            .collect();
        let rows: Vec<Value> = read["settings"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|r| changed.iter().any(|k| r["key"] == k.as_str()))
            .cloned()
            .collect();
        Ok((
            json!({"settings": rows}),
            format!("{} settings", changed.len()),
        ))
    }
}

#[cfg(test)]
mod registry {
    #[test]
    fn cue_stops_use_the_same_boolean_command_as_the_decks_page() {
        use super::*;
        for key in [
            "stop_memory",
            "stop_hot",
            "stop_loops",
            "stop_sections",
            "stop_notes",
            "stop_phrases",
        ] {
            assert_eq!(listed(key)["section"], "decks");
            for on in [true, false] {
                assert_eq!(
                    command(key, &json!(on), Play, false, &Value::Null)
                        .unwrap()
                        .unwrap(),
                    json!({"cmd":"deck_setting","setting":key,"on":on})
                );
            }
            assert!(command(key, &json!(1), Play, false, &Value::Null).is_err());
        }
    }

    #[test]
    fn every_key_is_on_the_settings_page_registry() {
        for key in &super::KEYS {
            let listed = super::listed(key.key);
            assert!(listed["label"].is_string(), "{} has no label", key.key);
            assert!(listed["section"].is_string(), "{} has no section", key.key);
        }
    }
}
