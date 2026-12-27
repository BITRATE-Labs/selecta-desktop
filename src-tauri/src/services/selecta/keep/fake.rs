//! A stand-in for the vault on this computer, as strict as the website: it
//! refuses unknown fields, checks the object it stored and never sees a
//! plaintext. It is reached through the app's own network code.
use super::*;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
};

/// Each member's key names them.
fn key(member: &str) -> String {
    format!("sk_{member:V>40}")
}
#[derive(Default)]
pub(crate) struct Held {
    pub objects: HashMap<String, Vec<u8>>,
    pub entries: Vec<Value>,
    sessions: HashMap<String, Value>,
    /// Every request: path, bearer and JSON body.
    pub log: Vec<(String, String, Value)>,
    count: usize,
    /// Keep the next commit, and hang up without saying so.
    pub mute_commit: bool,
    /// Refuse the next commit as damaged.
    pub refuse_commit: bool,
    /// Hang up during the next file, either way, after this many bytes.
    pub cut: Option<usize>,
    pub no_ranges: bool,
    /// Milliseconds for each 64 KiB sent or received.
    pub slow: u64,
    /// Hang up on every request, as a lost connection does.
    pub down: bool,
    pub detail: Value,
    /// Vault folders this member has shared on the website.
    pub shared: Vec<&'static str>,
}
pub(crate) struct Fake {
    pub held: Mutex<Held>,
    base: Url,
}
fn hash(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}
const OWNER: &str = "me";
fn secret(file_sha: &str) -> String {
    hash(format!("deployment {file_sha}").as_bytes())
}
type Reply = (u32, Vec<u8>);
fn json(v: Value) -> Reply {
    (200, v.to_string().into_bytes())
}
fn refusal(status: u32, code: &str) -> Reply {
    (
        status,
        json!({"error":"No.","code":code}).to_string().into_bytes(),
    )
}
fn fields(v: &Value) -> Vec<String> {
    let mut keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
    keys.sort();
    keys
}

