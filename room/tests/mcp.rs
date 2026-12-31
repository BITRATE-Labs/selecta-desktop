//! Drives `SelectaTool mcp` over stdio against a fake agent API.
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    process::{Command, Stdio},
    thread,
};

const TOKEN: &str = "0123456789abcdef0123456789abcdef";

/// Answers like the desktop at Play: echoes each request, refuses Full routes.
fn fake() -> u16 {
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = socket.local_addr().unwrap().port();
    thread::spawn(move || {
        for stream in socket.incoming() {
            let mut stream = stream.unwrap();
            let mut buf = Vec::new();
            let mut chunk = [0; 4096];
            let (head, mut body) = loop {
                let n = stream.read(&mut chunk).unwrap();
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf).into_owned();
                if let Some((h, b)) = text.split_once("\r\n\r\n") {
                    break (h.to_owned(), b.to_owned());
                }
            };
            let length: usize = head
                .lines()
                .find_map(|l| l.strip_prefix("Content-Length: "))
                .map_or(0, |v| v.parse().unwrap());
            while body.len() < length {
                let n = stream.read(&mut chunk).unwrap();
                body.push_str(&String::from_utf8_lossy(&chunk[..n]));
            }
            assert!(head.contains(&format!("\r\nHost: 127.0.0.1:{port}\r\n")));
            let mut first = head.split(' ');
            let method = first.next().unwrap().to_owned();
            let path = first.next().unwrap();
            let route = path.strip_prefix(&format!("/{TOKEN}/")).unwrap().to_owned();
            let body: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            let (status, reply) = match route.as_str() {
                "state" => (200, json!({"agent": {"level": "play"}, "decks": []})),
                "load" => (200, json!({"deck": 2, "rev": 1})),
                "do" if body["actions"][0]["cmd"] == "binding" => {
                    let request = &body["actions"][0];
                    (
                        200,
                        json!({"results":[{"accepted":true,"value":{
                            "session":request,"ports":[],"bindings":{"unrelated":true}
                        }}]}),
                    )
                }
                r if r.starts_with("room/") => (
                    403,
                    json!({"error": "Agent control is set to Play.", "need": "full"}),
                ),
                _ => (200, json!({"route": route, "method": method, "body": body})),
            };
            let text = reply.to_string();
            write!(
                stream,
                "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
                text.len()
            )
            .unwrap();
        }
    });
    port
}

struct Mcp {
    child: std::process::Child,
    out: BufReader<std::process::ChildStdout>,
    id: u64,
}
impl Mcp {
    fn start(port: u16) -> (Self, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("agent-local.json"),
            json!([port, TOKEN]).to_string(),
        )
        .unwrap();
        let mut child = Command::new(env!("CARGO_BIN_EXE_selecta-tool"))
            .args(["mcp", "--profile"])
            .arg(dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let out = BufReader::new(child.stdout.take().unwrap());
        (Self { child, out, id: 0 }, dir)
    }
    fn send(&mut self, method: &str, params: Value) -> Value {
        self.id += 1;
        let msg = json!({"jsonrpc": "2.0", "id": self.id, "method": method, "params": params});
        writeln!(self.child.stdin.as_mut().unwrap(), "{msg}").unwrap();
        let mut line = String::new();
        self.out.read_line(&mut line).unwrap();
        assert!(!line.contains(TOKEN), "token leaked: {line}");
        let reply: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(reply["id"], self.id);
        reply
    }
    /// Returns (isError, text).
    fn tool(&mut self, name: &str, arguments: Value) -> (bool, String) {
        let r = self.send("tools/call", json!({"name": name, "arguments": arguments}));
        let result = &r["result"];
        (
            result["isError"].as_bool().unwrap(),
            result["content"][0]["text"].as_str().unwrap().to_owned(),
        )
    }
}

