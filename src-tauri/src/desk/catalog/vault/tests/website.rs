//! The same requests against the website's own routes, served on this computer
//! by `packages/schema/desktop-bridge` in its repository. docs/BUILD.md says
//! how to run them. No account and no deployment is involved.
use super::*;
use crate::services::{
    NEXT,
    fake::{signed_out, song},
};
use url::Url;

/// The tests share one website and move its clock.
static TURN: Mutex<()> = Mutex::new(());

struct Website(Url);
impl Website {
    fn start() -> Self {
        let base = std::env::var("SELECTA_BRIDGE");
        let base = base.expect("Start the website’s desktop bridge first");
        let base = Url::parse(&base).unwrap();
        assert_eq!(base.host_str(), Some("127.0.0.1"));
        let web = Self(base);
        web.bridge("bridge/new", &Value::Null);
        web
    }
    fn bridge(&self, path: &str, body: &Value) -> (u32, Value) {
        let target = self.0.join(path).unwrap();
        let body = serde_json::to_vec(body).unwrap();
        let (status, reply) =
            crate::https::member(&target, Some(&body), None, 10_000_000).expect("no answer");
        (status, serde_json::from_slice(&reply).unwrap_or_default())
    }
    /// What a member does in their browser.
    fn try_as(&self, who: &str, kind: &str, name: &str, args: Value) -> Option<Value> {
        let body = json!({"who":who,"kind":kind,"name":name,"args":args});
        let (status, reply) = self.bridge("bridge/as", &body);
        assert!(status < 500, "{name}: {reply}");
        (status == 200).then_some(reply)
    }
    fn ask(&self, who: &str, name: &str, args: Value) -> Value {
        let done = self.try_as(who, "query", name, args);
        done.unwrap_or_else(|| panic!("{name} refused {who}"))
    }
    fn tell(&self, who: &str, name: &str, args: Value) -> Value {
        let done = self.try_as(who, "mutation", name, args);
        done.unwrap_or_else(|| panic!("{name} refused {who}"))
    }
    fn later(&self, time: Duration) {
        self.bridge("bridge/later", &json!({"ms":time.as_millis() as u64}));
    }
    fn app(&self) -> App {
        let root = tempfile::tempdir().unwrap();
        NEXT.set(Some(signed_out(&self.0)));
        let data = root.path().join("Data");
        let desk = Desk::new(data, root.path().into(), "website".into()).unwrap();
        App { desk, root }
    }
    /// Approve the sign-in this app started, without some of what it asked for.
    fn approve(&self, app: &App, who: &str, without: &[&str]) -> Option<Value> {
        let page = app.desk.services.sign_in_page();
        assert_eq!(page.path(), "/library/keys/connect");
        let (_, token) = page.query_pairs().next().unwrap();
        let code = app.selecta(json!({"op":"session"}))["pending"]["code"].clone();
        let mut asked = json!({"token":token,"code":code});
        let request = self.ask(who, "apiKeys:loginRequest", asked.clone());
        let mut scopes = request["scopes"].as_array().unwrap().clone();
        scopes.retain(|s| !without.contains(&s.as_str().unwrap()));
        asked["scopes"] = json!(scopes);
        self.try_as(who, "mutation", "apiKeys:approveLogin", asked)
    }
    fn signed_in(&self, who: &str) -> App {
        let app = self.app();
        app.selecta(json!({"op":"sign_in"}));
        self.approve(&app, who, &[]).unwrap();
        let state = app.selecta(json!({"op":"poll"}));
        assert_eq!(state["configured"], true, "{state}");
        app
    }
    fn keys(&self, who: &str) -> usize {
        let keys = self.ask(who, "apiKeys:mine", json!({}));
        keys.as_array().unwrap().len()
    }
}
struct App {
    desk: Arc<Desk>,
    root: tempfile::TempDir,
}
impl App {
    fn send(&self, cmd: &str, mut v: Value) -> Result<Value> {
        v["cmd"] = json!(cmd);
        self.desk.dispatch(v)
    }
    fn selecta(&self, v: Value) -> Value {
        self.send("selecta", v).unwrap()
    }
    fn says(&self, cmd: &str, v: Value) -> String {
        format!("{:#}", self.send(cmd, v).unwrap_err())
    }
    fn me(&self) -> String {
        self.desk.services.selecta_member().unwrap()
    }
    fn vault(&self, v: Value) -> Value {
        let state = self.send("selecta_vault", v).unwrap();
        for t in state["transfers"].as_array().into_iter().flatten() {
            assert_eq!(t["step"], "done", "{state}");
        }
        state
    }
    /// The status and code of a refusal to any request with this app's key.
    fn refused(&self, path: &str, body: Value) -> (u32, String) {
        let e = self.desk.services.selecta_post(path, &body);
        let e = e.expect_err(path).downcast::<Refusal>().unwrap();
        (e.status, e.code.unwrap_or_default())
    }
    /// What the website has to know about a file, as this app reports it.
    fn facts(&self, id: Id) -> Value {
        let path = self.desk.lib.lookup(id).unwrap().path;
        json!(selecta_engine::audio_id::audio_facts(&path, &|| true).unwrap())
    }
    fn song(&self, name: &str, seconds: u32, seed: u32) -> Id {
        let path = self.root.path().join(name);
        song(&path, seconds, seed);
        let row = selecta_engine::scan(&path).unwrap();
        let id = row.id;
        self.desk.lib.entries.write().insert(id, row);
        id
    }
}
fn settles(what: &str, ok: impl Fn() -> bool) {
    let start = Instant::now();
    while !ok() {
        assert!(start.elapsed().as_secs() < 20, "Timed out at {what}");
        thread::sleep(Duration::from_millis(50));
    }
}
fn seed() -> u32 {
    rand::random()
}

