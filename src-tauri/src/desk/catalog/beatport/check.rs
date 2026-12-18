//! "Beatport connection check": a fresh sign-in token, the first page of
//! playlists and the first page of one playlist's tracks. It records status
//! codes, key names, value types and which expected fields were missing.
//! Never a token, cookie, password, e-mail address, playlist name or title.
use super::store::{self, Field};
use super::*;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const PAGING: &[&str] = &[
    "next",
    "previous",
    "count",
    "total",
    "total_count",
    "page",
    "per_page",
    "total_pages",
    "next_cursor",
    "cursor",
    "has_more",
    "has_next",
    "links",
    "meta",
];

fn kind(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Bool(_) => "bool",
        Value::Number(n) if n.is_f64() => "number",
        Value::Number(_) => "integer",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}
/// Key names and value types, never values. A key that does not look like a
/// field name (data can be used as a key) is counted, not shown.
pub(super) fn shape(v: &Value, depth: usize) -> Value {
    match v {
        Value::Object(m) if depth < 6 => {
            let mut out = serde_json::Map::new();
            for (k, x) in m.iter().take(200) {
                if (1..=40).contains(&k.len())
                    && k.bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
                {
                    out.insert(k.clone(), shape(x, depth + 1));
                }
            }
            if out.len() < m.len() {
                out.insert("(other keys)".into(), json!(m.len() - out.len()));
            }
            Value::Object(out)
        }
        Value::Array(a) if depth < 6 => {
            json!({"(array)":a.len(),"(first)":a.first().map_or(Value::Null, |x| shape(x, depth + 1))})
        }
        other => json!(kind(other)),
    }
}
fn missing(v: &Value, fields: &[&Field], out: &mut Vec<String>) {
    // A key that is present with a null value counts as present here.
    for f in fields {
        if !f.names.iter().any(|n| v.get(n).is_some()) {
            out.push(format!(
                "{}{}: none of {}",
                f.what,
                if f.required { " (required)" } else { "" },
                f.names.join(", ")
            ));
        }
    }
}

impl Desk {
    pub(super) fn bp_check(&self) -> Result<Value> {
        ensure!(
            self.bp_account()["signed"] == true,
            "Sign in to Beatport first."
        );
        let epoch = self.bp_epoch();
        // A fresh token through the token endpoint when the sign-in allows
        // it; a session without a refresh token keeps its current one.
        let refresh = self.bp_can_refresh();
        let mut steps = vec![match self.bp_access(epoch, refresh) {
            Ok(_) => json!({"step":"sign-in","ok":true,"refreshed":refresh}),
            Err(e) => {
                json!({"step":"sign-in","ok":false,"refreshed":refresh,"error":e.to_string()})
            }
        }];
        let lists = self.bp_check_page(
            &mut steps,
            "playlists",
            "/my/playlists/?page=1&per_page=50",
            epoch,
        );
        let first = lists.as_ref().and_then(|d| {
            store::rows(d)?
                .iter()
                .find_map(|r| store::list_info(r).ok())
        });
        match first {
            Some(list) => {
                self.bp_check_page(
                    &mut steps,
                    "playlist tracks",
                    &format!("/my/playlists/{}/tracks/?page=1&per_page=50", list.id),
                    epoch,
                );
            }
            None => steps.push(json!({"step":"playlist tracks","skipped":"No readable playlist"})),
        }
        let when = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let report = json!({"when":when,"lab":self.bp_lab(),"steps":steps});
        crate::logs::line(&format!("beatport check: {report}"));
        *self.beatport.check.lock() = Some(report.clone());
        Ok(report)
    }
    fn bp_check_page(
        &self,
        steps: &mut Vec<Value>,
        name: &str,
        path: &str,
        epoch: u64,
    ) -> Option<Value> {
        let started = Instant::now();
        let (status, data, after) = match self.bp_fetch(path, epoch) {
            Ok(r) => r,
            Err(e) => {
                steps.push(json!({"step":name,"error":e.to_string()}));
                return None;
            }
        };
        let mut step = json!({"step":name,"status":status,"ms":started.elapsed().as_millis()});
        if let Some(after) = after {
            step["retry_after"] = json!(after);
        }
        if let Some(d) = &data {
            step["shape"] = shape(d, 0);
            step["paging"] = json!(
                PAGING
                    .iter()
                    .filter(|k| d.get(*k).is_some())
                    .collect::<Vec<_>>()
            );
            let mut absent = vec![];
            missing(d, store::PAGE_FIELDS, &mut absent);
            let rows = store::rows(d).unwrap_or_default();
            let parsed = if name == "playlists" {
                if let Some(r) = rows.first() {
                    missing(
                        r.get("playlist").filter(|p| p.is_object()).unwrap_or(r),
                        store::LIST_FIELDS,
                        &mut absent,
                    );
                }
                rows.iter().filter(|r| store::list_info(r).is_ok()).count()
            } else {
                if let Some(r) = rows.first() {
                    missing(r, store::ENTRY_FIELDS, &mut absent);
                    missing(store::inner(r), store::TRACK_FIELDS, &mut absent);
                }
                rows.iter().filter(|r| store::track(r).is_ok()).count()
            };
            step["rows"] = json!(rows.len());
            step["parsed_rows"] = json!(parsed);
            step["missing"] = json!(absent);
        }
        steps.push(step);
        data
    }
    /// For Diagnostics: the last check and the sync's counts.
    pub(crate) fn beatport_diagnostic(&self) -> Value {
        json!({"check":*self.beatport.check.lock(),"sync":self.beatport.sync.lock().summary()})
    }
}