impl Held {
    fn name(&mut self, kind: &str) -> String {
        self.count += 1;
        format!("{kind}{}", self.count)
    }
    fn private(&mut self, base: &Url, body: &Value) -> Option<Reply> {
        let session = body["sessionId"].as_str().unwrap_or_default().to_owned();
        Some(match body["operation"].as_str()? {
            "ensureFolder" => json(json!(if body["name"] == "Selecta" {
                "folder-own"
            } else {
                "folder-private"
            })),
            "start" => return self.start_upload(base, body),
            "attach" => {
                let stored = body["stored"].as_str()?;
                assert!(self.objects.contains_key(stored));
                self.sessions.get_mut(&session)?["stored"] = json!(stored);
                json(json!({"ok":true}))
            }
            "commit" => return self.commit_upload(base, body, &session),
            "discard" => {
                let s = self.sessions.get(&session)?;
                if !s["entry"].is_null() {
                    return Some(refusal(409, "alreadyCommitted"));
                }
                if let Some(stored) = s["stored"].as_str() {
                    self.objects.remove(stored);
                }
                json(Value::Null)
            }
            _ => return None,
        })
    }
    fn start_upload(&mut self, base: &Url, body: &Value) -> Option<Reply> {
        const FACTS: [&str; 9] = [
            "audioDomain",
            "audioSha",
            "bitDepth",
            "bitrateKbps",
            "channels",
            "durationMs",
            "fileSha",
            "format",
            "sampleRate",
        ];
        let folder = body["folderId"].as_str()?;
        if !["folder-own", "folder-private"].contains(&folder)
            || !fields(&body["track"])
                .iter()
                .all(|k| FACTS.contains(&k.as_str()))
        {
            return Some(refusal(400, "invalid"));
        }
        if self.shared.contains(&folder) {
            return Some(refusal(400, "folderShared"));
        }
        let key = self.name("session");
        let sha = body["track"]["fileSha"].as_str()?.to_owned();
        self.sessions
            .insert(key.clone(), json!({"fileSha":sha,"folder":folder}));
        Some(json(json!({
            "sessionId":key,"blobSecret":secret(&sha),"keyVersion":1,"fileSha":sha,
            "chunkSizeBytes":vault::CHUNK,
            "uploadUrl":base.join("api/storage/upload?token=t").unwrap(),
        })))
    }
    fn commit_upload(&mut self, base: &Url, body: &Value, session: &str) -> Option<Reply> {
        assert_eq!(
            fields(body),
            [
                "chunkSizeBytes",
                "chunkTags",
                "ciphertextSha",
                "filename",
                "operation",
                "sessionId"
            ]
        );
        let s = self.sessions.get(session)?.clone();
        if let Some(entry) = s["entry"].as_str() {
            return Some(json(json!({"ok":true,"entryId":entry})));
        }
        let stored = s["stored"].as_str()?;
        if self.shared.iter().any(|f| s["folder"] == *f) {
            self.objects.remove(stored);
            return Some(refusal(400, "folderShared"));
        }
        let object = &self.objects[stored];
        if std::mem::take(&mut self.refuse_commit) || body["ciphertextSha"] != hash(object) {
            self.objects.remove(stored);
            return Some(json(json!({"ok":false,"reason":"digestMismatch"})));
        }
        assert_eq!(
            body["chunkTags"].as_array()?.len(),
            object.len().div_ceil(vault::CHUNK)
        );
        let size = object.len();
        let entry = self.name("entry");
        self.sessions.get_mut(session)?["entry"] = json!(entry);
        self.entries.push(json!({
            "entryId":entry,"filename":body["filename"],"uploadedAt":1,
            "sizeBytes":size,"fileSha":s["fileSha"],"fileId":format!("file-{entry}"),
            "folder":s["folder"],
            "grant":{
                "url":base.join(&format!("api/storage/{stored}?sig=s")).unwrap(),
                "filename":body["filename"],"fileSha":s["fileSha"],"keyVersion":1,
                "blobSecret":secret(s["fileSha"].as_str()?),"sizeBytes":size,
                "chunkSizeBytes":vault::CHUNK,"chunkTags":body["chunkTags"],
                "ciphertextSha":body["ciphertextSha"],
            },
        }));
        Some(json(json!({"ok":true,"entryId":entry})))
    }
    fn answer(&mut self, _who: &str, base: &Url, path: &str, body: &Value) -> Reply {
        match path {
            "/api/vault/private" => self
                .private(base, body)
                .unwrap_or_else(|| refusal(400, "invalid")),
            // One folder or entry on each page, so a listing has to follow the
            // cursors.
            "/api/vault/list" if body["folderId"].is_null() => {
                let folders = [
                    json!({"folderId":"folder-own","name":"Selecta","owner":null}),
                    json!({"folderId":"folder-ana","name":"Edits","owner":"Ana"}),
                    json!({"folderId":"folder-private","name":"Selecta private","owner":null}),
                ];
                let made = self.entries.iter().any(|e| e["folder"] == "folder-private");
                let last = if made { 2 } else { 1 };
                let at = body["folderCursor"]
                    .as_str()
                    .map_or(0, |c| c.parse().unwrap());
                json(json!({
                    "folders":[folders[at]],"entries":[],"incomplete":false,
                    "nextFolderCursor":if at < last {json!((at + 1).to_string())} else {Value::Null},
                    "nextEntryCursor":null,
                }))
            }
            "/api/vault/list" => {
                let at = body["entryCursor"]
                    .as_str()
                    .map_or(0, |c| c.parse::<usize>().unwrap());
                let within = |e: &&Value| {
                    let own = e["folder"].as_str().unwrap_or("folder-own");
                    let ana = "folder-ana";
                    body["folderId"] == if e["owner"].is_null() { own } else { ana }
                };
                let mut rows = self
                    .entries
                    .iter()
                    .filter(within)
                    .skip(at)
                    .cloned()
                    .map(|mut e| {
                        let row = e.as_object_mut().unwrap();
                        row.retain(|k, _| k != "grant" && k != "folder");
                        e
                    });
                let row = rows.next();
                let more = rows.next().is_some();
                json(json!({
                    "folders":[],"entries":Vec::from_iter(row),"incomplete":false,
                    "nextFolderCursor":null,
                    "nextEntryCursor":if more {json!((at + 1).to_string())} else {Value::Null},
                }))
            }
            "/api/vault/download" => self
                .entries
                .iter()
                .find(|e| e["entryId"] == body["entryId"])
                .map_or_else(|| refusal(404, "unavailable"), |e| json(e["grant"].clone())),
            "/api/tracks" => {
                // The same bytes are the same file, however often they come.
                let tracks = body["tracks"].as_array().unwrap().iter();
                let files: Vec<_> = tracks
                    .map(|t| format!("file-{}", t["fileSha"].as_str().unwrap()))
                    .collect();
                json(json!({"fileIds":files}))
            }
            "/api/track" if !self.detail.is_null() => json(self.detail.clone()),
            _ => (404, b"No matching routes found".to_vec()),
        }
    }
}
/// An app that reaches the website and its storage at one local address.
pub(crate) fn signed_out(base: &Url) -> Services {
    let mut selecta = Session::new(false, None);
    selecta.site = Arc::new(Site {
        web: base.clone(),
        api: base.clone(),
        cloud: base.to_string().trim_end_matches('/').into(),
        transport: crate::https::member,
        upload: crate::https::upload,
        fetch: crate::https::resume,
    });
    Services {
        mode: Mode::Online,
        selecta,
    }
}
impl Services {
    /// The page a sign-in opens in the browser.
    pub(crate) fn sign_in_page(&self) -> Url {
        let state = self.selecta.state.lock();
        state.pending.as_ref().unwrap().page.clone()
    }
}
impl Fake {
    pub fn start() -> Arc<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let fake = Arc::new(Self {
            held: Mutex::default(),
            base,
        });
        let server = fake.clone();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let server = server.clone();
                // The app may hang up at any point.
                thread::spawn(move || server.serve(stream));
            }
        });
        fake
    }
    pub fn services(&self) -> Services {
        self.member(OWNER)
    }
    /// A signed-in member of this stand-in.
    pub fn member(&self, who: &str) -> Services {
        let app = signed_out(&self.base);
        let info = json!({
            "memberId":who,"canContribute":true,
            "scopes":["vault:read","vault:write","library:read"],
        });
        let client = Client::read(Zeroizing::new(key(who)), &info).unwrap();
        app.selecta.state.lock().connection = Some(Arc::new(Connection::Member(client)));
        app
    }
    fn headers(reader: &mut impl BufRead) -> std::io::Result<(String, String, usize, usize)> {
        let mut first = String::new();
        reader.read_line(&mut first)?;
        let (mut bearer, mut length, mut from) = (String::new(), 0, 0);
        loop {
            let mut line = String::new();
            reader.read_line(&mut line)?;
            let Some((name, value)) = line.trim().split_once(": ") else {
                break;
            };
            match name.to_lowercase().as_str() {
                "authorization" => bearer = value.trim_start_matches("Bearer ").into(),
                "content-length" => length = value.parse().unwrap(),
                "range" => {
                    from = value
                        .trim_start_matches("bytes=")
                        .trim_end_matches('-')
                        .parse()
                        .unwrap();
                }
                _ => {}
            }
        }
        let path = first
            .split([' ', '?'])
            .nth(1)
            .unwrap_or_default()
            .to_owned();
        Ok((path, bearer, length, from))
    }
    fn reply(
        &self,
        path: String,
        bearer: String,
        from: usize,
        body: Vec<u8>,
    ) -> Option<(u32, Vec<u8>, Option<usize>)> {
        let mut held = self.held.lock();
        let json_body = serde_json::from_slice(&body).unwrap_or_default();
        held.log.push((path.clone(), bearer.clone(), json_body));
        if held.down {
            return None;
        }
        Some(if let Some(object) = path.strip_prefix("/api/storage/") {
            assert_eq!(bearer, "", "the member key must not go to storage");
            if object == "upload" {
                let key = held.name("object");
                held.objects.insert(key.clone(), body);
                let (status, reply) = json(json!({"storageId":key}));
                (status, reply, None)
            } else {
                let bytes = held.objects[object].clone();
                let cut = held.cut.take();
                if from > 0 && !held.no_ranges {
                    (206, bytes[from..].to_vec(), cut)
                } else {
                    (200, bytes, cut)
                }
            }
        } else {
            let who = bearer.trim_start_matches("sk_").trim_start_matches('V');
            assert_eq!(bearer, key(who));
            let body = serde_json::from_slice(&body).unwrap_or_default();
            let (status, reply) = held.answer(who, &self.base, &path, &body);
            if body["operation"] == "commit" && std::mem::take(&mut held.mute_commit) {
                return None;
            }
            (status, reply, None)
        })
    }
    fn serve(&self, mut stream: TcpStream) -> std::io::Result<()> {
        let mut reader = BufReader::new(stream.try_clone()?);
        let (path, bearer, length, from) = Self::headers(&mut reader)?;
        let slow = Duration::from_millis(self.held.lock().slow);
        if path == "/api/storage/upload"
            && let Some(cut) = self.held.lock().cut.take()
        {
            return reader.read_exact(&mut vec![0; cut]);
        }
        let mut body = vec![0; length];
        for part in body.chunks_mut(65536) {
            reader.read_exact(part)?;
            if path.starts_with("/api/storage/") {
                thread::sleep(slow);
            }
        }
        let Some((status, reply, cut)) = self.reply(path.clone(), bearer, from, body) else {
            return Ok(());
        };
        write!(
            stream,
            "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            reply.len()
        )?;
        let reply = &reply[..cut.unwrap_or(reply.len())];
        for part in reply.chunks(65536) {
            stream.write_all(part)?;
            if path.starts_with("/api/storage/") {
                thread::sleep(slow);
            }
        }
        Ok(())
    }
}
/// A 48 kHz stereo WAV of `seconds` with no tags. `seed` makes it its own edit.
pub(crate) fn song(path: &Path, seconds: u32, seed: u32) {
    let size = seconds * 48000 * 4;
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + size).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x02\0\x80\xbb\0\0\0\xee\x02\0\x04\0\x10\0data");
    wav.extend(size.to_le_bytes());
    let mut n = seed;
    wav.extend((0..size / 2).flat_map(|_| {
        n = n.wrapping_mul(1664525).wrapping_add(1013904223);
        ((n >> 20) as i16).to_le_bytes()
    }));
    fs::write(path, wav).unwrap();
}