#[test]
#[ignore = "needs the website's desktop bridge"]
fn sign_in_is_approved_times_out_and_ends_from_either_side() {
    let _turn = TURN.lock();
    let web = Website::start();
    let app = web.app();
    app.selecta(json!({"op":"sign_in"}));
    let state = app.selecta(json!({"op":"poll"}));
    assert!(state["configured"] == false && !state["pending"].is_null());
    web.approve(&app, "ida", &[]).unwrap();
    let state = app.selecta(json!({"op":"poll"}));
    assert_eq!(state["name"], "ida");
    assert_eq!(state["scopes"].as_array().unwrap().len(), 7);
    assert!(state["contributes"] == true && state["vault"] == true);
    let keys = web.ask("ida", "apiKeys:mine", json!({}));
    let name = keys[0]["name"].as_str().unwrap();
    assert!(name.starts_with("Selecta "), "{name}");
    // Signed out here: the key is gone there.
    let state = app.selecta(json!({"op":"disconnect"}));
    assert!(state["configured"] == false && state["revoked"] == true);
    assert_eq!(web.keys("ida"), 0);

    // Fewer permissions than it asked for.
    app.selecta(json!({"op":"sign_in"}));
    web.approve(&app, "ida", &["vault:write"]).unwrap();
    let signed = app.selecta(json!({"op":"poll"}));
    assert!(
        !signed["scopes"]
            .as_array()
            .unwrap()
            .contains(&json!("vault:write"))
    );
    assert_eq!(
        app.refused(
            "api/vault/private",
            json!({"operation":"ensureFolder","name":"Private"})
        )
        .0,
        403
    );
    // Removed on the website: signed out here at the next request.
    let keys = web.ask("ida", "apiKeys:mine", json!({}));
    let gone = json!({"keyId":keys[0]["keyId"]});
    web.tell("ida", "apiKeys:revoke", gone);
    assert_eq!(
        app.says("selecta", json!({"op":"account"})),
        "Sign in to Selecta again."
    );
    assert_eq!(app.selecta(json!({"op":"status"}))["configured"], false);

    // Nobody answered within five minutes. The page no longer takes it.
    app.selecta(json!({"op":"sign_in"}));
    let page = app.desk.services.sign_in_page();
    web.later(Duration::from_secs(301));
    let (_, token) = page.query_pairs().next().unwrap();
    let code = app.selecta(json!({"op":"session"}))["pending"]["code"].clone();
    let late = json!({"token":token,"code":code,"scopes":["vault:read"]});
    let late = web.try_as("ida", "mutation", "apiKeys:approveLogin", late);
    assert!(late.is_none() && web.keys("ida") == 0);
    let state = app.selecta(json!({"op":"poll"}));
    assert_eq!(state["configured"], false);
    // Approved, but this app only asks again too late. Its key is returned.
    app.selecta(json!({"op":"sign_in"}));
    web.approve(&app, "ida", &[]).unwrap();
    web.later(Duration::from_secs(301));
    let said = app.says("selecta", json!({"op":"poll"}));
    assert!(said.contains("has expired"), "{said}");
    settles("the key's return", || web.keys("ida") == 0);
}

#[test]
#[ignore = "needs the website's desktop bridge"]
fn a_permission_is_added_without_another_sign_in() {
    let _turn = TURN.lock();
    let web = Website::start();
    let app = web.app();
    app.selecta(json!({"op":"sign_in"}));
    web.approve(&app, "ida", &["vault:write"]).unwrap();
    app.selecta(json!({"op":"poll"}));
    let state = app.selecta(json!({"op":"account"}));
    assert_eq!(state["more"], json!(["vault:write"]));
    let page = app.desk.services.allow_page(&["vault:write"]).unwrap();
    assert_eq!(page.path(), "/library/keys/allow");
    let (_, token) = page.query_pairs().next().unwrap();
    let request = json!({"token":token});
    // Somebody else's link does nothing.
    web.signed_in("pia");
    let theirs = web.ask("pia", "keyAccess:request", request.clone());
    assert!(theirs.is_null());
    let theirs = web.try_as("pia", "mutation", "keyAccess:allow", request.clone());
    assert!(theirs.is_none());
    let mine = web.ask("ida", "keyAccess:request", request.clone());
    assert_eq!(mine["scopes"], json!(["vault:write"]));
    web.tell("ida", "keyAccess:allow", request);
    let state = app.selecta(json!({"op":"account"}));
    let scopes = state["scopes"].as_array().unwrap();
    assert!(scopes.contains(&json!("vault:write")) && state["more"] == json!([]));
    assert_eq!(web.keys("ida"), 1);
}

