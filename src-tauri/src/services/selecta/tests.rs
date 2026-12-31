//! The whole member connection against a stand-in on this computer. Nothing
//! here reaches the real service.
use super::*;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::atomic::{AtomicBool, AtomicU32, Ordering},
};

const DEVICE: &str = "sk_TESTDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD";
const CLOUD: &str = "https://fixture-only.convex.cloud";

#[derive(Default)]
struct Fake {
    asked: Mutex<Value>,
    approved: AtomicBool,
    invited: AtomicBool,
    expired: AtomicBool,
    revoked: AtomicBool,
    broken: AtomicU32,
    revision: AtomicU32,
    /// Asked of `/api/key/more`, its answer, and what the member then allowed.
    /// Without an answer this is an older service.
    wanted: Mutex<Value>,
    offer: Mutex<Option<Value>>,
    allowed: Mutex<Vec<String>>,
    /// The connected VRDex account, and how often VRDex itself was read.
    vrdex: Mutex<Value>,
    vrdex_reads: AtomicU32,
}
type Answer = (u32, String);
fn json(v: Value) -> Answer {
    (200, v.to_string())
}
fn plain(status: u32, words: &str) -> Answer {
    (status, words.into())
}
impl Fake {
    fn answer(&self, path: &str, bearer: &str, body: &Value) -> Answer {
        let broken = self.broken.load(Ordering::SeqCst);
        if broken > 0 {
            return plain(broken, "unavailable");
        }
        match path {
            "/api/mcp/connect" => {
                *self.asked.lock() = body.clone();
                return json(json!({
                    "deviceCode":DEVICE,"userCode":"AB12-CD34","token":"seal.proof",
                    "expiresAt":0,"convexUrl":CLOUD,
                }));
            }
            "/api/key/login/status" => {
                assert_eq!(bearer, DEVICE);
                return if self.expired.load(Ordering::SeqCst) {
                    plain(410, "expired")
                } else if self.approved.load(Ordering::SeqCst) {
                    json(json!({"status":"approved"}))
                } else {
                    plain(401, "unauthorised")
                };
            }
            _ => {}
        }
        self.authorized(path, bearer, body)
    }
    fn authorized(&self, path: &str, bearer: &str, body: &Value) -> Answer {
        // Only the digest ever reached the service.
        if login::digest(bearer) != self.asked.lock()["keyHash"]
            || !self.approved.load(Ordering::SeqCst)
            || self.revoked.load(Ordering::SeqCst)
        {
            return plain(401, "unauthorised");
        }
        match path {
            "/api/key/context" => {
                let mut scopes = vec!["playlists:read".to_owned(), "playlists:write".into()];
                if self.invited.load(Ordering::SeqCst) {
                    scopes.push("agent:chat".into());
                }
                scopes.extend(self.allowed.lock().clone());
                let mut context = json!({
                    "memberId":"member","displayName":"Test DJ","canContribute":true,
                    "scopes":scopes,
                });
                let vrdex = self.vrdex.lock().clone();
                if !vrdex.is_null() {
                    context["vrdex"] = vrdex;
                }
                json(context)
            }
            "/api/vrdex/choose" => {
                let mut vrdex = self.vrdex.lock();
                vrdex["chosen"] = body["profileId"].clone();
                json(vrdex.clone())
            }
            "/api/key/more" => {
                *self.wanted.lock() = body["scopes"].clone();
                // A test may hold this answer back.
                match self.offer.lock().clone() {
                    Some(offer) => json(offer),
                    None => plain(404, "No matching routes found"),
                }
            }
            "/api/agent/access" => json(json!({"enabled": self.invited.load(Ordering::SeqCst)})),
            "/api/agent/step" => {
                if self.invited.load(Ordering::SeqCst) {
                    json(json!({"reply":body["context"],"tracks":[]}))
                } else {
                    plain(403, "unavailable")
                }
            }
            "/api/key/revoke" => {
                self.revoked.store(true, Ordering::SeqCst);
                json(json!({"ok":true}))
            }
            "/api/playlists/edit" => {
                let now = self.revision.load(Ordering::SeqCst);
                if body["expectedRevision"] != now {
                    return (
                        409,
                        json!({"error":"The playlist changed.","code":"revisionConflict"})
                            .to_string(),
                    );
                }
                self.revision.store(now + 1, Ordering::SeqCst);
                json(json!({"revision":now + 1,"items":[]}))
            }
            "/api/playlists/get" => json(Value::Null),
            "/api/tracks" => plain(403, "this key lacks library:write"),
            "/api/playlists/revision" => (
                404,
                json!({"error":"Not found.","code":"notFound"}).to_string(),
            ),
            _ => plain(404, "No matching routes found"),
        }
    }
}
fn serve(fake: Arc<Fake>) -> Url {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}/", listener.local_addr().unwrap());
    thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let (mut bearer, mut length) = (String::new(), 0);
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let Some((name, value)) = line.trim().split_once(": ") else {
                    break;
                };
                match name {
                    "Authorization" => bearer = value.trim_start_matches("Bearer ").into(),
                    "Content-Length" => length = value.parse().unwrap(),
                    _ => {}
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let path = first.split(' ').nth(1).unwrap();
            let (path, query) = path.split_once('?').unwrap_or((path, ""));
            if query == "vrdex=refresh" {
                fake.vrdex_reads.fetch_add(1, Ordering::SeqCst);
            }
            let body = serde_json::from_slice(&body).unwrap_or_default();
            let (status, text) = fake.answer(path, &bearer, &body);
            write!(
                stream,
                "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
                text.len()
            )
            .unwrap();
            // Windows resets a connection that is dropped too early, and the
            // client loses the answer.
            let _ = stream.shutdown(std::net::Shutdown::Write);
            let _ = reader.read(&mut [0]);
        }
    });
    Url::parse(&address).unwrap()
}
fn local(url: &Url, body: Option<&[u8]>, token: Option<&str>, _: usize) -> Result<(u32, Vec<u8>)> {
    assert_eq!(url.host_str(), Some("127.0.0.1"));
    let mut stream = TcpStream::connect(url.socket_addrs(|| None)?[0])?;
    let body_bytes = body.unwrap_or_default();
    write!(
        stream,
        "{} {} HTTP/1.1\r\n{}Content-Length: {}\r\n\r\n",
        if body.is_some() { "POST" } else { "GET" },
        &url[url::Position::BeforePath..url::Position::AfterQuery],
        token.map_or(String::new(), |t| format!("Authorization: Bearer {t}\r\n")),
        body_bytes.len()
    )?;
    stream.write_all(body_bytes)?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer)?;
    let (head, text) = answer.split_once("\r\n\r\n").context("No answer")?;
    let status = head.split(' ').nth(1).context("No status")?.parse()?;
    Ok((status, text.as_bytes().to_vec()))
}
fn session(fake: &Arc<Fake>, file: Option<PathBuf>) -> Session {
    let base = serve(fake.clone());
    let mut session = Session::new(false, file);
    session.site = Arc::new(Site {
        web: base.clone(),
        api: base,
        cloud: CLOUD.into(),
        transport: local,
        upload: |_, _, _| bail!("no storage"),
        fetch: |_, _, _, _| bail!("no storage"),
    });
    session
}
fn ask(session: &Session, v: Value) -> Result<Value> {
    session.handle(&Mode::Online, &v)
}
fn approved(fake: &Arc<Fake>, session: &Session) {
    let state = ask(session, json!({"op":"sign_in"})).unwrap();
    assert_eq!(state["pending"], json!({"code":"AB12-CD34"}));
    assert!(
        session
            .state
            .lock()
            .pending
            .as_ref()
            .unwrap()
            .page
            .query_pairs()
            .any(|(name, value)| name == "return" && value == "desktop")
    );
    fake.approved.store(true, Ordering::SeqCst);
    let state = ask(session, json!({"op":"poll"})).unwrap();
    assert_eq!(state["name"], "Test DJ");
}
#[test]
fn assistant_is_bound_to_the_current_scoped_member_and_live_invitation() -> Result<()> {
    let fake = Arc::new(Fake::default());
    let s = session(&fake, None);
    let request = json!({"context":"test question","clips":[]});
    assert!(s.assistant("member", Some(&request)).is_err());
    approved(&fake, &s);
    assert!(s.assistant("member", None).is_err());
    // A new invitation alone cannot silently add scope to an existing key.
    fake.invited.store(true, Ordering::SeqCst);
    assert!(s.assistant("member", None).is_err());
    let next = session(&fake, None);
    approved(&fake, &next);
    assert!(next.assistant("another", None).is_err());
    assert_eq!(next.assistant("member", None)?["enabled"], true);
    assert_eq!(
        next.assistant("member", Some(&request))?["reply"],
        "test question"
    );
    fake.broken.store(429, Ordering::SeqCst);
    assert!(
        next.assistant("member", Some(&request))
            .unwrap_err()
            .to_string()
            .contains("limit")
    );
    fake.broken.store(0, Ordering::SeqCst);
    fake.invited.store(false, Ordering::SeqCst);
    assert_eq!(next.assistant("member", Some(&request))?["enabled"], false);
    assert_eq!(next.member().as_deref(), Some("member"));
    fake.revoked.store(true, Ordering::SeqCst);
    assert_eq!(next.assistant("member", None)?["enabled"], false);
    assert_eq!(next.member(), None);
    Ok(())
}

