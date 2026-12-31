//! Separate, bounded delivery for the Selecta-owned project. No DJ-supplied
//! project settings, endpoint, headers or arbitrary event properties.
use anyhow::{Result, ensure};
use crossbeam_channel::{Sender, bounded};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::sync::{
    Arc, LazyLock,
    atomic::{AtomicBool, Ordering},
};

struct Queue {
    tx: Sender<(Vec<u8>, Arc<AtomicBool>)>,
    open: Arc<AtomicBool>,
    settings: Arc<AtomicBool>,
    cues: Arc<AtomicBool>,
    sent_settings: bool,
}
impl Queue {
    fn share_cues(&mut self, enabled: bool) {
        // A later opt-in must never re-enable a revoked queued edit.
        self.cues.store(false, Ordering::Release);
        self.cues = Arc::new(AtomicBool::new(enabled));
    }
    fn share_settings(&self, enabled: bool) {
        // A revoked snapshot must stay revoked, even if the DJ opts back in.
        self.settings
            .store(enabled && !self.sent_settings, Ordering::Release);
    }
    fn submit(&mut self, mut row: Value, token: &str) -> Result<bool> {
        ensure!(valid(&row), "Invalid usage report");
        let permit = if row["event"] == "settings_changed" {
            if self.sent_settings || !self.settings.load(Ordering::Acquire) {
                return Ok(false);
            }
            self.sent_settings = true;
            self.settings.clone()
        } else if row["event"] == "cue_edit" {
            if !self.cues.load(Ordering::Acquire) {
                return Ok(false);
            }
            self.cues.clone()
        } else {
            self.open.clone()
        };
        row["api_key"] = json!(token);
        Ok(self
            .tx
            .try_send((serde_json::to_vec(&row)?, permit))
            .is_ok())
    }
}
impl Drop for Queue {
    fn drop(&mut self) {
        self.open.store(false, Ordering::Release);
    }
}
static QUEUE: Mutex<Option<Queue>> = Mutex::new(None);
fn project() -> Option<(&'static str, &'static str)> {
    let host = match option_env!("VITE_SELECTA_POSTHOG_REGION")? {
        "us" => "us.i.posthog.com",
        "eu" => "eu.i.posthog.com",
        _ => return None,
    };
    let token = option_env!("VITE_SELECTA_POSTHOG_TOKEN")?;
    (token.starts_with("phc_") && opaque(token)).then_some((host, token))
}
/// The desk and its window each need the project, and get it separately.
pub(crate) fn built_in() -> bool {
    project().is_some_and(|(_, token)| {
        crate::updates::bundled(|_, text| {
            text.windows(token.len())
                .any(|part| part == token.as_bytes())
        })
    })
}
fn opaque(s: &str) -> bool {
    (16..=150).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}
fn layout(s: &str) -> bool {
    let mut parts = s.split('.');
    matches!(
        parts.next(),
        Some("keyboard" | "controller" | "practice" | "review")
    ) && matches!(parts.next(), Some("stack" | "mix" | "browse"))
        && matches!(
            parts.next(),
            Some("snap" | "wide" | "traditional" | "minimal")
        )
        && parts.next().is_none()
}
static REGISTRY: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/settings-registry.json"))
        .expect("invalid settings registry")
});
fn valid_names(value: &Value, registry: &Value) -> bool {
    let Some(names) = value.as_array() else {
        return false;
    };
    !names.is_empty()
        && names.iter().all(|v| {
            v.as_str().is_some_and(|name| {
                let row = &registry[name];
                row["usage"] == true && row["hold"] != true && row["external"] != true
            })
        })
        && names
            .windows(2)
            .all(|pair| pair[0].as_str() < pair[1].as_str())
}

