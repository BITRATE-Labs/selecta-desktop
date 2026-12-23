//! Separate, bounded delivery for the Selecta-owned project. No DJ-supplied
//! project settings, endpoint, headers or arbitrary event properties.
use anyhow::{Result, ensure};
use crossbeam_channel::{Sender, bounded};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

struct Queue {
    tx: Sender<Vec<u8>>,
    open: Arc<AtomicBool>,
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
    let fields: &[&str] = match event {
        "app_opened" | "first_track_ready" => &[],
        "first_playback" => &["start"],
        "room_join_started" | "room_joined" | "room_audio_started" => &["attempt"],
        "room_join_failed" => &["attempt", "reason"],
        "layout_exposure" => &["layout", "seconds"],
        "region_summary" => &["layout", "region", "presses"],
        "desk_issue" => &["issue"],
        "control_summary" => &[
            "layout", "control", "input", "area", "presses", "repeats", "misses",
        ],
        "$set" if props.contains_key("$set") => &["$set"],
        "$set" => &["$unset"],
        _ => return false,
    };
    props.len() == 8 + fields.len()
        && props.iter().all(|(k, v)| {
            let s = v.as_str().unwrap_or_default();
            match k.as_str() {
                "schema" => v == 1,
                "platform" => s == "windows",
                "surface" => s == "desk",
                "version" => s == env!("CARGO_PKG_VERSION"),
                "visit" => opaque(s),
                "identity" | "$geoip_disable" => true,
                "partial" => v.is_boolean(),
                k if !fields.contains(&k) => false,
                "start" => matches!(s, "play_press" | "other"),
                "reason" => matches!(
                    s,
                    "full" | "version" | "missing" | "timeout" | "autoplay" | "other"
                ),
                "layout" => layout(s),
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
                "$set" => {
                    v.as_object().is_some_and(|o| o.len() == 1)
                        && v["dj_name"].as_str().is_some_and(|n| {
                            n.chars().count() <= 28
                                && !n.chars().any(|c| c.is_control() || c == '@')
                        })
                }
                "$unset" => *v == json!(["dj_name"]),
                _ => false,
            }
        })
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
            let (tx, rx) = bounded::<Vec<u8>>(32);
            let open = Arc::new(AtomicBool::new(true));
            let active = open.clone();
            std::thread::Builder::new()
                .name("selecta-usage".into())
                .spawn(move || {
                    while let Ok(body) = rx.recv() {
                        if !active.load(Ordering::Acquire) {
                            break;
                        }
                        #[cfg(windows)]
                        crate::usage::windows::post(host, &body);
                        #[cfg(not(windows))]
                        let _ = (host, body);
                    }
                })?;
            *queue = Some(Queue { tx, open });
        }
        Some("event") => {
            let Some(q) = queue.as_ref() else {
                return Ok(json!(false));
            };
            let mut row = v["row"].clone();
            ensure!(valid(&row), "Invalid usage report");
            row["api_key"] = json!(token);
            return Ok(json!(q.tx.try_send(serde_json::to_vec(&row)?).is_ok()));
        }
        _ => return Ok(json!(false)),
    }
    Ok(json!(true))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn product_reports_exclude_unknown_properties_and_labs() {
        let mut row = json!({"event":"room_joined","distinct_id":"guest:1234567890123456","properties":{"schema":1,"platform":"windows","surface":"desk","version":env!("CARGO_PKG_VERSION"),"visit":"0123456789012345","partial":false,"identity":"guest","$geoip_disable":true,"attempt":2}});
        assert!(valid(&row));
        row["properties"]["url"] = json!("secret invite");
        assert!(!valid(&row));
        assert_eq!(request(&json!({"action":"start"}), false).unwrap(), false);
    }
}
