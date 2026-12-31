//! Loopback OBS and Stage fixtures for connecting, polling and reconnecting.
use super::*;

pub(super) fn stream(bytes: u64, dropped: u64, total: u64) -> Value {
    json!({"outputActive":true,"outputReconnecting":false,"outputDuration":60_000,
            "outputBytes":bytes,"outputSkippedFrames":dropped,"outputTotalFrames":total})
}
/// A local OBS that answers one request per reply, then closes.
pub(super) fn fake_obs(replies: Vec<Value>) -> (u16, std::thread::JoinHandle<()>) {
    let server = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = server.local_addr().unwrap().port();
    let peer = std::thread::spawn(move || {
        let mut socket = tungstenite::accept(server.accept().unwrap().0).unwrap();
        let mut say = |v: Value| socket.send(Message::text(v.to_string())).unwrap();
        say(json!({"op":0,"d":{"authentication":{"salt":"s","challenge":"c"}}}));
        say(json!({"op":2,"d":{}}));
        socket.read().unwrap();
        for reply in replies {
            let text = socket.read().unwrap().into_text().unwrap();
            let d = serde_json::from_str::<Value>(&text).unwrap()["d"].clone();
            // The service settings contain the stream key. Never ask for them.
            let asked = if reply["currentSceneCollectionName"].is_string() {
                "GetSceneCollectionList"
            } else {
                "GetStreamStatus"
            };
            assert!(reply.is_null() || d["requestType"] == asked);
            let ok = !reply.is_null();
            socket.send(Message::text(json!({"op":7,"d":{"requestId":d["requestId"],"requestType":d["requestType"],
                    "requestStatus":{"result":ok,"code":if ok {100} else {207}},"responseData":reply}}).to_string())).unwrap();
        }
    });
    (port, peer)
}
/// A small OBS that stays up, with scenes, sources and a stream.
#[derive(Default)]
pub(super) struct World {
    /// Browser sources: id, address, on program.
    pub(super) sources: Vec<(&'static str, String, bool)>,
    /// Scenes and groups: id, items.
    pub(super) scenes: HashMap<&'static str, Vec<Value>>,
    pub(super) program: &'static str,
    pub(super) stream: Value,
    pub(super) password: &'static str,
    /// How often Selecta tried to get in.
    pub(super) tries: usize,
    pub(super) busy: bool,
    pub(super) closed: bool,
    /// One that Selecta may also change.
    pub(super) studio: Option<Studio>,
}
impl World {
    fn answer(&mut self, request: &str, d: &Value) -> Option<Value> {
        if self.busy {
            return None;
        }
        if let Some(studio) = &mut self.studio {
            return studio.answer(request, d);
        }
        let source = || {
            let id = d["sourceUuid"].as_str().or(d["inputUuid"].as_str())?;
            self.sources.iter().find(|s| s.0 == id)
        };
        Some(match request {
            "GetStreamStatus" => self.stream.clone(),
            "GetSceneCollectionList" => json!({"currentSceneCollectionName":"Rehearsal"}),
            "GetInputList" => {
                json!({"inputs":self.sources.iter().map(|s| {
                        let name = if s.0 == "orbit" { MADE[1].1 } else { s.0 };
                        json!({"inputUuid":s.0,"inputKind":"browser_source","inputName":name})
                    }).collect::<Vec<_>>()})
            }
            "GetInputSettings" => json!({"inputSettings":{"url":source()?.1}}),
            "GetSourceActive" => {
                let on = source()?.2;
                json!({"videoActive":on,"videoShowing":on})
            }
            "GetCurrentProgramScene" => json!({"sceneUuid":self.program}),
            "GetInputKindList" => json!({"inputKinds":["browser_source"]}),
            "GetSceneItemList" | "GetGroupSceneItemList" => {
                json!({"sceneItems":self.scenes.get(d["sceneUuid"].as_str()?)?})
            }
            "GetRecordStatus" => json!({"outputActive":false}),
            _ => panic!("Selecta must only look: {request}"),
        })
    }
}
pub(super) fn open_obs(world: &Arc<Mutex<World>>) -> (u16, std::thread::JoinHandle<()>) {
    open_obs_on(0, world)
}
fn open_obs_on(port: u16, world: &Arc<Mutex<World>>) -> (u16, std::thread::JoinHandle<()>) {
    let server = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).unwrap();
    let port = server.local_addr().unwrap().port();
    server.set_nonblocking(true).unwrap();
    world.lock().closed = false;
    let world = world.clone();
    let task = std::thread::spawn(move || {
        while !world.lock().closed {
            match server.accept() {
                Ok((stream, _)) => serve_obs(stream, &world),
                Err(_) => std::thread::sleep(Duration::from_millis(5)),
            }
        }
    });
    (port, task)
}
fn serve_obs(stream: TcpStream, world: &Mutex<World>) {
    stream.set_nonblocking(false).unwrap();
    // Selecta may only look whether OBS is open.
    let Ok(mut socket) = tungstenite::accept(stream) else {
        return;
    };
    let open = world.lock().password.is_empty();
    let mut say = |v: Value| socket.send(Message::text(v.to_string())).unwrap();
    say(match open {
        true => json!({"op":0,"d":{}}),
        false => json!({"op":0,"d":{"authentication":{"salt":"s","challenge":"c"}}}),
    });
    let said: Value = serde_json::from_str(&socket.read().unwrap().into_text().unwrap()).unwrap();
    let password = {
        let mut world = world.lock();
        world.tries += 1;
        world.password
    };
    if !open && said["d"]["authentication"] != proof(password.as_bytes(), "s", "c") {
        let _ = socket.close(Some(CloseFrame {
            code: 4009.into(),
            reason: "Authentication failed.".into(),
        }));
        while socket.read().is_ok() {}
        return;
    }
    socket
        .send(Message::text(json!({"op":2,"d":{}}).to_string()))
        .unwrap();
    socket
        .get_ref()
        .set_read_timeout(Some(Duration::from_millis(20)))
        .unwrap();
    while !world.lock().closed {
        let text = match socket.read() {
            Ok(m) => m.into_text().unwrap(),
            Err(tungstenite::Error::Io(e))
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock
                ) =>
            {
                continue;
            }
            Err(_) => return,
        };
        let d = serde_json::from_str::<Value>(&text).unwrap()["d"].clone();
        let reply = world
            .lock()
            .answer(d["requestType"].as_str().unwrap(), &d["requestData"]);
        socket.send(Message::text(json!({"op":7,"d":{"requestId":d["requestId"],"requestType":d["requestType"],
                "requestStatus":{"result":reply.is_some(),"code":if reply.is_some() {100} else {207}},"responseData":reply}}).to_string())).unwrap();
    }
}
/// One Selecta and one OBS that open and close through a night.
pub(super) struct Evening {
    pub(super) _root: tempfile::TempDir,
    pub(super) desk: Arc<Desk>,
    pub(super) world: Arc<Mutex<World>>,
    pub(super) obs: Option<std::thread::JoinHandle<()>>,
    pub(super) port: u16,
}
impl Evening {
    /// Before OBS runs, on a port nothing listens on.
    pub(super) fn new() -> Self {
        let (_root, desk) = super::super::super::agent::tests::desk("obs");
        let free = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let world = World {
            stream: json!({"outputActive":false}),
            password: "demo",
            ..World::default()
        };
        Self {
            _root,
            desk,
            world: Arc::new(Mutex::new(world)),
            obs: None,
            port: free.local_addr().unwrap().port(),
        }
    }
    pub(super) fn open_obs(&mut self) {
        self.close_obs();
        self.obs = Some(open_obs_on(self.port, &self.world).1);
    }
    pub(super) fn close_obs(&mut self) {
        self.world.lock().closed = true;
        if let Some(obs) = self.obs.take() {
            obs.join().unwrap();
        }
    }
    pub(super) fn reopen_selecta(&self) {
        *self.desk.obs_control.lock() = Control::default();
    }
    pub(super) fn act(&self, v: Value) -> Value {
        self.desk.obs_control(&v).unwrap()
    }
    /// Typed into Selecta.
    pub(super) fn connect(&self, password: &str) -> Value {
        self.act(json!({"action":"connect","port":self.port,"password":password}))
    }
    /// Saved by OBS, in a made-up folder.
    pub(super) fn settings(&self, on: bool, password: &str) {
        let saved = json!({"server_enabled":on,"server_port":self.port,
                "server_password":password,"auth_required":true,"alerts_enabled":true});
        fs::write(self.file(), saved.to_string()).unwrap();
    }
    pub(super) fn file(&self) -> PathBuf {
        self.desk.root.join("obs-websocket.json")
    }
    /// What the window shows once the next try is due.
    pub(super) fn now(&self) -> Value {
        self.desk.obs_control.lock().retry = None;
        self.act(json!({"action":"watch"}))["obs"].clone()
    }
}
impl Drop for Evening {
    fn drop(&mut self) {
        self.world.lock().closed = true;
    }
}
/// The state, whether a typed password is in use, and whether all is well.
pub(super) fn seen(obs: &Value) -> (&str, bool, bool) {
    (
        obs["state"].as_str().unwrap_or_default(),
        obs["typed"] == true,
        obs["trouble"].is_null(),
    )
}