const LIBRARY_FIELDS: &[&str] = &[
    "tracks",
    "credits_cleaned",
    "artist_missing_before",
    "artist_missing_after",
    "artist_repeated_before",
    "artist_repeated_after",
    "versions_labeled",
    "plain_mixes_hidden",
    "model_checked",
    "artwork_files",
    "artwork_checked",
    "artwork_found",
    "artwork_matched",
    "artwork_failed",
    "rules_version",
];
fn valid_library_counts(props: &serde_json::Map<String, Value>) -> bool {
    let count = |key: &str| props.get(key).and_then(Value::as_u64).unwrap_or(u64::MAX);
    let tracks = count("tracks");
    (1..=10_000_000).contains(&tracks)
        && (1..=1000).contains(&count("rules_version"))
        && LIBRARY_FIELDS
            .iter()
            .all(|&key| key == "rules_version" || count(key) <= tracks)
        && count("artwork_checked") <= count("artwork_files")
        && count("artwork_found") + count("artwork_matched") + count("artwork_failed")
            <= count("artwork_checked")
}

fn event_fields(
    event: &str,
    props: &serde_json::Map<String, Value>,
) -> Option<&'static [&'static str]> {
    Some(match event {
        "app_opened" | "first_track_ready" => &[],
        "first_playback" => &["start"],
        "layout_exposure" => &["layout", "seconds"],
        "region_summary" => &["layout", "region", "presses"],
        "library_quality" if valid_library_counts(props) => LIBRARY_FIELDS,
        "settings_changed" => &["names"],
        "cue_edit" => &[
            "edit_kind",
            "selecta_grid",
            "rekordbox_grid",
            "prior_grid",
            "saved_grid",
            "cue_drop",
            "cue_positions",
            "detected_phrases",
            "prior_phrases",
            "saved_phrases",
            "phrase_pins",
        ],
        "desk_issue" => &["issue"],
        "control_summary" => &[
            "layout", "control", "input", "area", "presses", "repeats", "misses",
        ],
        "$set" if props.contains_key("$set") => &["$set"],
        "$set" => &["$unset"],
        _ => return room_event_fields(event),
    })
}

fn room_event_fields(event: &str) -> Option<&'static [&'static str]> {
    match event {
        "room_join_started" | "room_joined" | "room_audio_started" => Some(&["attempt"]),
        "room_join_failed" => Some(&["attempt", "reason"]),
        _ => None,
    }
}

fn numeric_row(value: &Value, bounds: &[i64]) -> bool {
    value.as_array().is_some_and(|row| {
        row.len() == bounds.len()
            && row
                .iter()
                .zip(bounds)
                .all(|(n, max)| n.as_i64().is_some_and(|v| (-1..=*max).contains(&v)))
    })
}
fn numeric_rows(value: &Value, bounds: &[i64]) -> bool {
    value
        .as_array()
        .is_some_and(|rows| rows.len() <= 32 && rows.iter().all(|r| numeric_row(r, bounds)))
}
fn valid_cue_field(key: &str, v: &Value, s: &str) -> bool {
    const T: i64 = 86_400_000;
    match key {
        "edit_kind" => matches!(
            s,
            "grid" | "selecta" | "restore" | "align" | "original" | "cues" | "phrases" | "undo"
        ),
        "selecta_grid" | "rekordbox_grid" | "prior_grid" | "saved_grid" => {
            numeric_row(v, &[360_000, T])
        }
        "cue_drop" | "phrase_pins" => numeric_row(v, &[T; 4]),
        "cue_positions" => numeric_rows(v, &[2, T, T, T, T, T, T, T, T]),
        "detected_phrases" => numeric_rows(v, &[6, T, T]),
        "prior_phrases" | "saved_phrases" => numeric_rows(v, &[6, T, 6, T, T]),
        _ => false,
    }
}

