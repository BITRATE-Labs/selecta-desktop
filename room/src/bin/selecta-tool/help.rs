//! Offline discovery. No help path opens a profile or starts a server.
use super::{Result, Value, bail, json, mcp};

fn topic(word: &str) -> bool {
    matches!(word, "help" | "--help" | "-h")
}

pub fn query<'a>(command: &'a str, rest: &'a [String]) -> Option<(&'a str, &'a [String])> {
    if topic(command) {
        return Some(
            rest.split_first()
                .map_or(("", rest), |(key, more)| (key.as_str(), more)),
        );
    }
    match rest {
        [flag, more @ ..] if matches!(flag.as_str(), "--help" | "-h") => Some((command, more)),
        _ => None,
    }
}

pub fn explain(name: &str, args: &[String]) -> Result<Value> {
    match (name, args) {
        ("mcp", []) => {
            let tools = mcp::tools();
            let names: Vec<_> = tools
                .as_array()
                .unwrap()
                .iter()
                .map(|t| &t["name"])
                .collect();
            Ok(json!({
                "usage":"SelectaTool mcp [--profile DIR]",
                "transport":"stdio",
                "profile":"Defaults to the active profile. DIR selects one data folder.",
                "access":"Choose Agent control in Settings > Privacy. Start with Watch and get_state.",
                "tools":names,
                "detail":"SelectaTool help mcp TOOL"
            }))
        }
        ("mcp", [key]) => {
            let tools = mcp::tools();
            let Some(tool) = tools.as_array().unwrap().iter().find(|t| t["name"] == *key) else {
                bail!("Unknown tool. Run SelectaTool help mcp")
            };
            Ok(json!({"tool":tool}))
        }
        ("midi", []) => Ok(mcp::midi_targets()),
        ("pack", []) => Ok(json!({
            "preview":"pack DATA",
            "apply":"pack --apply DATA",
            "DATA":"A Data folder of Selecta. Its Takes folder holds the recordings."
        })),
        (_, []) => {
            let mut playlist = json!({
                "preview":"playlist ACTION ...",
                "apply":"playlist --apply PREVIEW ACTION ...",
                "actions":["create NAME [ID ...]","copy KEY NAME","rename KEY NAME","delete KEY","add KEY ID","remove KEY ID","move KEY FROM TO","replace KEY [ID ...]","json (stdin)","ingest (stdin, private local playlist)"],
                "arguments":{
                    "KEY":"Playlist key from playlists",
                    "ID":"Full track ID from tracks",
                    "FROM, TO":"Row positions starting at 1",
                    "PREVIEW":"Token returned by the same edit without --apply. Close Selecta before applying it."
                }
            });
            let reads = [
                "version",
                "tracks [text]",
                "playlists",
                "history",
                "overlaps TAKE",
                "moves TAKE",
                "inspect TAKE FRAME",
            ];
            if name == "playlist" {
                return Ok(playlist);
            }
            if !name.is_empty() {
                if let Some(usage) = reads.iter().find(|s| s.split(' ').next() == Some(name)) {
                    let mut help = json!({"usage":usage});
                    if usage.contains("TAKE") {
                        help["TAKE"] = json!("Recording name from history");
                        if usage.contains("FRAME") {
                            help["FRAME"] =
                                json!("Frame from the start of the recording, starting at 0");
                        }
                    }
                    return Ok(help);
                }
                bail!("Unknown command. Run SelectaTool help")
            }
            playlist["read"] = json!(reads);
            playlist["pack"] = json!("pack [--apply] DATA (make older recordings smaller)");
            playlist["live"] = json!("mcp [--profile DIR] (stdio MCP server for agents)");
            playlist["help"] = json!(["help COMMAND", "help mcp [TOOL]", "help midi"]);
            playlist["notes"] = json!(
                "Run beside Selecta.exe. Times are frames, ends exclusive. See docs/Local tool.md."
            );
            Ok(playlist)
        }
        _ => bail!("Use SelectaTool help COMMAND or SelectaTool help mcp TOOL"),
    }
}
