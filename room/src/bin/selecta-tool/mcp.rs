//! `SelectaTool mcp`: a stdio MCP server over the desktop's loopback agent
//! API. It reads the address from `agent-local.json` on every call (Stop
//! agent issues a new token) and never prints the token or the address.
use serde_json::{Map, Value, json};
use std::{
    io::{self, BufRead, Read, Write},
    net::{SocketAddr, TcpStream},
    path::Path,
    time::Duration,
};

/// Newest first. `MODERN` carries its version in each request's `_meta`;
/// the rest use the `initialize` handshake.
const MODERN: &str = "2026-07-28";
const LEGACY: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION_KEY: &str = "io.modelcontextprotocol/protocolVersion";

const INSTRUCTIONS: &str = "Operates the Selecta DJ desktop app running on this PC through its agent access (Watch reads, Play plays, Full does anything the DJ can except sign-ins). Start with get_state. Decks are 1-based. Changes go through the same path as the mouse, so the DJ sees them at once and can override them. Prefer the dedicated tools; ui reaches every other visible control. Read state back before retrying anything that timed out.";

struct Server {
    profile: super::Profile,
}

pub fn run(app: &Path, args: &[String]) -> anyhow::Result<()> {
    let server = profile(app, args)?;
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        if let Some(reply) = server.message(&line) {
            serde_json::to_writer(&mut out, &reply)?;
            writeln!(out)?;
            out.flush()?;
        }
    }
    Ok(())
}

fn error(id: Value, code: i64, message: &str, data: Option<Value>) -> Value {
    let mut e = json!({"code": code, "message": message});
    if let Some(d) = data {
        e["data"] = d;
    }
    json!({"jsonrpc": "2.0", "id": id, "error": e})
}

impl Server {
    fn message(&self, line: &str) -> Option<Value> {
        let Ok(msg) = serde_json::from_str::<Value>(line) else {
            return Some(error(Value::Null, -32700, "Parse error", None));
        };
        let Some(method) = msg["method"].as_str() else {
            // A response to us (we send no requests) or junk.
            return msg
                .get("id")
                .map(|id| error(id.clone(), -32600, "Invalid request", None));
        };
        // Notifications (no id) need no answer.
        let id = msg.get("id")?.clone();
        let params = &msg["params"];
        let modern = match params["_meta"][VERSION_KEY].as_str() {
            None => false,
            Some(MODERN) => true,
            Some(v) => {
                let supported: Vec<&str> = [MODERN].into_iter().chain(LEGACY).collect();
                return Some(error(
                    id,
                    -32022,
                    "Unsupported protocol version",
                    Some(json!({"supported": supported, "requested": v})),
                ));
            }
        };
        let info = json!({"name": "selecta-desk", "version": env!("CARGO_PKG_VERSION")});
        let mut result = match method {
            "initialize" => {
                let asked = params["protocolVersion"].as_str().unwrap_or_default();
                let version = LEGACY
                    .into_iter()
                    .find(|v| *v == asked)
                    .unwrap_or(LEGACY[0]);
                json!({"protocolVersion": version, "capabilities": {"tools": {}},
                    "serverInfo": info, "instructions": INSTRUCTIONS})
            }
            "server/discover" => json!({
                "supportedVersions": [MODERN], "capabilities": {"tools": {}},
                "instructions": INSTRUCTIONS, "ttlMs": 3_600_000, "cacheScope": "public"
            }),
            "ping" => json!({}),
            "tools/list" => json!({"tools": tools()}),
            "tools/call" => {
                let name = params["name"].as_str().unwrap_or_default();
                let empty = Value::Object(Map::new());
                let args = params.get("arguments").unwrap_or(&empty);
                match self.call(name, args) {
                    None => return Some(error(id, -32602, &format!("Unknown tool: {name}"), None)),
                    Some(Ok(v)) => {
                        json!({"content": [{"type": "text", "text": v.to_string()}], "isError": false})
                    }
                    Some(Err(text)) => {
                        json!({"content": [{"type": "text", "text": text}], "isError": true})
                    }
                }
            }
            _ => return Some(error(id, -32601, "Method not found", None)),
        };
        // DiscoverResult always says it is complete.
        if modern || method == "server/discover" {
            result["resultType"] = json!("complete");
            result["_meta"] = json!({"io.modelcontextprotocol/serverInfo": info});
        }
        Some(json!({"jsonrpc": "2.0", "id": id, "result": result}))
    }