#[test]
#[ignore = "needs the website's desktop bridge"]
fn a_playlist_is_made_changed_and_not_overwritten() {
    let _turn = TURN.lock();
    let web = Website::start();
    let (app, other) = (web.signed_in("pia"), web.signed_in("quinn"));
    let a = app.song("Ana - Rain.wav", 2, seed());
    let b = app.song("Ben - Fog.wav", 1, seed());
    app.vault(json!({"op":"keep","ids":[a, b]}));
    let files = app.desk.collection()["catalog"]["selecta_files"].clone();

    let item = |id: Id| {
        let file = &files[id.to_string()];
        json!({"ref":{"kind":"file","fileId":file},"id":id})
    };
    let list = |ids: &[Id]| {
        app.desk.data.lock().catalog.playlists = vec![selecta_room::playlists::List {
            key: "mine-1".into(),
            name: "Warm up".into(),
            folder: vec![],
            ids: ids.iter().map(Id::to_string).collect(),
            ..Default::default()
        }];
    };
    list(&[a, b, a]);
    let request = format!("request-{:016x}", rand::random::<u64>());
    let new = json!({"key":"mine-1","name":"Warm up","requestId":request,
        "items":[item(a), item(b), item(a)]});
    let made = app.send("selecta_send", new.clone()).unwrap();
    // The answer was lost, so the app sends it again. One playlist.
    assert_eq!(app.send("selecta_send", new).unwrap(), made);
    let owned = app.selecta(json!({"op":"list","kind":"owned"}));
    assert_eq!(owned["page"].as_array().unwrap().len(), 1);
    assert_eq!(owned["page"][0]["id"], made["source"]);
    let get = json!({"op":"get","crateId":made["source"]});
    let shown = app.selecta(get.clone());
    let titles: Vec<_> = (shown["targets"].as_array().unwrap().iter())
        .map(|t| t["title"].as_str().unwrap())
        .collect();
    assert_eq!((shown["itemCount"].as_u64(), titles.len()), (Some(3), 2));
    assert!(titles.contains(&"Rain") && titles.contains(&"Fog"));

    // The same member on a new computer, beside a track that is only there.
    let travel = web.signed_in("pia");
    let shelf = travel.vault(json!({"op":"list"}));
    let entries: Vec<_> = (shelf["folders"][0]["entries"].as_array().unwrap().iter())
        .map(|e| e["entry"].clone())
        .collect();
    travel.vault(json!({"op":"get","entries":entries}));
    let own = travel.song("Own - Demo.wav", 1, seed());
    let rows: Vec<_> = (shown["items"].as_array().unwrap().iter())
        .zip([a, b, a])
        .map(|(row, id)| json!([row["entryId"], id]))
        .collect();
    let copy = json!({"name":"Warm up","source":made["source"],"revision":made["revision"],
        "ids":[a, own, b, a],"rows":rows,"files":files});
    assert_eq!(travel.send("selecta_apply", copy).unwrap()["count"], 4);
    let catalog = travel.desk.collection()["catalog"].clone();
    let key = catalog["playlists"][0]["key"].as_str().unwrap();
    let link = &catalog["selecta_links"][key];
    assert_eq!(
        (&link["source"], &link["rows"]),
        (&made["source"], &json!(rows))
    );

    // Losing an approval hides its links. A second member cannot send
    // this playlist even if a delayed request is still queued.
    let member = travel.me();
    travel.selecta(json!({"op":"disconnect"}));
    travel.selecta(json!({"op":"sign_in"}));
    web.approve(&travel, "quinn", &[]).unwrap();
    travel.selecta(json!({"op":"poll"}));
    let later = travel.desk.collection();
    assert!(later["catalog"]["selecta_links"][key].is_null());
    assert!(travel.send("selecta_send",json!({"member":member,"key":key,"items":[],"name":"Warm up","crateId":made["source"],"expectedRevision":made["revision"]})).is_err());
    list(&[b, a]);
    let kept = |n: usize, id: Id| {
        let mut item = item(id);
        item["entryId"] = shown["items"][n]["entryId"].clone();
        item
    };
    let edit = json!({"key":"mine-1","name":"Warm up 2","crateId":made["source"],
        "expectedRevision":made["revision"],"items":[kept(1, b), kept(0, a)]});
    let saved = app.send("selecta_send", edit.clone()).unwrap();
    assert!(saved["revision"].as_u64() > made["revision"].as_u64());
    // From the older revision again: refused, and nothing changed.
    let conflict = json!({"conflict":true});
    assert_eq!(app.send("selecta_send", edit.clone()).unwrap(), conflict);
    let now = app.selecta(get.clone());
    assert!(now["name"] == "Warm up 2" && now["revision"] == saved["revision"]);
    assert_eq!(now["items"][0]["entryId"], shown["items"][1]["entryId"]);
    // Changed in the browser meanwhile.
    web.tell(
        "pia",
        "playlists:edit",
        json!({"crateId":made["source"],"expectedRevision":saved["revision"],
            "name":"From the website","items":[]}),
    );
    let mut stale = edit;
    stale["expectedRevision"] = saved["revision"].clone();
    assert_eq!(app.send("selecta_send", stale).unwrap(), conflict);
    // It isn't shared.
    assert_eq!(other.selecta(get), Value::Null);
    let theirs = other.selecta(json!({"op":"list","kind":"shared"}));
    assert_eq!(theirs["page"], json!([]));
}

