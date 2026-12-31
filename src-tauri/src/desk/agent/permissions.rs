//! Permissions for named commands and engine moves. Check before any action.
use super::*;

/// Ops an agent may not send at this level: system ops never, and below
/// Full handoff, grid edits (library data) and stem quality.
pub(super) fn not_for_agents(op: Op, level: Level) -> Option<&'static str> {
    use Op::*;
    match op {
        Ready | Retry | Resume => Some("is internal to the engine"),
        Mic => Some("puts a voice on air. Only the DJ does that"),
        _ if level >= Level::Full => None,
        Claim | Offer | Decline | Release => Some("passes a deck between DJs. It needs Full"),
        Grid => Some("edits the beatgrid, which is library data. It needs Full"),
        DetailedParts => Some("is changed from the deck. It needs Full"),
        _ => None,
    }
}

/// A batch for POST /do that asks for reports and changes nothing.
pub(super) fn only_reads(body: &[u8]) -> bool {
    let batch: Value = serde_json::from_slice(body).unwrap_or_default();
    batch["actions"].as_array().is_some_and(|actions| {
        actions.iter().all(|a| {
            matches!(
                a["cmd"].as_str(),
                Some("midi" | "midi_ports" | "headset_state" | "takes" | "features" | "build")
            )
        })
    })
}

fn selecta_account(op: &str) -> bool {
    matches!(
        op,
        "connect"
            | "sign_in"
            | "open_page"
            | "allow"
            | "poll"
            | "session"
            | "account"
            | "cancel_sign_in"
            | "disconnect"
            | "profile"
            | "release"
    ) || op.starts_with("friend")
        || op.starts_with("assistant_")
}

fn private_request(cmd: &str, v: &Value) -> Option<&'static str> {
    let op = v["op"].as_str().unwrap_or_default();
    Some(match cmd {
        "discord_activity" => "only the DJ chooses what to share on Discord",
        "soundcloud_connect" => "it signs in to an account",
        "soundcloud_set" => "only the DJ can see private uploads, link a set or send its audio",
        "selecta_vault" | "selecta_send" => {
            "only the DJ chooses music to send to or get from an account"
        }
        "selecta" if selecta_account(op) => "it signs in to or out of an account",
        "beatport" if matches!(op, "signin" | "cancel_signin" | "disconnect") => {
            "it signs in to or out of an account"
        }
        "computers"
            if v["action"].as_str().is_some_and(|action| {
                matches!(action, "offer" | "join" | "decide") || action.starts_with("browser_")
            }) =>
        {
            "pairing opens a whole library to another computer. The DJ does it in Settings"
        }
        _ => return None,
    })
}

fn reporting_request(cmd: &str, v: &Value) -> Option<&'static str> {
    Some(match cmd {
        "usage_set" if !v["choice"]["project_token"].is_null() => {
            "the analytics project token is a secret"
        }
        "selecta_analytics"
            if v["action"] == "settings" || v["row"]["event"] == "settings_changed" =>
        {
            "only the DJ can share the names of changed settings"
        }
        _ => return None,
    })
}

fn visuals_input(v: &Value) -> Option<&'static str> {
    let layout = &v["layout"];
    Some(match v["action"].as_str()? {
        "take" if crate::desk::stage::spout_input::in_layout(layout) => {
            "a Spout input needs the DJ's own Take"
        }
        "take" if camera::in_layout(layout) => "a webcam layer needs the DJ's own Take",
        "dmx" => "only the DJ sends lighting controls",
        "listener_link" => "only the DJ can show the public listener code on stream",
        _ => return None,
    })
}

fn live_input(cmd: &str, v: &Value) -> Option<&'static str> {
    Some(match cmd {
        "broadcast" => "only the DJ manages broadcast profiles and output",
        "camera" => "only the DJ turns the webcam on, with a click in Visuals",
        "stage" if v.get("spoutInput").is_some() => "only the DJ selects a Spout input",
        "visuals" => return visuals_input(v),
        // Talking to the crowd starts with the DJ's own hand. Off is allowed.
        "local_audio"
            if matches!(v["name"].as_str(), Some("mic" | "miccue"))
                && v["value"].as_f64() != Some(0.) =>
        {
            "only the DJ turns a microphone on"
        }
        "audio"
            if v["choice"]["microphone"]
                .as_str()
                .is_some_and(|m| !m.is_empty())
                || !v["choice"]["asio"]["mic"].is_null() =>
        {
            "only the DJ chooses a microphone. Leave it out"
        }
        // Messages and voice chat between DJs are private conversations.
        "annotate" => "only the DJ sends messages to other DJs",
        "sharing" if v["action"] == "voice" => "only the DJ uses voice chat",
        "voice_key" => "only the DJ chooses how to talk",
        _ => return None,
    })
}

/// Native dialogs, window state and display-only commands belong to the DJ's window.
fn window_request(cmd: &str, v: &Value) -> Option<&'static str> {
    Some(match cmd {
        "agent_bridge" => "it is the window's half of /ui, /act and /scene",
        "playlist_pick" => {
            "it opens a file dialog on the DJ's screen. Import by path with POST /playlists"
        }
        "recordings" if v["action"] == "choose" && v["path"].is_null() => {
            "it opens a folder dialog on the DJ's screen. Send path"
        }
        "settings" => "use GET /settings or POST /settings for individual controls",
        "snapshot" => "it drains what the screen reads. Use GET /state",
        "shown" | "buffer_hints" => "the window sends it to draw itself",
        _ => return None,
    })
}