/// A Stage page in OBS, down to its sockets.
pub(super) struct Tab {
    base: url::Url,
    stop: Arc<std::sync::atomic::AtomicBool>,
    task: Option<std::thread::JoinHandle<()>>,
}
impl Tab {
    fn ask(base: &url::Url, path: &str) -> TcpStream {
        use std::io::Write;
        let host = format!("127.0.0.1:{}", base.port().unwrap());
        let mut socket = TcpStream::connect(&host).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_millis(500)))
            .unwrap();
        let path = format!("{}{path}", base.path());
        write!(socket, "GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
        socket
    }
    pub(super) fn open(base: &url::Url) -> Self {
        use std::io::Read;
        let mut events = Self::ask(base, "state?page=00000000000000aa&host=obs&live=orbit");
        let mut buf = [0; 65536];
        assert!(events.read(&mut buf).unwrap() > 0);
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let seen = stop.clone();
        Self {
            base: base.clone(),
            stop,
            task: Some(std::thread::spawn(move || {
                while !seen.load(Ordering::Acquire) && events.read(&mut buf).is_ok() {}
            })),
        }
    }
    pub(super) fn report(&self, rest: &str) {
        use std::io::Read;
        let mut reply = String::new();
        let path = format!("seen?page=00000000000000aa&picture=scene&take=1&{rest}");
        let mut socket = Self::ask(&self.base, &path);
        // Every other test may be running too.
        socket
            .set_read_timeout(Some(Duration::from_secs(20)))
            .unwrap();
        let _ = socket.read_to_string(&mut reply);
        assert!(reply.contains("204"), "{reply}");
    }
}
impl Drop for Tab {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        let _ = self.task.take().unwrap().join();
    }
}