#[test]
#[ignore = "needs the website's desktop bridge"]
fn a_private_file_returns_unchanged_and_only_to_its_owner() {
    let _turn = TURN.lock();
    let web = Website::start();
    let (app, other) = (web.signed_in("rosa"), web.signed_in("sam"));
    // Three storage chunks, and one the website has to hash as it arrives.
    let a = app.song("Secret Artist - Secret Title.wav", 12, seed());
    let big = app.song("Long.wav", 190, seed());
    app.vault(json!({"op":"keep","ids":[a, big]}));
    app.vault(json!({"op":"keep","ids":[a, big]}));
    let shelf = app.vault(json!({"op":"list"}));
    let folder = &shelf["folders"][0];
    assert_eq!(
        (&folder["name"], &folder["owner"]),
        (&json!("Selecta"), &Value::Null)
    );
    let rows = folder["entries"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    let entry = rows.iter().find(|r| r["id"] == json!(a)).unwrap();
    assert_eq!(entry["name"], "Secret Artist - Secret Title.wav");

    // One of them is also in the website library, with a grid and cues.
    let mut known = app.facts(big);
    known["localPath"] = json!("music/Long.wav");
    known["grid"] = json!({"declaredMultiplier":1,"markers":[
        {"positionMs":250,"bpm":174,"beatsPerBar":4,"isDownbeat":true}]});
    known["cueSets"] = json!([{"name":"rekordbox","items":[
        {"kind":"hotcue","positionMs":500,"slot":2,"label":"Drop"},
        {"kind":"loop","positionMs":1000,"endMs":1500}]}]);
    let import = json!({"source":"rekordboxXml","tracks":[known]});
    web.tell("rosa", "library:importTracks", import);

    // The same member on another computer.
    let travel = web.signed_in("rosa");
    travel.vault(json!({"op":"list"}));
    travel.vault(json!({"op":"get","entries":[rows[0]["entry"], rows[1]["entry"]]}));
    for id in [a, big] {
        let there = fs::read(app.desk.lib.lookup(id).unwrap().path).unwrap();
        let here = fs::read(travel.desk.lib.lookup(id).unwrap().path).unwrap();
        assert!(there.len() > 2_000_000 && there == here);
    }
    let row = travel.desk.lib.lookup(big).unwrap();
    assert_eq!((row.marks.bpm, row.marks.grid), (174., 12000.));
    let cues = travel.desk.data.lock().catalog.local[&big].cues.clone();
    let cues: Vec<_> = cues.iter().map(|c| (c.slot, c.at, c.end)).collect();
    assert_eq!(cues, [(Some(2), 24000, None), (None, 48000, Some(72000))]);

    assert_ne!(app.me(), other.me());
    assert_eq!(
        other
            .refused("api/vault/download", json!({"entryId":entry["entry"]}))
            .0,
        404
    );
    assert!(
        !other
            .vault(json!({"op":"list"}))
            .to_string()
            .contains("Secret")
    );
}

/// The window's own Sync, in Node, on two of this member's computers.
#[test]
#[ignore = "needs the website's desktop bridge and node"]
fn sync_brings_a_playlist_to_a_new_computer_and_changes_back() {
    use std::io::{BufRead, BufReader, Write};
    let _turn = TURN.lock();
    let web = Website::start();
    let apps = [web.signed_in("yves"), web.signed_in("yves")];
    let [a, private, b] = ["Ana - Rain.wav", "Own - Demo.wav", "Ben - Fog.wav"]
        .map(|name| apps[0].song(name, 1, seed()));
    apps[1].song("Own - Laptop.wav", 1, seed());
    let hide = json!({"id":private,"private":true});
    apps[0].send("privacy", hide).unwrap();
    let list = json!({"action":"create","name":"Friday","ids":[a, private, b, a]});
    apps[0].send("playlist", list).unwrap();
    // The UI test speaks directly to these desks over child pipes. There
    // is no listening server or command endpoint for other applications.
    use std::process::{Command, Stdio};
    let mut command = Command::new("node");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .current_dir(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".."))
        .args(["--test-isolation=none", "--test-name-pattern=real desks"])
        .arg("Tests/selecta-sync.test.mjs")
        .env("SELECTA_DESKS", "pipes")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let output = BufReader::new(child.stdout.take().unwrap());
    for line in output.lines() {
        let line = line.unwrap();
        let Some(request) = line.strip_prefix("@desk ") else {
            println!("{line}");
            continue;
        };
        let (index, body) = request.split_once(' ').unwrap();
        let reply = match apps[index.parse::<usize>().unwrap()]
            .desk
            .dispatch(serde_json::from_str(body).unwrap())
        {
            Ok(v) => json!({"ok":v}),
            Err(e) => json!({"error":format!("{e:#}")}),
        };
        writeln!(input, "{reply}").unwrap();
    }
    assert!(child.wait().unwrap().success());
    for app in apps {
        let view = app.desk.collection();
        let links = view["catalog"]["selecta_links"].as_object().unwrap();
        assert_eq!(links.len(), 2, "The child did not link both playlists");
    }
}