    /// `None` is an unknown tool. `Err` is a message for the model.
    fn call(&self, name: &str, a: &Value) -> Option<Result<Value, String>> {
        let s = |k: &str| a[k].as_str().unwrap_or_default();
        let pick = |keys: &[&str]| {
            let mut m = Map::new();
            for k in keys {
                if let Some(v) = a.get(*k).filter(|v| !v.is_null()) {
                    m.insert((*k).into(), v.clone());
                }
            }
            Value::Object(m)
        };
        Some(match name {
            "get_state" => self.get("state"),
            "describe_controls" => self.get("controls"),
            "midi_learn" => match s("action") {
                "targets" => Ok(midi_targets()),
                "status" | "select" => self.learn(a),
                _ => Err("Choose targets, status or select. Save a binding in MIDI Learn.".into()),
            },
            "search_library" => {
                let limit = a["limit"].as_u64().unwrap_or(25);
                self.get(&format!("library?q={}&limit={limit}", enc(s("query"))))
            }
            "get_track" => {
                let analysis = if a["analysis"] == true {
                    "?analysis=1"
                } else {
                    ""
                };
                self.get(&format!("track/{}{analysis}", enc(s("id"))))
            }
            "load_track" => (|| {
                let load = self.post("load", &pick(&["id", "deck"]), 15)?;
                let deck = load["deck"].clone();
                let until = json!({"until": {"deck_ready": {"deck": deck}}, "timeout_ms": 20_000});
                let ready = self.post("wait", &until, 30)?;
                Ok(json!({"load": load, "ready": ready}))
            })(),
            // An import by path can take a while.
            "act" => self.post("do", &pick(&["actions", "tint"]), 120),
            "playlists" => match s("action") {
                "" | "list" => match s("key") {
                    "" => self.get("playlists"),
                    key => self.get(&format!("playlists?key={}", enc(key))),
                },
                // The desk checks every field and names what is wrong.
                _ => self.post("playlists", a, 120),
            },
            "record" => self.post("record", a, 60),
            "dialog" => match s("button") {
                "" => self.get("dialog"),
                _ => self.post("dialog", a, 15),
            },
            "quit" => self.post("quit", a, 15),
            "visuals" => match s("action") {
                "" | "list" => self.get("visuals"),
                action @ ("preview" | "take") => (|| {
                    let mut body = pick(&["venue", "name", "revision"]);
                    body["action"] = json!(action);
                    if body.get("venue").is_none() {
                        body["venue"] = json!("simple");
                    }
                    if let Some(ms) = a.get("fade_ms").filter(|v| !v.is_null()) {
                        body["fadeMs"] = ms.clone();
                    }
                    let scene = self.post("scene", &body, 15)?;
                    Ok(json!({"result": scene, "visuals": self.get("visuals")?}))
                })(),
                "do" => self.post("visuals", &json!({"do": s("name")}), 15),
                _ => Err("action is list, do, preview or take".into()),
            },
            "room" => {
                let opts = [
                    "share_library",
                    "open_control",
                    "auto_approve",
                    "requests",
                    "reactions",
                    "public",
                ];
                match s("action") {
                    "" | "status" => self.get("room"),
                    "host" => {
                        let mut body = pick(&opts);
                        body["name"] = json!(s("name"));
                        self.post("room/host", &body, 120)
                    }
                    "settings" => self.post("room/settings", &pick(&opts), 120),
                    "person" => {
                        let mut body = pick(&["target", "confirm"]);
                        body["action"] = json!(s("do"));
                        self.post("room/person", &body, 120)
                    }
                    "leave" => self.post("room/leave", &pick(&["close", "force"]), 120),
                    _ => Err("action is status, host, settings, person or leave".into()),
                }
            }
            "settings" => match s("action") {
                "" | "get" => self.get("settings").map(|mut all| {
                    // Discovery by section keeps the answer short.
                    if let (Some(section), Some(rows)) =
                        (a["section"].as_str(), all["settings"].as_array_mut())
                    {
                        rows.retain(|r| r["section"] == section);
                    }
                    all
                }),
                "set" => (|| {
                    let mut values = a["values"].clone();
                    let body = values
                        .as_object_mut()
                        .ok_or("set needs values: {key: value}")?;
                    for k in ["confirm", "tint"] {
                        if let Some(v) = a.get(k).filter(|v| !v.is_null()) {
                            body.insert(k.into(), v.clone());
                        }
                    }
                    self.post("settings", &values, 15)
                })(),
                _ => Err("action is get or set".into()),
            },
            "ui" => match s("action") {
                "" | "list" => self.get("ui"),
                action @ ("click" | "set" | "choose" | "type" | "key" | "drag") => {
                    let mut body = pick(&["selector", "value", "to"]);
                    body["action"] = json!(action);
                    self.post("act", &body, 15)
                }
                _ => Err("action is list, click, set, choose, type, key or drag".into()),
            },
            "sharing" => match s("action") {
                "" | "get" => self.get("sharing"),
                "save" => self.post("sharing", &pick(&["rules", "friends", "confirm"]), 15),
                _ => Err("action is get or save".into()),
            },
            "lower_access" => self.post("access", &pick(&["level"]), 15),
            "get_events" => {
                let wait = a["wait_ms"].as_u64().unwrap_or(0).min(30_000);
                let after = a["after"].as_u64().unwrap_or(0);
                self.http(
                    "GET",
                    &format!("events?after={after}&wait_ms={wait}"),
                    None,
                    wait / 1000 + 15,
                )
            }
            "wait_for" => {
                let ms = a["timeout_ms"].as_u64().unwrap_or(10_000);
                self.post("wait", &pick(&["until", "timeout_ms"]), ms / 1000 + 15)
            }
            _ => return None,
        })
    }