#[test]
fn help_uses_the_same_tools_as_stdio() {
    fn help(args: &[&str]) -> Value {
        let p = Command::new(env!("CARGO_BIN_EXE_selecta-tool"))
            .args(args)
            .stdin(Stdio::null())
            .output()
            .unwrap();
        assert!(p.status.success(), "{:?}", p.stderr);
        serde_json::from_slice(&p.stdout).unwrap()
    }
    let (mut mcp, _dir) = Mcp::start(fake());
    let list = mcp.send("tools/list", json!({}));
    let catalog = help(&["mcp", "--help"]);
    assert_eq!(catalog, help(&["help", "mcp"]));
    let names: Vec<&Value> = list["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| &tool["name"])
        .collect();
    assert_eq!(catalog["tools"], json!(names));
    for tool in list["result"]["tools"].as_array().unwrap() {
        let name = tool["name"].as_str().unwrap();
        assert_eq!(&help(&["help", "mcp", name])["tool"], tool);
    }
    assert_eq!(help(&["help", "midi"])["deck"]["play"], "button");
    assert!(help(&["playlist", "--help"])["actions"].is_array());
    assert!(help(&["inspect", "-h"])["FRAME"].is_string());
}

#[test]
fn midi_learn_only_selects_a_target_with_a_current_ticket() {
    let (mut mcp, _dir) = Mcp::start(fake());
    let (error, reply) = mcp.tool(
        "midi_learn",
        json!({"action":"select","ticket":5,"target":"a.play",
        "confirm":true,"replace":true,"cmd":"other"}),
    );
    assert!(!error, "{reply}");
    assert_eq!(
        serde_json::from_str::<Value>(&reply).unwrap(),
        json!({
            "session":{"cmd":"binding","action":"point","ticket":5,"target":"a.play"},"ports":[]
        })
    );
    assert!(
        mcp.tool("midi_learn", json!({"action":"select","target":"a.cue"}))
            .0
    );
    assert!(
        mcp.tool("midi_learn", json!({"action":"assign","ticket":5}))
            .0
    );
}

#[test]
fn stdio_round_trip() {
    let (mut mcp, _dir) = Mcp::start(fake());
    let init = mcp.send(
        "initialize",
        json!({"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}),
    );
    assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(init["result"]["serverInfo"]["name"], "selecta-desk");
    // A notification gets no answer; the next reply must match the next id.
    writeln!(
        mcp.child.stdin.as_mut().unwrap(),
        "{}",
        json!({"jsonrpc": "2.0", "method": "notifications/initialized"})
    )
    .unwrap();

    let list = mcp.send("tools/list", json!({}));
    let names: Vec<&str> = list["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    let calls: [(&str, Value, &str); 19] = [
        ("get_state", json!({}), "\"level\":\"play\""),
        ("describe_controls", json!({}), "\"route\":\"controls\""),
        (
            "midi_learn",
            json!({"action":"targets"}),
            "\"play\":\"button\"",
        ),
        (
            "search_library",
            json!({"query": "sun rise&x", "limit": 5}),
            "library?q=sun%20rise%26x&limit=5",
        ),
        (
            "get_track",
            json!({"id": "abc", "analysis": true}),
            "track/abc?analysis=1",
        ),
        (
            "load_track",
            json!({"id": "abc"}),
            "\"deck_ready\":{\"deck\":2}",
        ),
        (
            "act",
            json!({"actions": [{"op": "play", "side": 0}]}),
            "\"route\":\"do\"",
        ),
        (
            "playlists",
            json!({"action": "import", "path": "C:\\Sets\\Friday.m3u8"}),
            "\"path\":\"C:\\\\Sets\\\\Friday.m3u8\"",
        ),
        (
            "record",
            json!({"action": "stop", "confirm": true}),
            "\"route\":\"record\"",
        ),
        (
            "dialog",
            json!({"button": "Cancel"}),
            "\"button\":\"Cancel\"",
        ),
        ("quit", json!({"confirm": true}), "\"route\":\"quit\""),
        (
            "visuals",
            json!({"action": "take", "name": "prism", "fade_ms": 500}),
            "\"fadeMs\":500",
        ),
        ("room", json!({"action": "status"}), "\"route\":\"room\""),
        (
            "settings",
            json!({"action": "set", "values": {"sync": true}}),
            "\"sync\":true",
        ),
        (
            "ui",
            json!({"action": "set", "selector": "pref-pads", "value": false}),
            "\"route\":\"act\"",
        ),
        (
            "sharing",
            json!({"action": "save", "friends": []}),
            "\"route\":\"sharing\"",
        ),
        (
            "lower_access",
            json!({"level": "watch"}),
            "\"route\":\"access\"",
        ),
        (
            "get_events",
            json!({"after": 7}),
            "events?after=7&wait_ms=0",
        ),
        (
            "wait_for",
            json!({"until": {"frame": 1}}),
            "\"route\":\"wait\"",
        ),
    ];
    assert_eq!(names, calls.iter().map(|c| c.0).collect::<Vec<_>>());
    for (name, args, expect) in calls {
        let (err, text) = mcp.tool(name, args);
        assert!(!err && text.contains(expect), "{name}: {text}");
    }

    let (err, text) = mcp.tool("visuals", json!({"action": "do", "name": "visuals.next"}));
    assert!(
        !err && text.contains("\"route\":\"visuals\"") && text.contains("\"do\":\"visuals.next\""),
        "{text}"
    );

    // Reads use GET.
    for (name, args, expect) in [
        ("playlists", json!({}), "\"route\":\"playlists\""),
        ("playlists", json!({"key": "a b"}), "playlists?key=a%20b"),
        ("dialog", json!({}), "\"route\":\"dialog\""),
    ] {
        let (err, text) = mcp.tool(name, args);
        assert!(
            !err && text.contains(expect) && text.contains("\"GET\""),
            "{name}: {text}"
        );
    }

    // A refusal names the current level, the one needed and the fix.
    let (err, text) = mcp.tool("room", json!({"action": "host", "name": "Home"}));
    assert!(err);
    assert!(
        text.starts_with("Selecta's agent access is Play; this needs Full."),
        "{text}"
    );
    // Never tells the model to restart Selecta or grant itself access.
    assert!(text.contains("Ask the DJ to choose Full"), "{text}");
    assert!(
        !text.contains("--agent-access") && !text.contains("Close"),
        "{text}"
    );

    let unknown = mcp.send("tools/call", json!({"name": "nope", "arguments": {}}));
    assert_eq!(unknown["error"]["code"], -32602);

    // Modern (per-request version) clients.
    let meta = json!({"_meta": {"io.modelcontextprotocol/protocolVersion": "2026-07-28"}});
    let discover = mcp.send("server/discover", meta.clone());
    assert_eq!(
        discover["result"]["supportedVersions"],
        json!(["2026-07-28"])
    );
    assert_eq!(discover["result"]["resultType"], "complete");
    let old = mcp.send(
        "tools/list",
        json!({"_meta": {"io.modelcontextprotocol/protocolVersion": "1900-01-01"}}),
    );
    assert_eq!(old["error"]["code"], -32022);
}

#[test]
fn says_when_selecta_is_not_answering() {
    // Bind and drop to get a port nothing listens on.
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let (mut mcp, _dir) = Mcp::start(port);
    let (err, text) = mcp.tool("get_state", json!({}));
    assert!(err);
    assert!(text.starts_with("Selecta is not answering"), "{text}");
    assert!(text.contains("Ask the DJ"), "{text}");
    assert!(!text.contains("--agent-access"), "{text}");
}