impl World {
    pub(super) fn with_stage(base: &url::Url, ours: &str) -> Arc<Mutex<Self>> {
        Arc::new(Mutex::new(Self {
            sources: vec![
                ("orbit", ours.to_owned(), true),
                ("chat", "https://example.com/chat".into(), true),
                ("demo", format!("{base}?live=orbit&demo=1"), true),
            ],
            scenes: HashMap::from([
                ("stage", vec![json!({"sourceUuid":"orbit"})]),
                ("camera", vec![json!({"sourceUuid":"webcam"})]),
            ]),
            program: "stage",
            password: "demo",
            stream: json!({"outputActive":false}),
            ..World::default()
        }))
    }

    pub(super) fn hide_in_group(&mut self) {
        self.program = "outer";
        self.sources[0].2 = false;
        self.scenes.insert(
            "outer",
            vec![json!({"sourceUuid":"inner","sourceType":"OBS_SOURCE_TYPE_SCENE","isGroup":null})],
        );
        self.scenes.insert(
            "inner",
            vec![json!({"sourceUuid":"group","sourceType":"OBS_SOURCE_TYPE_SCENE","isGroup":true})],
        );
        self.scenes.insert(
            "group",
            vec![json!({"sourceUuid":"orbit","sourceType":"OBS_SOURCE_TYPE_INPUT"})],
        );
    }
}

/// Advance the status clock while the local sockets keep their real timeouts.
pub(super) fn polls<'a>(
    link: &'a stage::Link,
    base: &'a url::Url,
) -> impl FnMut(&mut Control, u16, u64, bool) -> visuals_status::Status + 'a {
    use visuals_status::{Judge, Status};
    let mut judge = Judge::default();
    // The rules run on a made-up clock, so waits cost nothing here.
    let mut now = Instant::now();
    move |control: &mut Control, port: u16, secs: u64, painting: bool| -> Status {
        let mut last = Status::default();
        for _ in 0..secs {
            now += Duration::from_secs(1);
            control.retry = None;
            // The clock of the bytes is real, and they stand still.
            control.watch.recent.clear();
            control.dial(|| Ok(Some(((port, Zeroizing::new("demo".into())), true))));
            let (stream, mut n) = control.numbers(Some(link.pages()), base.as_str());
            n.shows[1] = Some(1);
            if painting {
                n.pages.iter_mut().for_each(|p| p.painted = now);
            }
            last = judge.judge(&n, now, 0);
            let said = json!([stream, last]).to_string();
            assert!(
                !said.contains("http") && !said.contains(base.path()),
                "{said}"
            );
        }
        last
    }
}

pub(super) fn wait_for_pages_to_close(link: &stage::Link) {
    while !link.pages().0.is_empty() {
        std::thread::sleep(Duration::from_millis(10));
    }
}