/// Commands refused at every level, and why: account secrets, the agent's
/// own access, the window's internals and test hooks.
pub(super) fn never(cmd: &str, v: &Value) -> Option<&'static str> {
    if let Some(why) = private_request(cmd, v)
        .or_else(|| reporting_request(cmd, v))
        .or_else(|| live_input(cmd, v))
        .or_else(|| window_request(cmd, v))
    {
        return Some(why);
    }
    Some(match cmd {
        "agent" => "an agent never raises its own access. Lower it with POST /access",
        "profiles" => "only the DJ manages Selecta profiles",
        "updates" if !v["endSession"].is_null() => {
            "only the DJ can end a session to update Selecta"
        }
        // Engine changes go through the checked path: {op, side, value}.
        "control" => "send engine changes as {\"op\", \"side\", \"value\"}",
        c if c.starts_with("qa_") => "it is for tests only",
        _ => return None,
    })
}

/// Requests that end or replace something the DJ is using: a recording,
/// a feed, a device, the room's owner, a set of tracks or trust. They need
/// `"confirm": true` at Full, like deletions.
fn ends(cmd: &str, v: &Value) -> bool {
    let action = v["action"]
        .as_str()
        .or(v["change"]["action"].as_str())
        .unwrap_or_default();
    match cmd {
        "stop" | "disarm_recording" | "audio" | "midi_patch" | "review" | "retry" | "join"
        | "host" | "track_tags" => true,
        "obs" | "devices" => v["enable"] == false,
        "midi_decks" => matches!(action, "assign" | "reset"),
        "obs_control" => action == "forget",
        "manage" => matches!(action, "transfer" | "revoke" | "propose"),
        "stem_cache" => !v["limit"].is_null(),
        "playlist" => matches!(action, "replace" | "exclude" | "additions"),
        "updates" => action == "restart",
        "sharing" => action == "save",
        _ => false,
    }
}
/// True when a request removes the DJ's data: the app asks before these.
pub(super) fn deletes(cmd: &str, v: &Value) -> bool {
    if cmd == "cues" {
        match v["action"].as_str() {
            Some("note") => return v["text"] == "",
            Some("put") => {
                return v["puts"].as_array().is_some_and(|puts| {
                    puts.iter().any(|p| {
                        p["now"].is_null()
                            || p["now"]["hidden"] == true
                            || ["name", "note"].iter().any(|&k| {
                                p["was"][k].as_str().is_some_and(|s| !s.is_empty())
                                    && p["now"][k] == ""
                            })
                    })
                });
            }
            _ => {}
        }
    }
    if cmd == "playlist" && v["action"] == "merge" {
        return true;
    }
    const WORDS: [&str; 7] = [
        "delete", "remove", "clear", "forget", "trash", "unbind", "unlink",
    ];
    // Any part of a name: `remove_rows`, and `music_remove` too.
    fn word(s: &str) -> bool {
        s.split('_').any(|p| WORDS.iter().any(|w| p.starts_with(w)))
    }
    fn any(v: &Value, depth: u8) -> bool {
        v.as_object().is_some_and(|o| {
            o.iter().any(|(k, x)| {
                k != "cmd"
                    && ((word(k) && !x.is_null() && *x != false)
                        || x.as_str().is_some_and(word)
                        || (depth > 0 && any(x, depth - 1)))
            })
        })
    }
    word(cmd) || any(v, 1)
}

fn full_command(cmd: &str, v: &Value) -> Result<Value> {
    // Leaving or closing goes through POST /room/leave, which checks
    // for a playing deck and a room that follows this clock.
    if cmd == "offline" || (cmd == "manage" && v["change"]["action"] == "close_room") {
        bail!("\"{cmd}\" is refused: use POST /room/leave, which checks the set first");
    }
    ensure!(
        !deletes(cmd, v) || v["confirm"] == true,
        "\"{cmd}\" deletes data. Send \"confirm\": true, as the app asks first"
    );
    ensure!(
        !ends(cmd, v) || v["confirm"] == true,
        "\"{cmd}\" ends or replaces something in use. Send \"confirm\": true"
    );
    let mut out = v.clone();
    if let Some(o) = out.as_object_mut() {
        o.remove("confirm");
    }
    Ok(out)
}

/// Named commands an agent may send in `/do`, and why the rest are refused.
pub(super) fn named(cmd: &str, v: &Value, level: Level) -> Result<Value> {
    let refuse = |why: &str| Err(anyhow!("\"{cmd}\" is refused: {why}"));
    if let Some(why) = never(cmd, v) {
        return refuse(why);
    }
    if level >= Level::Full && !matches!(cmd, "phones" | "midi_view" | "dual") {
        return full_command(cmd, v);
    }
    let full = "it needs Full. Choose Full under Settings > Privacy > Agent control";
    match cmd {
        "phones" => {
            let op = v["op"].as_str().unwrap_or_default();
            ensure!(
                matches!(op, "cue" | "master" | "sample" | "blend" | "level"),
                "\"phones\" allows only cue, master, sample, blend and level"
            );
            let mut out = json!({"cmd": "phones", "op": op});
            for k in ["side", "value"] {
                if !v[k].is_null() {
                    out[k] = v[k].clone();
                }
            }
            Ok(out)
        }
        "midi_view" => Ok(json!({"cmd": "midi_view", "side": v["side"], "quant": v["quant"]})),
        "dual" => Ok(json!({"cmd": "dual", "side": v["side"]})),
        "deck_setting" => refuse("use POST /settings"),
        _ => refuse(full),
    }
}
