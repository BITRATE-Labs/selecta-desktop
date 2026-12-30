//! Joining a room and the room's own requests, for every desk. The desktop
//! waits on a thread for `admitted`; the browser asks again between quanta.
use super::field;
use anyhow::{Result, bail};
use selecta_engine::{Actor, Id};
use selecta_room::{Session, stage::Reason};
use serde_json::Value;

/// A room being joined: true once the clock has welcomed this DJ, false
/// while it is still connecting, or why it can't.
pub fn admitted(s: &Session) -> Result<bool> {
    let state = s.status.lock();
    if state.group.as_ref().is_some_and(|g| g.ended.is_some()) {
        bail!("{}", state.message);
    }
    if state.role != Actor::Dj(0) {
        return Ok(true);
    }
    // A dropped lane raises a notice while the client is already redialing.
    // Only a terminal room exit above or the caller's deadline ends admission.
    Ok(false)
}

/// Whether this desk previews tracks for the room (Library → previews).
pub fn previews(s: &Session, enabled: bool) {
    if let Some(g) = &mut s.status.lock().group {
        g.prefetch = enabled;
    }
}

/// Room requests. `automatic` says whether an
/// edit may be previewed without asking (not private, previews on).
pub fn request(s: &Session, cmd: &str, v: &Value, automatic: impl Fn(Id) -> bool) -> Result<()> {
    match cmd {
        "preview" => {
            let id: Option<Id> = field(v, "id")?;
            let safe = id.filter(|i| automatic(*i));
            let reason = match v["reason"].as_str() {
                Some("next") => Reason::Next,
                Some("hover") => Reason::Hover,
                _ => bail!("Choose hover or next track"),
            };
            s.prefetch(safe, reason)
        }
        "lead" => s.lead(field(v, "change")?),
        "manage" => s.manage(field(v, "change")?),
        "react" if v.get("deck").is_some() => s.react_on(field(v, "kind")?, field(v, "deck")?),
        "react" => s.react(field(v, "kind")?),
        "annotate" => s.annotate(field(v, "message")?),
        _ => bail!("Unknown room action"),
    }
}

/// Previews were turned off or a track made private: withdraw the room's.
pub fn clear_previews(s: &Session, enabled: bool) {
    let mut status = s.status.lock();
    if let Some(g) = &mut status.group {
        g.prefetch = enabled;
        drop(status);
        let _ = s.prefetch(None, Reason::Next);
        let _ = s.prefetch(None, Reason::Hover);
    }
}