fn valid_event_field(key: &str, v: &Value, s: &str) -> bool {
    match key {
        "start" => matches!(s, "play_press" | "other"),
        "reason" => matches!(
            s,
            "full" | "version" | "missing" | "timeout" | "autoplay" | "other"
        ),
        "layout" => layout(s),
        k if LIBRARY_FIELDS.contains(&k) => v.is_u64(),
        "names" => valid_names(v, &REGISTRY),
        "region" => matches!(
            s,
            "wave"
                | "overview"
                | "detail"
                | "deck"
                | "channel"
                | "mixer"
                | "tracks"
                | "filters"
                | "sources"
                | "library"
        ),
        "issue" => matches!(
            s,
            "output_lost"
                | "room_load"
                | "link"
                | "clock_paused"
                | "output_behind"
                | "control_order"
        ),
        "control" => matches!(s, "play" | "cue" | "snap" | "align"),
        "area" => matches!(s, "small" | "medium" | "large"),
        "input" => matches!(s, "mouse" | "touch" | "pen"),
        "attempt" | "seconds" | "presses" | "repeats" | "misses" => {
            v.as_u64().is_some_and(|n| n <= 1_000_000)
        }
        "$set" => valid_name_update(v),
        "$unset" => *v == json!(["dj_name"]),
        _ => valid_cue_field(key, v, s),
    }
}

fn valid_name_update(v: &Value) -> bool {
    v.as_object().is_some_and(|o| o.len() == 1)
        && v["dj_name"].as_str().is_some_and(|n| {
            n.chars().count() <= 28 && !n.chars().any(|c| c.is_control() || c == '@')
        })
}

fn valid_property(key: &str, v: &Value, fields: &[&str]) -> bool {
    let s = v.as_str().unwrap_or_default();
    match key {
        "schema" => v == 1,
        "platform" => s == "windows",
        "surface" => s == "desk",
        "version" => s == env!("CARGO_PKG_VERSION"),
        "visit" => opaque(s),
        "identity" | "$geoip_disable" => true,
        "partial" => v.is_boolean(),
        k if !fields.contains(&k) => false,
        k => valid_event_field(k, v, s),
    }
}

fn valid(row: &Value) -> bool {
    let Some(obj) = row.as_object() else {
        return false;
    };
    let Some(props) = row["properties"].as_object() else {
        return false;
    };
    let event = row["event"].as_str().unwrap_or_default();
    let Some((kind, id)) = row["distinct_id"].as_str().and_then(|s| s.split_once(':')) else {
        return false;
    };
    if obj.len() != 3
        || !opaque(id)
        || !matches!(kind, "account" | "guest")
        || row["properties"]["identity"] != kind
        || row["properties"]["$geoip_disable"] != true
    {
        return false;
    }
    let Some(fields) = event_fields(event, props) else {
        return false;
    };
    props.len() == 8 + fields.len() && props.iter().all(|(k, v)| valid_property(k, v, fields))
}