#[test]
fn the_connected_vrdex_account_is_read_and_chosen_here() -> Result<()> {
    let fake = Arc::new(Fake::default());
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("Selecta.signin");
    let s = session(&fake, Some(file.clone()));
    approved(&fake, &s);
    // Signed in, and the service named no connection.
    assert_eq!(ask(&s, json!({"op":"session"}))?["vrdex"], Value::Null);
    assert!(ask(&s, json!({"op":"session"}))?.get("vrdex").is_some());
    let link = json!({"state":"connected","chosen":null,"profiles":[
        {"id":"p1","slug":"test-dj","name":"Test DJ","type":"person","public":true},
        {"id":"p2","slug":"other-dj","name":"Other DJ","type":"person","public":true},
    ]});
    *fake.vrdex.lock() = link.clone();
    assert_eq!(ask(&s, json!({"op":"account"}))?["vrdex"], link);
    assert_eq!(fake.vrdex_reads.load(Ordering::SeqCst), 0);
    assert_eq!(ask(&s, json!({"op":"vrdex_refresh"}))?["vrdex"], link);
    assert_eq!(fake.vrdex_reads.load(Ordering::SeqCst), 1);
    let chosen = ask(&s, json!({"op":"vrdex_choose","profileId":"p2"}))?;
    assert_eq!(chosen["vrdex"]["chosen"], "p2");
    // Nothing about it is kept with the sign-in. After a restart it is
    // unknown until the service answers, which is not the same as none.
    let next = session(&fake, Some(file));
    if next.active() {
        assert!(ask(&next, json!({"op":"session"}))?.get("vrdex").is_none());
    }
    // Another program learns nothing about it.
    assert!(ask(&s, json!({"op":"status"}))?.get("vrdex").is_none());
    Ok(())
}