#[test]
#[ignore = "needs the website's desktop bridge"]
fn two_members_become_friends_and_part() {
    let _turn = TURN.lock();
    let web = Website::start();
    let (app, other) = (web.signed_in("tess"), web.signed_in("uma"));
    let link = web.tell("uma", "sharing:ensureFriendLink", json!({}));
    let link = link.as_str().unwrap();
    let pasted = format!(" https://trackselecta.com/friend/{link}?from=chat ");
    let ask = json!({"op":"friend_request","code":pasted});
    let sent = app.selecta(ask.clone());
    assert_eq!(sent["outgoing"][0]["displayName"], "uma");
    // Asking twice is still one request.
    assert_eq!(
        app.selecta(ask.clone())["outgoing"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let said = other.says("selecta", ask);
    assert_eq!(said, "That’s your own friend link.");
    let said = app.says("selecta", json!({"op":"friend_request","code":"nobody-1"}));
    assert!(said.contains("doesn’t work"), "{said}");

    let state = other.selecta(json!({"op":"friends"}));
    assert_eq!(state["link"], link);
    let request = &state["incoming"][0];
    assert_eq!(request["displayName"], "tess");
    let answer = json!({"op":"friend_accept","requestId":request["requestId"]});
    // Only the member who was asked can answer.
    assert!(
        app.says("selecta", answer.clone())
            .contains("no longer available")
    );
    let state = other.selecta(answer);
    assert_eq!(state["friends"][0]["memberId"], app.me());
    assert_eq!(state["incoming"], json!([]));
    let state = app.selecta(json!({"op":"friends"}));
    assert_eq!(state["friends"][0]["displayName"], "uma");
    assert_eq!(state["outgoing"], json!([]));

    verify_viewer_access(&app, &other);
    let part = json!({"op":"friend_remove","memberId":other.me()});

    let state = other.selecta(json!({"op":"friends"}));
    assert_eq!(state["friends"], json!([]));
    assert!(app.says("selecta", part).contains("no longer available"));
    // Asked again, and declined.
    app.selecta(json!({"op":"friend_request","code":link}));
    let request = other.selecta(json!({"op":"friends"}))["incoming"][0]["requestId"].clone();
    let state = other.selecta(json!({"op":"friend_decline","requestId":request}));
    assert!(state["incoming"] == json!([]) && state["friends"] == json!([]));
}

#[test]
#[ignore = "needs the website's desktop bridge"]
fn friends_are_found_by_name_and_seen_while_they_play() {
    let _turn = TURN.lock();
    let web = Website::start();
    let (app, other) = (web.signed_in("tess"), web.signed_in("uma"));
    let here = |app: &App, playing: bool| {
        app.selecta(json!({"op":"friend_here","member":app.me(),"playing":playing}))
    };
    assert_eq!(here(&app, false)["vault"]["all"], "browse");
    here(&other, true);
    let add = |app: &App, args: Value| app.selecta(json!({"op":"friend_add","args":args}));
    assert_eq!(add(&app, json!({"text":"um"}))["choices"], json!([]));
    let sent = add(&app, json!({"text":" UMA "}));
    assert_eq!(sent["added"], json!({"displayName":"uma","state":"sent"}));
    let request = json!({"op":"friend_cancel","requestId":sent["outgoing"][0]["requestId"]});
    assert_eq!(app.selecta(request)["outgoing"], json!([]));

    let link = other.selecta(json!({"op":"friend_link"}))["link"].clone();
    add(&app, json!({"text":link}));
    // Adding somebody who asked first makes friends at once.
    let friends = add(&other, json!({"text":"tess"}));
    assert_eq!(friends["added"]["state"], "friend");
    let seen = |app: &App| app.selecta(json!({"op":"friends"}))["friends"][0]["here"].clone();
    assert_eq!(
        (seen(&app), seen(&other)),
        (json!("playing"), json!("online"))
    );
    let appear = json!({"op":"friend_appear","hidden":true});
    assert_eq!(other.selecta(appear)["hidden"], true);
    assert_eq!(seen(&app), Value::Null);

    let who = other.me();
    let blocked = app.selecta(json!({"op":"friend_block","memberId":who}));
    assert_eq!(blocked["friends"], json!([]));
    assert_eq!(blocked["blocked"][0]["displayName"], "uma");
    let open = app.selecta(json!({"op":"friend_unblock","memberId":who}));
    assert_eq!(open["blocked"], json!([]));
}

#[test]
#[ignore = "needs the website's desktop bridge"]
fn a_new_empty_playlist_can_be_shared_by_one_private_link() {
    let _turn = TURN.lock();
    let web = Website::start();
    let owner = web.signed_in("owner");
    owner
        .send(
            "playlist",
            json!({"action":"create","name":"Practice","ids":[]}),
        )
        .unwrap();
    let key = owner.desk.collection()["catalog"]["playlists"][0]["key"].clone();
    let list = owner
        .send(
            "selecta_send",
            json!({"key":key,"name":"Practice",
       "requestId":"test-empty-playlist-create","items":[]}),
        )
        .unwrap();
    let id = &list["source"];
    let link = |action: &str| {
        owner.selecta(json!({"op":"friend_playlist_link", "member":owner.me(), "action":action, "crateId":id, "expectedRevision":list["revision"]}))
    };
    let create = || {
        let response = link("create");
        let url = Url::parse(response["url"].as_str().unwrap()).unwrap();
        assert_eq!(url.path(), "/share/playlist");
        assert!(url.query().is_none());
        json!({"code":url.fragment().unwrap()})
    };
    let revoked = create();
    assert_eq!(link("revoke")["revoked"], 1);
    assert!(
        web.try_as("guest", "mutation", "playlists:claimInvite", revoked)
            .is_none()
    );
    let claim = create();
    assert_eq!(
        &web.tell("guest", "playlists:claimInvite", claim.clone()),
        id
    );
    let guest = web.signed_in("guest");
    let view = guest.selecta(json!({"op":"get","crateId":id}));
    assert_eq!(view["itemCount"], 0);
    assert_eq!(view["role"], "viewer");
    assert_eq!(view["canEdit"], false);
    assert!(
        web.try_as("stranger", "mutation", "playlists:claimInvite", claim)
            .is_none()
    );
}

#[test]
#[ignore = "needs the website's desktop bridge"]
fn a_room_contact_can_receive_one_track_and_the_owner_can_revoke_it() {
    let _turn = TURN.lock();
    let web = Website::start();
    let owner = web.signed_in("sender");
    let viewer = web.signed_in("receiver");
    let song = owner.song("Example - Test.wav", 12, seed());
    let extra = owner.song("Example - Another.wav", 1, seed());
    owner.vault(json!({"op":"keep","member":owner.me(),"ids":[song,extra]}));
    let files = owner.vault(json!({"op":"list","member":owner.me()}));
    let row = files["folders"][0]["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == song.to_string())
        .unwrap();
    assert_eq!(row["shareable"], true);
    let entry = &row["entry"];
    let card = "b4".repeat(24);
    viewer.selecta(
        json!({"member":viewer.me(),"op":"friend_room_update","args":{"card":card,"listing":null}}),
    );
    let contact = owner
        .selecta(json!({"member":owner.me(),"op":"friend_room_identify","args":{"card":card}}));
    assert_eq!(contact["memberId"], viewer.me());
    let mut grant = json!({"op":"friend_track_share","member":owner.me(),"args":{
        "entryId":entry,"fileSha":song,"target":{
            "memberId":contact["memberId"],"displayName":contact["displayName"],"proof":{"card":card}
        }
    }});
    grant["args"]["fileSha"] = json!(extra);
    assert!(owner.send("selecta", grant.clone()).is_err());
    grant["args"]["fileSha"] = json!(song);
    owner
        .send("privacy", json!({"id":song,"private":true}))
        .unwrap();
    assert!(owner.send("selecta", grant.clone()).is_err());
    owner
        .send("privacy", json!({"id":song,"private":false}))
        .unwrap();
    let granted = owner.selecta(grant.clone());
    let list = viewer.vault(json!({"op":"list","member":viewer.me()}));
    let shared = &list["folders"][0];
    assert_eq!(shared["name"], "Shared tracks");
    assert_eq!(shared["owner"], "sender");
    assert_eq!(shared["entries"].as_array().unwrap().len(), 1);
    assert_eq!(&shared["entries"][0]["entry"], entry);
    assert!(shared["entries"][0].get("shareable").is_none());
    viewer.vault(json!({"op":"get","member":viewer.me(),"entries":[entry]}));
    assert!(viewer.desk.lib.lookup(song).is_ok());
    assert!(viewer.desk.data.lock().catalog.protected(song));
    assert!(viewer.desk.lib.lookup(extra).is_err());
    let mut forward = grant.clone();
    forward["member"] = json!(viewer.me());
    assert!(viewer.send("selecta", forward).is_err());
    // The recipient takes it off their own list. The owner can share it again.
    let share = &shared["entries"][0]["share"];
    assert_eq!(share, &granted["shareId"]);
    let dismiss =
        json!({"member":viewer.me(),"op":"friend_track_dismiss","args":{"shareId":share}});
    viewer.selecta(dismiss);
    assert_eq!(viewer.vault(json!({"op":"list"}))["folders"], json!([]));
    let granted = owner.selecta(grant.clone());
    let close =
        json!({"member":viewer.me(),"op":"friend_room_update","args":{"card":card,"close":true}});
    viewer.selecta(close);
    let grants=owner.selecta(json!({"member":owner.me(),"op":"friend_track_grants","args":{"cursor":null,"entryId":entry}}));
    assert_eq!(grants["page"][0]["shareId"], granted["shareId"]);
    owner.selecta(
        json!({"member":owner.me(),"op":"friend_track_revoke","args":{
            "entryId":entry,"memberId":viewer.me(),"shareId":granted["shareId"]
        }}),
    );
    assert_eq!(
        viewer
            .refused("api/vault/download", json!({"entryId":entry}))
            .0,
        404
    );
    assert!(owner.send("selecta", grant).is_err());
    assert_eq!(viewer.vault(json!({"op":"list"}))["folders"], json!([]));
    assert!(viewer.desk.lib.lookup(song).is_ok());
}

/// The bridge stores this song in five parts.
#[test]
#[ignore = "needs the website's desktop bridge"]
fn a_long_file_reaches_a_group_and_a_friend_unchanged() {
    let _turn = TURN.lock();
    let web = Website::start();
    let (owner, guest) = (web.signed_in("gwen"), web.signed_in("hugo"));
    let song = owner.song("Example - Long.wav", 24, seed());
    let bytes = fs::read(owner.desk.lib.lookup(song).unwrap().path).unwrap();
    owner.vault(json!({"op":"keep","ids":[song]}));
    let shelf = owner.vault(json!({"op":"list"}));
    let kept = &shelf["folders"][0]["entries"][0];
    let grant = json!({"entryId":kept["entry"]});
    let grant = owner
        .desk
        .services
        .selecta_post("api/vault/download", &grant);
    let parts = grant.unwrap()["partUrls"].as_array().map(Vec::len);
    assert_eq!(parts, Some(5), "Set SELECTA_BRIDGE_PART_BYTES=1048576");
    // The answer to the upload already named the same file.
    let files = &owner.desk.collection()["catalog"]["selecta_files"];
    assert_eq!(files[song.to_string()], kept["file"]);

    let tell = |name: &str, args: Value| web.tell("gwen", name, args);
    let group = tell("groups:create", json!({"name":"Crew"}));
    let slot = tell(
        "groups:addVaultEntry",
        json!({"groupId":group,"entryId":kept["entry"]}),
    );
    let link = tell("groups:link", json!({"groupId":group}));
    web.tell("hugo", "groups:join", link);
    let new = json!({"name":"Night","groupId":group,"requestId":"test-request-for-a-group"});
    let list = tell("playlists:create", new);
    let item = json!({"ref":{"kind":"file","fileId":kept["file"]},"groupEntryId":slot["entryId"]});
    tell(
        "playlists:edit",
        json!({"crateId":list,"expectedRevision":0,"name":"Night","items":[item]}),
    );
    let shown = guest.selecta(json!({"op":"get","crateId":list}));
    let row = &shown["items"][0];
    let pick = json!({"crateId":list,"groupId":group,"revision":shown["revision"],
        "entryId":row["entryId"],"groupEntryId":slot["entryId"],"fileId":kept["file"],
        "fileSha":song,"sizeBytes":bytes.len()});
    guest.send("selecta_download", pick).unwrap();
    let copy = guest.desk.lib.lookup(song).unwrap().path;
    assert!(fs::read(copy).unwrap() == bytes);

    // A friend can play it without a download.
    let link = web.tell("hugo", "sharing:ensureFriendLink", json!({}));
    owner.selecta(json!({"op":"friend_request","code":link}));
    let request = guest.selecta(json!({"op":"friends"}))["incoming"][0]["requestId"].clone();
    guest.selecta(json!({"op":"friend_accept","requestId":request}));
    let friend = |app: &App, op: &str, args: Value| {
        app.selecta(json!({"op":format!("friend_vault_{op}"),"member":app.me(),"args":args}))
    };
    // Nobody chose anything, so the friend may use every open track.
    let state = friend(&owner, "state", json!({}));
    assert_eq!(
        (&state["all"], &state["revision"]),
        (&json!("browse"), &json!(0))
    );
    let said = |locked: Value, open: Value| {
        let state = friend(&owner, "state", json!({}));
        json!({"version":state["version"],"turn":state["turn"],"locked":locked,"tracks":open})
    };
    let tracks = |locked: Value, open: Value| friend(&owner, "tracks", said(locked, open));
    let open = json!([{"entryId":kept["entry"],"fileSha":song,"title":"Long","artist":"Example"}]);
    tracks(json!([]), open.clone());
    let reference = json!({"fileSha":song});
    let wanted = json!({"ownerId":owner.me(),"references":[reference]});
    let found = friend(&guest, "match", wanted.clone());
    let target = json!({"ownerId":owner.me(),"copyId":found[0],"reference":reference});
    let heard = guest.desk.services.friend_audio(&target).unwrap();
    let path = heard.path().to_owned();
    assert!(fs::read(&path).unwrap() == bytes, "{found}");
    drop(heard);
    assert!(!path.exists());
    let load = json!({"op":"friend_vault_play","member":guest.me(),"side":1,
        "title":"My row","artist":"My name","args":target});
    let row = guest.selecta(load.clone());
    assert_eq!(
        (&row["title"], &row["path"]),
        (&json!("My row"), &json!(""))
    );

    // The app itself refuses to open a private track, whatever the page asks.
    let own = |lock: bool| {
        let private = json!({"id":song,"private":lock});
        owner.desk.library_request("privacy", &private).unwrap();
    };
    own(true);
    let args = said(json!([]), open.clone());
    let args = json!({"op":"friend_vault_tracks","member":owner.me(),"args":args});
    assert!(owner.send("selecta", args).is_err());
    tracks(json!([song]), json!([]));
    assert_eq!(friend(&guest, "match", wanted.clone()), json!([null]));
    assert!(guest.send("selecta", load.clone()).is_err());
    own(false);
    tracks(json!([]), open.clone());
    // The owner is away for half a year, and nothing changes for the friend.
    web.later(Duration::from_secs(80 * 24 * 3600));
    guest.selecta(json!({"op":"friends"}));
    web.later(Duration::from_secs(80 * 24 * 3600));
    assert_eq!(friend(&guest, "match", wanted), found);
    guest.selecta(load);
}

fn verify_viewer_access(owner: &App, viewer: &App) {
    let song = owner.song("Example - Test.wav", 1, seed());
    owner.vault(json!({"op":"keep","ids":[song]}));
    let owned = owner.desk.collection();
    let file = owned["catalog"]["selecta_files"][song.to_string()].clone();
    owner
        .send(
            "playlist",
            json!({"action":"create","name":"Set","ids":[song]}),
        )
        .unwrap();
    let key = owner.desk.collection()["catalog"]["playlists"][0]["key"].clone();
    let playlist = owner
        .send(
            "selecta_send",
            json!({"key":key,"name":"Set","requestId":"test-request-for-sharing",
        "items":[{"id":song,"ref":{"kind":"file","fileId":file}}]}),
        )
        .unwrap();
    let source = &playlist["source"];
    let get = json!({"op":"get","crateId":source});
    assert_eq!(viewer.selecta(get.clone()), Value::Null);
    let mut grant = json!({"op":"friend_grant","crateId":source,"expectedRevision":playlist["revision"],"memberId":viewer.me(),"share":true});
    let revision = owner.selecta(grant.clone());
    assert!(revision.is_u64());
    let visible = viewer.selecta(get.clone());
    assert_eq!(visible["canEdit"], false);
    assert_eq!(visible["itemCount"], 1);
    let folders = owner.vault(json!({"op":"list"}));
    let entry = &folders["folders"][0]["entries"][0]["entry"];
    assert_eq!(
        viewer
            .refused("api/vault/download", json!({"entryId":entry}))
            .0,
        404
    );
    let part = json!({"op":"friend_remove","memberId":viewer.me()});
    assert_eq!(owner.selecta(part)["friends"], json!([]));
    assert_eq!(viewer.selecta(get.clone())["itemCount"], 1);
    let viewers = owner.selecta(json!({"op":"friend_viewers","crateId":source}));
    assert_eq!(viewers["page"][0]["memberId"], viewer.me());
    assert_eq!(viewers["page"][0]["role"], "viewer");
    grant["share"] = json!(false);
    assert!(
        owner.send("selecta", grant.clone()).is_err(),
        "a stale preview cannot revoke"
    );
    grant["expectedRevision"] = revision;
    assert!(viewer.send("selecta", grant.clone()).is_err());
    let revoked = owner.selecta(grant.clone());
    assert_eq!(viewer.selecta(get), Value::Null);
    grant["expectedRevision"] = revoked;
    grant["share"] = json!(true);
    assert!(
        owner
            .says("selecta", grant)
            .contains("current Selecta friend")
    );
}