    fn learn(&self, args: &Value) -> Result<Value, String> {
        // Let the DJ open Learn, supply the physical input and save it.
        // Never forward a generic action or a replacement confirmation.
        let mut request = json!({"cmd":"binding", "action":"status"});
        if args["action"] == "select" {
            let target = args["target"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or("Choose a target from midi_learn targets")?;
            let ticket = args["ticket"]
                .as_u64()
                .ok_or("Read the current ticket with midi_learn status")?;
            request = json!({"cmd":"binding","action":"point","target":target,"ticket":ticket});
        }
        let reply = self.post("do", &json!({"actions":[request]}), 15)?;
        let result = &reply["results"][0];
        if result["accepted"] != true {
            return Err(result["error"]
                .as_str()
                .unwrap_or("Open MIDI Learn in Selecta")
                .to_owned());
        }
        let value = &result["value"];
        Ok(json!({"session":value["session"],"ports":value["ports"]}))
    }
    fn get(&self, route: &str) -> Result<Value, String> {
        self.http("GET", route, None, 15)
    }
    fn post(&self, route: &str, body: &Value, secs: u64) -> Result<Value, String> {
        self.http("POST", route, Some(body), secs)
    }

    fn address(&self) -> Result<(u16, String), String> {
        self.profile.check_current().map_err(|e| e.to_string())?;
        let file = self.profile.root().join("agent-local.json");
        let Ok(data) = std::fs::read(&file) else {
            return Err(format!(
                "Agent control has never been turned on for this Selecta profile. {}",
                how("Play")
            ));
        };
        serde_json::from_slice::<(u16, String)>(&data)
            .ok()
            .filter(|(port, token)| {
                *port >= 1024 && token.len() == 32 && token.bytes().all(|b| b.is_ascii_hexdigit())
            })
            .ok_or_else(|| "The saved agent address is invalid. Choose a level in Selecta under Settings > Privacy > Agent control to renew it.".into())
    }

    fn http(
        &self,
        method: &str,
        route: &str,
        body: Option<&Value>,
        secs: u64,
    ) -> Result<Value, String> {
        let (port, token) = self.address()?;
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let down = || {
            if selecta_room::playlists::in_tray(self.profile.base()) {
                return "Selecta is in the tray, where agent control is off. Ask the DJ to open it from the tray icon.".to_owned();
            }
            "Selecta is not answering: it is not running, or its agent access is Off. Ask the DJ to open Selecta and choose a level in Settings > Privacy > Agent control.".to_owned()
        };
        let mut stream =
            TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(|_| down())?;
        let body = body.map(Value::to_string).unwrap_or_default();
        let request = format!(
            "{method} /{token}/{route} HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let mut raw = Vec::new();
        stream
            .set_read_timeout(Some(Duration::from_secs(secs)))
            .and_then(|_| stream.write_all(request.as_bytes()))
            .and_then(|_| stream.read_to_end(&mut raw))
            .map_err(|_| {
                format!("No confirmed answer from Selecta within {secs} s. Read the state back before retrying.")
            })?;
        let text = String::from_utf8_lossy(&raw);
        let (head, json_body) = text.split_once("\r\n\r\n").ok_or_else(down)?;
        let status: u16 = head
            .split(' ')
            .nth(1)
            .and_then(|s| s.parse().ok())
            .ok_or_else(down)?;
        let value: Value = serde_json::from_str(json_body).unwrap_or(Value::Null);
        if status == 200 {
            return Ok(value);
        }
        let why = value["error"].as_str().unwrap_or("no reason given");
        if status == 403 {
            if let Some(need) = value["need"].as_str() {
                // The refusal names what is needed; read the current level.
                let have = self
                    .get("state")
                    .ok()
                    .and_then(|s| s["agent"]["level"].as_str().map(title))
                    .unwrap_or_else(|| "lower".into());
                return Err(format!(
                    "Selecta's agent access is {have}; this needs {}. {}",
                    title(need),
                    how(&title(need))
                ));
            }
            return Err(format!("Selecta refused this: {why}"));
        }
        Err(format!("Selecta answered {status}: {why}"))
    }
}

/// Access is the DJ's choice: never tell a model to restart the app.
fn how(level: &str) -> String {
    format!("Ask the DJ to choose {level} in Settings > Privacy > Agent control.")
}

fn title(level: &str) -> String {
    let mut c = level.chars();
    c.next()
        .map(|f| f.to_uppercase().chain(c).collect())
        .unwrap_or_default()
}

/// Percent-encodes everything outside the URL's unreserved set.
fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Pin agent-local.json to one profile while allowing token rotation in it.
/// An explicit --profile DIR keeps working without a launcher or registry.
fn profile(app: &Path, args: &[String]) -> anyhow::Result<Server> {
    let profile = match args {
        [] => super::current_profile(app)?,
        [flag, dir] if flag == "--profile" => super::Profile::explicit(Path::new(dir))?,
        _ => anyhow::bail!("Use: SelectaTool mcp [--profile DIR]"),
    };
    Ok(Server { profile })
}

#[test]
fn profiles_pin_mcp_to_one_desk_and_keep_explicit_directories_independent() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let app = dir.path();
    let base = app.join("Data");
    let mut book = selecta_room::profiles::Book::open(&base)?;
    let id = book.create("Second", |_| Ok(()))?;
    book.select(&id)?;
    let server = profile(app, &[])?;
    assert_eq!(server.profile.root(), book.root());
    assert_eq!(server.profile.base(), base);
    let selected = ["--profile".into(), book.root().to_string_lossy().into()];
    let managed = profile(app, &selected)?;
    assert_eq!(managed.profile.base(), base.canonicalize()?);
    assert!(profile(app, &["--profile".into(), base.to_string_lossy().into()]).is_err());
    book.select("default")?;
    assert!(server.address().unwrap_err().contains("profile changed"));
    assert!(managed.address().unwrap_err().contains("profile changed"));
    assert!(profile(app, &selected).is_err());
    std::fs::write(base.join("profiles.json"), "{")?;
    assert!(profile(app, &[]).is_err());
    let path = dir.path().join("standalone");
    let explicit = profile(app, &["--profile".into(), path.to_string_lossy().into()])?;
    assert_eq!(explicit.profile.root(), path);
    assert_eq!(explicit.profile.base(), path);
    Ok(())
}

pub(super) fn midi_targets() -> Value {
    let controls: Value = serde_json::from_str(include_str!("../../../../src/midi-actions.json"))
        .expect("MIDI actions");
    json!({
        "deck": controls["deck"], "mix": controls["mix"], "visuals": controls["visuals"],
        "target":"Use a through h for decks 1 through 8, left or right for the active deck on that side, mix for mixer controls, and visuals for the picture. For example a.play, left.cue, mix.talk or visuals.next. Only decks 1 to 4 and left or right have dual.",
        "learn":"Open MIDI Learn. With Full access, call midi_learn status, then select using the current session ticket and target. Move the hardware control and review the binding in Selecta."
    })
}

pub(super) fn tools() -> Value {
    let read = json!({"readOnlyHint": true, "openWorldHint": false});
    let write = json!({"readOnlyHint": false, "destructiveHint": false, "openWorldHint": false});
    // At Full these reach deletions, devices, sharing and the room.
    let reach = json!({"readOnlyHint": false, "destructiveHint": true, "openWorldHint": false});
    let none = json!({"type": "object", "properties": {}, "additionalProperties": false});
    let deck =
        json!({"type": "integer", "minimum": 1, "maximum": 8, "description": "1-based deck"});
    let flag = |d: &str| json!({"type": "boolean", "description": d});
    json!([
        {"name": "get_state", "annotations": read, "inputSchema": none,
         "description": "Watch. Returns every deck (track, playing, position, bar/beat, BPM, sync, mixer, stems, time to the drop), the mixer, FX, recording, room and the agent's own access level."},
        {"name": "describe_controls", "annotations": read, "inputSchema": none,
         "description": "Watch. Returns every engine control act can change: name, per deck or mixer-wide, range, and whether agents may use it."},
        {"name":"midi_learn", "annotations":write,
         "description":"List MIDI targets offline. With Full access, status reads MIDI Learn. Ask the DJ to open it. Use select with session.ticket and a target to highlight a control. The DJ moves the hardware and approves the binding on screen.",
         "inputSchema":{"type":"object","required":["action"],"additionalProperties":false,"properties":{
             "action":{"enum":["targets","status","select"]},
             "ticket":{"type":"integer","minimum":0,"description":"Required for select. Use the latest session.ticket."},
             "target":{"type":"string","description":"Required for select. For example a.play or left.cue."}
         }}},
        {"name": "search_library", "annotations": read,
         "description": "Watch. Returns matching tracks: id, title, artist, key, BPM, has_grid, private. Never file paths.",
         "inputSchema": {"type": "object", "properties": {
            "query": {"type": "string", "description": "Words to match in title or artist; empty lists all"},
            "limit": {"type": "integer", "minimum": 1, "maximum": 200, "default": 25}}}},
        {"name": "get_track", "annotations": read,
         "description": "Watch. Returns a track's details, grid marks and cues. analysis adds the measured grid and suggested cues (loaded tracks only).",
         "inputSchema": {"type": "object", "required": ["id"], "properties": {
            "id": {"type": "string"}, "analysis": {"type": "boolean"}}}},
        {"name": "load_track", "annotations": write,
         "description": "Play. Loads a track onto a deck (default: the first free one), waits until it is ready, and returns the deck and whether it became ready. Refused on a playing deck.",
         "inputSchema": {"type": "object", "required": ["id"], "properties": {
            "id": {"type": "string"}, "deck": deck}}},
        {"name": "act", "annotations": reach,
         "description": "Play. Applies a batch of up to 64 control changes in order, all checked first; nothing happens if any would be refused. Returns each change with the value read back, or why not. See describe_controls. At Full, any app command too ({\"cmd\": ...} as listed in docs/Agent-coverage.md); one that deletes data or ends something in use (recording, OBS feed, controller, audio outputs, playlist contents, sharing) needs \"confirm\": true, so ask the DJ first. Eject with {\"op\":\"unload\",\"side\":0}: your own paused deck, also in a room. Leave a room with the room tool.",
         "inputSchema": {"type": "object", "required": ["actions"], "properties": {
            "actions": {"type": "array", "maxItems": 64, "items": {"type": "object"},
              "description": "Engine changes like {\"op\":\"fader\",\"side\":0,\"value\":0.8} (side is 0-based), named commands phones, midi_view, dual, or at Full any app command"},
            "tint": {"type": "string", "description": "#rrggbb colour for the on-screen flash"}}}},
        {"name": "playlists", "annotations": reach,
         "description": "list (Watch) returns every playlist, or one playlist's rows with key. The rest need Full and return the playlist read back: import (path to an M3U, M3U8, XML or .selecta file on this PC; name when it holds several; its tracks must already be in the library, else add their folder with act {\"cmd\":\"import\",\"path\":...}), create (name, ids), rename, add (ids, position), move (id, from, to), remove (rows) and delete. Positions are 1-based. Linked playlists cannot be edited. The screen follows at once.",
         "inputSchema": {"type": "object", "properties": {
            "action": {"enum": ["list", "import", "create", "rename", "add", "move", "remove", "delete"], "default": "list"},
            "key": {"type": "string", "description": "From list"},
            "path": {"type": "string", "description": "import: full path of the file"},
            "name": {"type": "string"},
            "ids": {"type": "array", "items": {"type": "string"}, "description": "create, add: track ids from search_library"},
            "position": {"type": "integer", "minimum": 1, "description": "add: where the first one goes; absent adds at the end"},
            "allow_duplicates": flag("add: allow a track that is already there"),
            "id": {"type": "string", "description": "move: the track now at from"},
            "from": {"type": "integer", "minimum": 1},
            "to": {"type": "integer", "minimum": 1},
            "rows": {"type": "array", "items": {"type": "object"}, "description": "remove: [{\"position\": 3, \"id\": \"...\"}]"},
            "confirm": flag("remove, delete: required. Only when the DJ asked")}}},
        {"name": "record", "annotations": reach,
         "description": "Full. start records this desk, solo or in a room (replay and wav default to true); stop saves it, returns its name and needs confirm.",
         "inputSchema": {"type": "object", "required": ["action"], "properties": {
            "action": {"enum": ["start", "stop"]},
            "replay": flag("start: save the editable replay"),
            "wav": flag("start: save the stereo WAV"),
            "confirm": flag("stop: required. Only when the DJ asked")}}},
        {"name": "dialog", "annotations": reach,
         "description": "Without button (Watch): the open dialog's title and buttons, and its text at Full, including Windows' own such as the close question and file pickers. With button (Full): press the button with that label. Anything but Cancel, Close, No or Keep... needs confirm. So do four that sound harmless: Keep in tray (closes the window and stops the sound), Keep BPM, Keep grid, and Cancel while a room code is being created. Sign-ins are never answered.",
         "inputSchema": {"type": "object", "properties": {
            "button": {"type": "string", "description": "A label from the last read"},
            "title": {"type": "string", "description": "The title you read; refused when another dialog is open now"},
            "confirm": flag("Go ahead with what the dialog asks. Only when the DJ asked")}}},
        {"name": "quit", "annotations": reach,
         "description": "Full. Closes Selecta cleanly, saving any recording and preferences. When that would cut off a recording the DJ started, a playing deck, a live input, a room, OBS or an import, it is refused with the list until confirm.",
         "inputSchema": {"type": "object", "properties": {
            "confirm": flag("Quit anyway. Only when the DJ asked")}}},
        {"name": "visuals", "annotations": write,
         "description": "list (Watch) returns media, saved layouts, the current preview and Program. do (Play) runs one of the actions from list by name, such as visuals.next, also with Visuals closed. preview or take (Play) a saved layout, then returns the visuals read back.",
         "inputSchema": {"type": "object", "properties": {
            "action": {"enum": ["list", "do", "preview", "take"], "default": "list"},
            "name": {"type": "string", "description": "From list: an action for do, a saved layout for preview and take"},
            "venue": {"enum": ["simple", "orbit"], "default": "simple"},
            "fade_ms": {"type": "integer", "minimum": 0, "maximum": 10000},
            "revision": {"type": "integer", "description": "Program revision from the last list; rejects intervening changes"}}}},
        {"name": "room", "annotations": {"readOnlyHint": false, "destructiveHint": true, "openWorldHint": true},
         "description": "status (Watch) returns people, settings, whether the library is shared, and at Full the DJ link. host, settings, person and leave need Full; they return the room read back with confirmed and unconfirmed fields. Hosting takes up to 35 s; rooms are private unless public names them. Leave is refused while a deck plays or you lead others.",
         "inputSchema": {"type": "object", "properties": {
            "action": {"enum": ["status", "host", "settings", "person", "leave"], "default": "status"},
            "name": {"type": "string", "maxLength": 28, "description": "host: DJ name shown in the room"},
            "share_library": flag("Admitted DJs can browse, preview and load your shareable library"),
            "open_control": flag("Every DJ controls every deck"),
            "auto_approve": flag("Accept listeners' requests to play"),
            "requests": flag("Allow requests to play"),
            "reactions": flag("Allow reactions"),
            "public": {"type": ["boolean", "string"], "description": "false unlists; a name lists the room publicly. Only when the DJ asked"},
            "target": {"type": "string", "description": "person: role such as dj-2"},
            "do": {"enum": ["admit", "deny", "decks_on", "decks_off", "moderator", "member", "remove", "owner", "lead"], "description": "person: what to do"},
            "confirm": flag("person: needed for member, remove and owner. Only when the DJ asked"),
            "close": flag("leave: end the room for everyone first"),
            "force": flag("leave: even while a deck plays or you lead others. Only when the DJ asked")}}},
        {"name": "settings", "annotations": reach,
         "description": "get (Watch) returns every preference by stable key with section, type, range or values, the level it needs (play or full) and its value; refused keys come with reasons. section filters. set checks every value first, then applies window keys together and the rest in order; if one fails, the error names the keys already changed. The screen follows at once; returns them read back. view.* keys are window layout (Play); confirmations, devices, recording, stems, updates, analytics consent and feature.* need Full.",
         "inputSchema": {"type": "object", "properties": {
            "action": {"enum": ["get", "set"], "default": "get"},
            "section": {"type": "string", "description": "get: only this section, such as decks, audio, view"},
            "values": {"type": "object", "description": "set: {key: value}, for example {\"sync\": true, \"view.zoom\": 16}"},
            "confirm": flag("set: allow a change that deletes data or swaps a device, such as lowering stem_cache or audio_outputs. Only when the DJ asked"),
            "tint": {"type": "string", "description": "#rrggbb colour for the on-screen flash"}}}},
        {"name": "ui", "annotations": reach,
         "description": "Fallback when no other tool fits. list (Watch) returns visible controls with a unique selector, role, label, state and accepted values (Play: tagged buttons; Full: every control). click, set (value), choose (open a menu, pick the item named value), type (append text), key (Full; a combination such as \"Ctrl+Z\"; selector optional) and drag (to another selector) act like the mouse and keyboard and return the control read back. Sign-ins and Agent control are never listed.",
         "inputSchema": {"type": "object", "properties": {
            "action": {"enum": ["list", "click", "set", "choose", "type", "key", "drag"], "default": "list"},
            "selector": {"type": "string", "description": "An exact selector from the latest list; numbered ones (#2) are repeats"},
            "value": {"description": "set: bool, number or text; choose: item label or selector; type: text; key: combination"},
            "to": {"type": "string", "description": "drag: the target selector"}}}},
        {"name": "sharing", "annotations": reach,
         "description": "Full. get returns sharing rules, trusted friends and the DJs in the room with their verified devices. save replaces rules and/or friends like the Sharing panel's Save; trust a DJ by adding {device, name, trusted: true} to friends. Dropping a friend or their trust needs confirm. Only when the DJ asked.",
         "inputSchema": {"type": "object", "properties": {
            "action": {"enum": ["get", "save"], "default": "get"},
            "rules": {"type": "array", "items": {"type": "object"}},
            "friends": {"type": "array", "items": {"type": "object"}},
            "confirm": flag("save: allow dropping friends. Only when the DJ asked")}}},
        {"name": "lower_access", "annotations": {"readOnlyHint": false, "destructiveHint": true, "openWorldHint": false},
         "description": "Lowers this agent's own access (never raises it). off ends the connection until the DJ chooses a level again.",
         "inputSchema": {"type": "object", "required": ["level"], "properties": {
            "level": {"enum": ["off", "watch", "play"]}}}},
        {"name": "get_events", "annotations": read,
         "description": "Watch. Returns changes since `after`, oldest first, from the agent and the human: controls (op, deck, value) and setting, sharing and room changes (cmd, what, value). who is agent, human or the input. missed means older events dropped out.",
         "inputSchema": {"type": "object", "properties": {
            "after": {"type": "integer", "minimum": 0, "description": "Last seq seen"},
            "wait_ms": {"type": "integer", "minimum": 0, "maximum": 30000, "description": "Wait this long for the next change"}}}},
        {"name": "wait_for", "annotations": read,
         "description": "Watch. Waits for a deck to be ready, reach a bar, beat or position, have stems ready, or for a frame. Returns met and a short deck excerpt.",
         "inputSchema": {"type": "object", "required": ["until"], "properties": {
            "until": {"type": "object", "description": "One of {\"deck_ready\":{\"deck\":1}}, {\"deck_at\":{\"deck\":1,\"bar\":17}} (or beat, or pos in seconds), {\"stems_ready\":{\"deck\":1}}, {\"frame\":4800000}"},
            "timeout_ms": {"type": "integer", "minimum": 0, "maximum": 60000, "default": 10000}}}}
    ])
}