fn offer(scopes: Value) -> Option<Value> {
    Some(json!({"scopes":scopes,"token":"seal.proof","expiresAt":0}))
}
const CHAT: [&str; 1] = ["agent:chat"];
#[test]
fn a_permission_is_added_to_the_same_sign_in() -> Result<()> {
    let fake = Arc::new(Fake::default());
    let s = session(&fake, None);
    approved(&fake, &s);
    // An older service has nothing to add, and the account still opens.
    let state = ask(&s, json!({"op":"account"}))?;
    assert_eq!(
        (&state["name"], &state["more"]),
        (&json!("Test DJ"), &json!([]))
    );
    *fake.offer.lock() = offer(json!(CHAT));
    let state = ask(&s, json!({"op":"account"}))?;
    assert_eq!(state["more"], json!(CHAT));
    let wanted = fake.wanted.lock().clone();
    assert!(wanted.as_array().unwrap().contains(&json!("vault:read")));
    assert!(
        !wanted
            .as_array()
            .unwrap()
            .contains(&json!("playlists:read"))
    );
    assert_eq!(ask(&s, json!({"op":"session"}))?["more"], json!(CHAT));
    // Another program learns nothing about it, and the page stays in here.
    assert_eq!(
        ask(&s, json!({"op":"status"}))?,
        json!({"configured":true,"lab":false,"vault":false})
    );
    assert!(!state.to_string().contains("seal.proof"));
    let page = s.allow_page(&json!({"scopes":CHAT}))?;
    assert_eq!(*fake.wanted.lock(), json!(CHAT));
    assert_eq!(page.path(), "/library/keys/allow");
    assert_eq!(page.query(), Some("request=seal.proof&return=desktop"));
    // Asking changes nothing until the member allows it in the browser.
    assert!(s.assistant("member", None).is_err());
    let signed_in = fake.asked.lock().clone();
    fake.allowed.lock().push("agent:chat".into());
    *fake.offer.lock() = offer(json!([]));
    let state = ask(&s, json!({"op":"account"}))?;
    assert!(
        state["scopes"]
            .as_array()
            .unwrap()
            .contains(&json!(CHAT[0]))
    );
    assert_eq!(state["more"], json!([]));
    assert_eq!(s.assistant("member", None)?["enabled"], false);
    assert_eq!(*fake.asked.lock(), signed_in);
    Ok(())
}
#[test]
fn only_a_sound_offer_for_a_known_permission_opens_the_browser() {
    let fake = Arc::new(Fake::default());
    let s = session(&fake, None);
    let allow = |scopes: Value| {
        s.allow_page(&json!({"scopes":scopes}))
            .unwrap_err()
            .to_string()
    };
    *fake.offer.lock() = offer(json!(CHAT));
    assert!(allow(json!(CHAT)).contains("Sign in"));
    approved(&fake, &s);
    for scopes in [
        json!(["library:write"]),
        json!(["agent:chat", "library:write"]),
        json!([]),
        json!("agent:chat"),
        json!([1]),
        Value::Null,
    ] {
        assert!(allow(scopes).contains("Unknown"));
    }
    assert_eq!(*fake.wanted.lock(), Value::Null);
    for bad in [
        json!({"scopes":CHAT}),
        json!({"scopes":CHAT,"token":"seal"}),
        json!({"scopes":CHAT,"token":"seal."}),
        json!({"scopes":CHAT,"token":"a.b.c"}),
        json!({"scopes":CHAT,"token":"seal.pro&of"}),
        json!({"scopes":CHAT,"token":format!("a.{}", "b".repeat(1023))}),
        json!({"scopes":["agent:chat","library:write"],"token":"seal.proof"}),
        json!({"scopes":"agent:chat","token":"seal.proof"}),
        json!({}),
    ] {
        *fake.offer.lock() = Some(bad);
        assert!(allow(json!(CHAT)).contains("invalid"));
        let state = ask(&s, json!({"op":"account"})).unwrap();
        assert_eq!(state["more"], json!([]));
    }
    *fake.offer.lock() = offer(json!([]));
    assert_eq!(allow(json!(CHAT)), "Your Selecta account can’t allow this.");
}
#[test]
fn an_offer_ends_with_the_sign_in_it_was_for() {
    let fake = Arc::new(Fake::default());
    let s = session(&fake, None);
    approved(&fake, &s);
    *fake.offer.lock() = offer(json!(CHAT));
    ask(&s, json!({"op":"account"})).unwrap();
    // Signed out while the service was still answering.
    for page in [false, true] {
        let held = fake.offer.lock();
        *fake.wanted.lock() = Value::Null;
        thread::scope(|scope| {
            let late = scope.spawn(|| {
                if page {
                    s.allow_page(&json!({"scopes":CHAT})).is_err()
                } else {
                    let state = ask(&s, json!({"op":"account"})).unwrap();
                    state["configured"] == false && state["more"].is_null()
                }
            });
            settles(|| !fake.wanted.lock().is_null());
            s.forget(&mut s.state.lock()).unwrap();
            drop(held);
            assert!(late.join().unwrap());
        });
        assert!(!s.active());
        approved(&fake, &s);
        assert_eq!(ask(&s, json!({"op":"session"})).unwrap()["more"], json!([]));
    }
}

