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
            "/api/key/context" => json(json!({
                "memberId":"member","displayName":"Test DJ","canContribute":true,
                "scopes": if self.invited.load(Ordering::SeqCst) {
                    vec!["playlists:read","playlists:write","agent:chat"]
                } else {
                    vec!["playlists:read","playlists:write"]
                },
            })),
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
        url.path(),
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
    assert!(e.contains("not approved in time"), "{e}");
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
    assert!(
        status == 403 && words.contains("sign in again and allow"),
        "{words}"
    );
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
    for op in ["sign_in", "poll", "account", "open_page", "release"] {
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