pub fn request(v: &Value, available: bool) -> Result<Value> {
    let Some((host, token)) = project().filter(|_| available) else {
        return Ok(json!(false));
    };
    let mut queue = QUEUE.lock();
    match v["action"].as_str() {
        Some("available") => return Ok(json!(true)),
        Some("stop") => *queue = None,
        Some("start") => {
            let (tx, rx) = bounded::<(Vec<u8>, Arc<AtomicBool>)>(32);
            let open = Arc::new(AtomicBool::new(true));
            let active = open.clone();
            let settings = Arc::new(AtomicBool::new(false));
            std::thread::Builder::new()
                .name("selecta-usage".into())
                .spawn(move || {
                    while let Ok((body, permit)) = rx.recv() {
                        if !active.load(Ordering::Acquire) {
                            break;
                        }
                        if !permit.load(Ordering::Acquire) {
                            continue;
                        }
                        #[cfg(windows)]
                        crate::usage::windows::post(host, &body);
                        #[cfg(not(windows))]
                        let _ = (host, body);
                    }
                })?;
            *queue = Some(Queue {
                tx,
                open,
                settings,
                cues: Arc::default(),
                sent_settings: false,
            });
        }
        Some("settings") => {
            let Some(q) = queue.as_ref() else {
                return Ok(json!(false));
            };
            q.share_settings(v["enabled"] == true);
        }
        Some("cues") => {
            let Some(q) = queue.as_mut() else {
                return Ok(json!(false));
            };
            q.share_cues(v["enabled"] == true);
        }
        Some("event") => {
            let Some(q) = queue.as_mut() else {
                return Ok(json!(false));
            };
            return q.submit(v["row"].clone(), token).map(Value::Bool);
        }
        _ => return Ok(json!(false)),
    }
    Ok(json!(true))
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_allowed_property_must_still_belong_to_this_event() {
        let mut row = json!({
            "event":"first_playback","distinct_id":"guest:0123456789012345",
            "properties":{
                "schema":1,"platform":"windows","surface":"desk","version":env!("CARGO_PKG_VERSION"),
                "visit":"0123456789012345","partial":true,"identity":"guest","$geoip_disable":true,
                "start":"play_press"
            }
        });
        assert!(valid(&row));
        row["event"] = json!("room_join_started");
        assert!(!valid(&row));
        row["event"] = json!("$set");
        row["properties"].as_object_mut().unwrap().remove("start");
        row["properties"]["$set"] = json!({"dj_name":"Demo"});
        assert!(valid(&row));
        row["properties"]["$set"] = json!({"dj_name":"x@y"});
        assert!(!valid(&row));
        row["properties"].as_object_mut().unwrap().remove("$set");
        row["properties"]["$unset"] = json!(["dj_name"]);
        assert!(valid(&row));
        row["properties"]["$unset"] = json!(["visit"]);
        assert!(!valid(&row));
    }

    #[test]
    fn library_reports_allow_only_consistent_counts() {
        let mut row = json!({
           "event":"library_quality","distinct_id":"guest:0123456789012345",
           "properties":{
             "schema":1,"platform":"windows","surface":"desk","version":env!("CARGO_PKG_VERSION"),
             "visit":"0123456789012345","partial":false,"identity":"guest","$geoip_disable":true,
             "tracks":50,"credits_cleaned":5,"artist_missing_before":4,"artist_missing_after":3,
             "artist_repeated_before":8,"artist_repeated_after":3,"versions_labeled":10,"plain_mixes_hidden":15,
             "model_checked":2,"artwork_files":48,"artwork_checked":40,"artwork_found":30,
             "artwork_matched":5,"artwork_failed":1,"rules_version":4
           }
        });
        assert!(valid(&row));
        for (field, value) in [
            ("path", json!("example")),
            ("tracks", json!(0)),
            ("credits_cleaned", json!(51)),
            ("artwork_failed", json!(-1)),
            ("artwork_found", json!(35)),
            ("model_checked", json!(1.5)),
            ("artist_repeated_before", json!("artist")),
            ("rules_version", json!(1001)),
        ] {
            let mut invalid = row.clone();
            invalid["properties"][field] = value;
            assert!(!valid(&invalid), "{field}");
        }
        row["properties"]
            .as_object_mut()
            .unwrap()
            .remove("artist_missing_after");
        assert!(!valid(&row));
    }

    #[test]
    fn product_reports_exclude_unknown_properties_and_labs() {
        let mut row = json!({"event":"room_joined","distinct_id":"guest:1234567890123456","properties":{"schema":1,"platform":"windows","surface":"desk","version":env!("CARGO_PKG_VERSION"),"visit":"0123456789012345","partial":false,"identity":"guest","$geoip_disable":true,"attempt":2}});
        assert!(valid(&row));
        row["properties"]["url"] = json!("secret invite");
        assert!(!valid(&row));
        assert_eq!(request(&json!({"action":"start"}), false).unwrap(), false);
    }
    #[test]
    fn settings_reports_only_contain_sorted_names_from_the_public_subset() {
        let registry = json!({
            "view.zoom": {"usage":true},
            "sync": {"usage":true},
            "room.listed": {"usage":true,"hold":true},
            "updates": {"usage":true,"external":true},
            "voice.key": {}
        });
        assert!(valid_names(&json!(["sync", "view.zoom"]), &registry));
        for names in [
            json!([]),
            json!(["sync", "sync"]),
            json!(["view.zoom", "sync"]),
            json!(["view.zoom@practice.mix"]),
            json!(["voice.key"]),
            json!(["updates"]),
            json!(["room.listed"]),
            json!(["sync", "unknown"]),
            json!({"sync":true}),
            json!(["sync",{"name":"sync","value":false}]),
            json!(["sync", 123]),
        ] {
            assert!(!valid_names(&names, &registry), "{names}");
        }
    }
    #[test]
    fn correction_reports_are_numeric_only_and_revocable() {
        let (tx, rx) = bounded(4);
        let mut q = Queue {
            tx,
            open: Arc::new(AtomicBool::new(true)),
            settings: Arc::default(),
            cues: Arc::default(),
            sent_settings: false,
        };
        let row = json!({
            "event":"cue_edit","distinct_id":"guest:0123456789012345",
            "properties":{
                "schema":1,"platform":"windows","surface":"desk","version":env!("CARGO_PKG_VERSION"),
                "visit":"0123456789012345","partial":false,"identity":"guest","$geoip_disable":true,
                "edit_kind":"align","selecta_grid":[120000,0],"rekordbox_grid":[120000,50],
                "prior_grid":[120000,25],"saved_grid":[120000,1200],"cue_drop":[0,10,-1,-1],
                "cue_positions":[[1,50,-1,0,-1,25,-1,200,-1]],"detected_phrases":[[0,0,-1]],
                "prior_phrases":[],"saved_phrases":[],"phrase_pins":[-1,-1,-1,-1]
        }});
        assert!(!q.submit(row.clone(), "test").unwrap());
        assert!(rx.is_empty());
        q.share_cues(true);
        for (key, value) in [
            ("edit_kind", json!("caption")),
            (
                "cue_positions",
                json!([[1, "title", -1, 0, -1, 25, -1, 200, -1]]),
            ),
            ("detected_phrases", json!(vec![[0, 0, -1]; 33])),
            ("saved_grid", json!([120000, 86_400_001])),
            ("saved_phrases", json!([{"name":"text"}])),
            ("path", json!("text")),
        ] {
            let mut bad = row.clone();
            bad["properties"][key] = value;
            assert!(q.submit(bad, "test").is_err(), "{key}");
        }
        assert!(q.submit(row.clone(), "test").unwrap());
        q.share_cues(false);
        q.share_cues(true);
        assert!(!rx.try_recv().unwrap().1.load(Ordering::Acquire));
        assert!(q.submit(row, "test").unwrap());
        assert!(rx.try_recv().unwrap().1.load(Ordering::Acquire));
    }

    #[test]
    fn settings_have_separate_consent_and_queued_reports_can_be_revoked() {
        let (tx, rx) = bounded(4);
        let mut q = Queue {
            tx,
            open: Arc::new(AtomicBool::new(true)),
            settings: Arc::new(AtomicBool::new(false)),
            cues: Arc::default(),
            sent_settings: false,
        };
        let row = json!({
            "event":"settings_changed", "distinct_id":"guest:1234567890123456",
            "properties":{
                "schema":1,"platform":"windows","surface":"desk","version":env!("CARGO_PKG_VERSION"),
                "visit":"0123456789012345","partial":false,"identity":"guest","$geoip_disable":true,
                "names":["sync", "view.zoom"]
            }
        });
        assert!(valid(&row));
        assert!(!q.submit(row.clone(), "test").unwrap());
        assert!(rx.is_empty());
        q.share_settings(true);
        let mut extra = row.clone();
        extra["properties"]["pages"] = json!(["decks"]);
        assert!(q.submit(extra, "test").is_err());
        let mut outside = row.clone();
        outside["properties"]["names"] = json!(["updates"]);
        assert!(q.submit(outside, "test").is_err());
        assert!(q.submit(row.clone(), "test").unwrap());
        assert!(!q.submit(row.clone(), "test").unwrap());
        assert_eq!(rx.len(), 1);
        q.share_settings(false);
        q.share_settings(true);
        assert!(!q.settings.load(Ordering::Acquire));
        let (_, names) = rx.try_recv().unwrap();
        assert!(Arc::ptr_eq(&names, &q.settings));
        assert!(!names.load(Ordering::Acquire));
        let mut other = row;
        other["event"] = json!("app_opened");
        other["properties"].as_object_mut().unwrap().remove("names");
        assert!(q.submit(other, "test").unwrap());
        let (_, names) = rx.try_recv().unwrap();
        assert!(Arc::ptr_eq(&names, &q.open));
    }
}