fn settles(what: impl Fn() -> bool) {
    for _ in 0..100 {
        if what() {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!("nothing happened");
}

#[test]
fn a_browser_approval_signs_in_without_sending_the_key() {
    let fake = Arc::new(Fake::default());
    let s = session(&fake, None);
    let state = ask(&s, json!({"op":"sign_in"})).unwrap();
    assert_eq!(state["configured"], false);
    let asked = fake.asked.lock().clone();
    assert_eq!(asked["client"], "desktop");
    let scopes = asked["scopes"].as_array().unwrap();
    assert_eq!(scopes.len(), 8);
    assert!(scopes.contains(&json!("agent:chat")));
    let key = s.state.lock().pending.as_ref().unwrap().key.clone();
    assert!(!asked.to_string().contains(key.as_str()));
    assert_eq!(asked["prefix"], key[..11]);
    assert!(!state.to_string().contains(key.as_str()));
    // Not approved yet, then an unreliable connection: keep waiting.
    for broken in [0, 503] {
        fake.broken.store(broken, Ordering::SeqCst);
        let state = ask(&s, json!({"op":"poll"})).unwrap();
        assert!(state["configured"] == false && !state["pending"].is_null());
        let public = ask(&s, json!({"op":"status"})).unwrap();
        assert_eq!(
            public,
            json!({"configured":false,"lab":false,"vault":false})
        );
        assert_eq!(
            ask(&s, json!({"op":"session"})).unwrap()["pending"],
            state["pending"]
        );
    }
    fake.broken.store(0, Ordering::SeqCst);
    fake.approved.store(true, Ordering::SeqCst);
    let state = ask(&s, json!({"op":"poll"})).unwrap();
    assert!(state["configured"] == true && state["pending"].is_null());
    assert_eq!(
        (&state["name"], &state["scopes"]),
        (
            &json!("Test DJ"),
            &json!(["playlists:read", "playlists:write"])
        )
    );
    // Signing out returns the key.
    let state = ask(&s, json!({"op":"disconnect"})).unwrap();
    assert!(state["configured"] == false && state["revoked"] == true);
    assert!(fake.revoked.load(Ordering::SeqCst));
}
#[test]
fn an_unanswered_or_cancelled_sign_in_gives_its_key_back() {
    let fake = Arc::new(Fake::default());
    let s = session(&fake, None);
    ask(&s, json!({"op":"sign_in"})).unwrap();
    fake.expired.store(true, Ordering::SeqCst);
    let e = ask(&s, json!({"op":"poll"})).unwrap_err().to_string();
    assert!(e.contains("has expired"), "{e}");
    fake.expired.store(false, Ordering::SeqCst);
    ask(&s, json!({"op":"sign_in"})).unwrap();
    // Approved in the browser just as the member cancelled here.
    fake.approved.store(true, Ordering::SeqCst);
    let state = ask(&s, json!({"op":"cancel_sign_in"})).unwrap();
    assert!(state["pending"].is_null() && state["configured"] == false);
    settles(|| fake.revoked.load(Ordering::SeqCst));
}
#[test]
fn a_sign_in_for_another_service_is_refused() {
    let fake = Arc::new(Fake::default());
    let mut s = session(&fake, None);
    Arc::get_mut(&mut s.site).unwrap().cloud = "https://another.convex.cloud".into();
    let e = ask(&s, json!({"op":"sign_in"})).unwrap_err().to_string();
    assert!(e.contains("different service"), "{e}");
    assert_eq!(
        ask(&s, json!({"op":"status"})).unwrap()["pending"],
        Value::Null
    );
}
#[cfg(windows)]
#[test]
fn a_kept_sign_in_survives_a_restart_and_an_expired_one_does_not() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("Selecta.signin");
    let fake = Arc::new(Fake::default());
    let first = session(&fake, Some(file.clone()));
    approved(&fake, &first);
    let sealed = fs::read(&file).unwrap();
    assert!(!sealed.windows(3).any(|w| w == b"sk_"));
    first.close();
    assert!(!fake.revoked.load(Ordering::SeqCst));

    let next = session(&fake, Some(file.clone()));
    let state = ask(&next, json!({"op":"status"})).unwrap();
    assert_eq!(state["configured"], true);
    ask(&next, json!({"op":"account"})).unwrap();
    // The key expired or was removed on the website.
    fake.revoked.store(true, Ordering::SeqCst);
    let e = ask(&next, json!({"op":"list","kind":"owned"})).unwrap_err();
    assert_eq!(e.to_string(), "Sign in to Selecta again.");
    assert!(!next.active() && !file.exists());

    // A file this Windows account can't open is not an account.
    fs::write(&file, b"from another computer").unwrap();
    assert!(!session(&fake, Some(file.clone())).active() && !file.exists());
}
#[cfg(windows)]
#[test]
fn a_portable_copy_stays_signed_in_when_its_app_files_are_replaced() {
    let folder = tempfile::tempdir().unwrap();
    let copy = |name: &str| {
        let app = folder.path().join(name);
        fs::create_dir(&app).unwrap();
        fs::write(app.join("Selecta.exe"), "one").unwrap();
        assert!(!selecta_room::version::installed(&app));
        let root = selecta_room::version::data_dir(&app);
        fs::create_dir(&root).unwrap();
        (app, root)
    };
    let opened = |root: &Path| {
        let services = crate::services::Services::new(root, "");
        services
            .handle("selecta", &json!({"op":"session"}))
            .unwrap()
    };
    let (app, root) = copy("Portable");
    assert_eq!(opened(&root)["configured"], false);
    let fake = Arc::new(Fake::default());
    fake.invited.store(true, Ordering::SeqCst);
    let first = session(&fake, Some(root.join("Selecta.signin")));
    approved(&fake, &first);
    first.close();
    for build in ["one", "two"] {
        fs::write(app.join("Selecta.exe"), build).unwrap();
        let state = opened(&root);
        assert_eq!(state["configured"], true, "{build}");
        let scopes = state["scopes"].as_array().unwrap();
        assert!(scopes.contains(&json!("agent:chat")), "Ask after {build}");
    }

    // A second copy for the same Windows account uses the same key. Nothing
    // renews it, so neither can lock the other out by reading the account.
    let (_, other) = copy("Second");
    fs::copy(root.join("Selecta.signin"), other.join("Selecta.signin")).unwrap();
    let [one, two] = [&root, &other].map(|r| session(&fake, Some(r.join("Selecta.signin"))));
    for s in [&one, &two, &one] {
        ask(s, json!({"op":"account"})).unwrap();
        assert_eq!(s.assistant("member", None).unwrap()["enabled"], true);
    }
    two.close();
    assert_eq!(one.assistant("member", None).unwrap()["enabled"], true);
    // Signing out ends the key itself, so it ends both.
    ask(&two, json!({"op":"disconnect"})).unwrap();
    assert!(ask(&one, json!({"op":"account"})).is_err() && !one.active());

    // A rehearsal keeps nothing, even a file that is already there.
    let (_, lab) = copy("Rehearsal");
    fs::write(lab.join(".isolated"), "").unwrap();
    fs::write(lab.join("Selecta.signin"), "kept").unwrap();
    assert_eq!(opened(&lab)["configured"], false);
    assert_eq!(fs::read(lab.join("Selecta.signin")).unwrap(), b"kept");
}
#[test]
fn a_session_only_sign_in_ends_with_the_app() {
    let fake = Arc::new(Fake::default());
    let s = session(&fake, None);
    approved(&fake, &s);
    s.close();
    assert!(fake.revoked.load(Ordering::SeqCst) && !s.active());
}
#[test]
fn refusals_say_what_to_do_and_keep_their_reason() {
    let fake = Arc::new(Fake::default());
    let s = session(&fake, None);
    approved(&fake, &s);
    let edit = |revision: u32| {
        s.post(
            "api/playlists/edit",
            &json!({"crateId":"set","expectedRevision":revision,"items":[]}),
        )
    };
    assert_eq!(edit(0).unwrap()["revision"], 1);
    let refused = |e: anyhow::Error| {
        let words = e.to_string();
        let r = e.downcast::<Refusal>().unwrap();
        (r.status, r.code, words)
    };
    // Someone else saved first: nothing is replaced.
    let (status, code, _) = refused(edit(0).unwrap_err());
    assert_eq!((status, code.as_deref()), (409, Some("revisionConflict")));
    assert_eq!(fake.revision.load(Ordering::SeqCst), 1);
    let (status, _, words) = refused(s.post("api/tracks", &json!({})).unwrap_err());
    assert!(status == 403 && words.contains("choose Allow"), "{words}");
    let gone = s.post("api/playlists/revision", &json!({})).unwrap_err();
    let (_, code, words) = refused(gone);
    assert_eq!(code.as_deref(), Some("notFound"));
    assert!(words.contains("no longer available"));
    fake.broken.store(429, Ordering::SeqCst);
    let (_, _, words) = refused(s.post("api/playlists/get", &json!({})).unwrap_err());
    assert!(words.contains("busy"));
    // Only a refused key signs out.
    assert!(s.active());
}
#[test]
fn a_test_profile_never_signs_in() {
    let s = Session::new(false, None);
    for op in [
        "sign_in",
        "poll",
        "account",
        "open_page",
        "allow",
        "release",
    ] {
        assert!(s.handle(&Mode::Offline, &json!({"op":op})).is_err());
    }
    assert!(!s.active());
}

#[test]
fn source_review_uses_only_the_selected_catalogue_or_a_file_id() {
    for (site, host) in [
        ("Beatport", "www.beatport.com"),
        ("Discogs", "www.discogs.com"),
        ("SoundCloud", "soundcloud.com"),
    ] {
        let page = catalogue_page(site, "Title & Artist #2").unwrap();
        assert_eq!(page.host_str(), Some(host));
        assert!(page.fragment().is_none());
        assert_eq!(page.query_pairs().count(), 1);
        assert_eq!(page.query_pairs().next().unwrap().1, "Title & Artist #2");
    }
    assert!(catalogue_page("Other", "Title").is_err());
    for bad in [" ", "https://example.invalid", "a\\b", "a\nb", "a@b"] {
        assert!(catalogue_page("Discogs", bad).is_err());
    }
    let request = json!({"fileId":"file_1", "local":"never sent"});
    let (path, body, _) = request_for("sources", &request).unwrap();
    assert_eq!(path, "api/research/sources");
    assert_eq!(body, Some(json!({"fileId":"file_1"})));
}

#[test]
fn release_review_only_opens_an_exact_file_on_the_website() {
    let site = Site::live();
    let page = site.release_page("file_1").unwrap();
    assert_eq!(page.origin(), site.web.origin());
    assert_eq!(page.path(), "/library/file_1");
    assert_eq!(page.query(), Some("check=release"));
    for bad in ["", "..", "a/b", "?track=1", "https://example.invalid"] {
        assert!(site.release_page(bad).is_err());
    }
}
