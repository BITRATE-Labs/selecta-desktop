//! One pair of real room sessions for the whole grant and revocation sequence.
use super::*;
use std::path::Path;
mod collaborate;

pub(super) struct Visit<'a> {
    root: &'a Path,
    owner: Arc<Desk>,
    guest: Arc<Desk>,
    invite: String,
    owner_room: Value,
    guest_room: Value,
    role: Value,
    device: String,
    id: Id,
    wav: Vec<u8>,
}

fn join(root: &Path, name: &str, invite: &str) -> Result<Arc<Desk>> {
    let desk = Desk::new(root.join(name), root.to_owned(), "sharing".into())?;
    enter(&desk, name, invite)?;
    Ok(desk)
}
fn tracks(root: &Path, owner: &Desk) -> Result<(Id, Vec<u8>)> {
    let path = root.join("signal.wav");
    let (entry, wav) = silence(&path)?;
    let id = entry.id;
    for n in 1..130 {
        let mut extra = entry.clone();
        extra.id = Id([n; 32]);
        extra.title = format!("Extra {n}");
        owner.lib.entries.write().insert(extra.id, extra);
    }
    owner.lib.entries.write().insert(id, entry);

    Ok((id, wav))
}
fn wait(
    owner: &Arc<Desk>,
    guest: &Arc<Desk>,
    what: &str,
    condition: &dyn Fn(&Value, &Value) -> bool,
) -> Result<(Value, Value)> {
    let start = Instant::now();
    loop {
        let a = poll(owner)?;
        let b = poll(guest)?;
        if condition(&a, &b) {
            return Ok((a, b));
        }
        ensure!(start.elapsed().as_secs() < 8, "Timed out at {what}");
        thread::sleep(Duration::from_millis(25))
    }
}

impl<'a> Visit<'a> {
    pub(super) fn open(root: &'a Path) -> Result<Self> {
        let owner = join(root, "Owner", &relay()?)?;
        let invite = owner.mode.lock().session()?.status.lock().invite.clone();
        let guest = join(root, "Guest", &invite)?;
        let (id, wav) = tracks(root, &owner)?;
        let (a, b) = wait(&owner, &guest, "proof", &|a, b| {
            a["people"][0]["device"].is_string() && b["people"][0]["device"].is_string()
        })?;
        Ok(Self {
            root,
            owner,
            guest,
            invite,
            owner_room: a["room"].clone(),
            guest_room: b["room"].clone(),
            role: b["people"][0]["role"].clone(),
            device: a["people"][0]["device"].as_str().unwrap().into(),
            id,
            wav,
        })
    }
    fn ask(&self, action: &str) -> Result<Value> {
        self.guest.dispatch(json!({"cmd":"sharing","action":action,"room":self.guest_room,"owner":self.role,"id":self.id,"key":wire_key("all"),"side":0}))
    }
    fn event(&self, op: &str) -> Result<Value> {
        let (_, r) = wait(&self.owner, &self.guest, op, &|_, b| {
            b["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["op"] == op)
        })?;
        Ok(r["events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["op"] == op)
            .unwrap()
            .clone())
    }
    fn save(&self, policy: &Policy) -> Result<Value> {
        self.save_choice(policy, false)
    }
    fn save_choice(&self, policy: &Policy, confirm: bool) -> Result<Value> {
        let settings = self
            .owner
            .dispatch(json!({"cmd":"sharing","action":"settings"}))?;
        self.owner.dispatch(json!({"cmd":"sharing","action":"save","policy":policy,"epoch":settings["settings"]["epoch"],"confirmDownloads":confirm}))
    }
    pub(super) fn temporary_grant(&self) -> Result<()> {
        self.ask("preview")?;
        self.event("refused")?;

        let toggle = |enabled: bool| {
            self.owner.dispatch(
            json!({"cmd":"sharing","action":"room_share","room":self.owner_room,"enabled":enabled}),
        )
        };
        assert_eq!(toggle(true)?["roomShare"], true);
        let share = self.event("index")?;
        assert_eq!(share["lists"][0]["dj"], true);
        assert_eq!(share["lists"][0]["download"], false);
        assert_eq!(share["lists"][0]["contribute"], false);
        self.guest.mode.lock().session()?.send_library(
            serde_json::from_value(self.role.clone())?,
            json!({"op":"refresh"}),
        )?;
        assert_eq!(self.event("index")?["lists"][0]["preview"], true);
        assert_eq!(toggle(false)?["roomShare"], false);
        assert!(self.event("index")?["lists"].as_array().unwrap().is_empty());
        self.ask("preview")?;
        self.event("refused")?;
        Ok(())
    }
    pub(super) fn trust_guest(&self) -> Result<Policy> {
        let mut grant = Policy::default();
        grant.friends.push(Friend {
            device: self.device.clone(),
            name: "Guest".into(),
            trusted: true,
        });
        self.save(&grant)?;
        assert!(!self.event("index")?["lists"].as_array().unwrap().is_empty());
        self.ask("fetch")?;
        let first = self.event("page")?;
        assert_eq!(first["more"], true);
        let second = self.event("page")?;
        assert_eq!(second["more"], false);
        let pages = [first, second];
        let rows = pages
            .iter()
            .flat_map(|p| p["tracks"].as_array().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(rows.len(), 130);
        assert!(rows.iter().all(|t| t.get("path").is_none()));
        assert!(rows.iter().any(|t| t["id"] == json!(self.id)));
        Ok(grant)
    }
    pub(super) fn ordered_playlists(&self) -> Result<()> {
        // A playlist's own order survives paging, a repeated track and an edit.
        let mut ids: Vec<Id> = (1..130).rev().map(|n| Id([n; 32])).collect();
        ids.insert(3, self.id);
        ids.push(self.id);
        for _ in 0..2 {
            ids.rotate_left(7);
            self.owner.data.lock().catalog.playlists = serde_json::from_value(
                json!([{"key":"mine-z","name":"Zebra","folder":[],"ids":ids},
                {"key":"mine-a","name":"Apple","folder":[],"ids":[]}]),
            )?;
            self.owner.generation.fetch_add(1, Ordering::Release);
            let index = self.event("index")?;
            assert_eq!(index["lists"][1]["title"], "Zebra");
            assert_eq!(index["lists"][2]["title"], "Apple");
            self.guest.dispatch(json!({"cmd":"sharing","action":"fetch","room":self.guest_room,"owner":self.role,"key":wire_key("mine-z")}))?;
            let pages = [self.event("page")?, self.event("page")?];
            let read: Vec<Id> = pages
                .iter()
                .flat_map(|p| p["tracks"].as_array().unwrap())
                .map(|t| serde_json::from_value(t["id"].clone()).unwrap())
                .collect();
            assert_eq!(read, ids);
        }
        Ok(())
    }
    fn check_download_review(&self, grant: &mut Policy) -> Result<()> {
        self.ask("download")?;
        self.event("refused")?;
        grant.rules[0].rights.download = true;
        assert_eq!(self.save(grant)?["reviewDownloads"], true);
        self.ask("download")?;
        self.event("refused")?;
        assert!(self.save_choice(grant, true)?["reviewDownloads"].is_null());
        self.event("index")?;
        self.ask("download")?;
        assert_eq!(
            fs::read(self.event("saved")?["path"].as_str().unwrap())?,
            self.wav
        );
        Ok(())
    }
    pub(super) fn listen_download_and_load(&self, grant: &mut Policy) -> Result<()> {
        self.ask("preview")?;
        assert_eq!(
            B64.decode(self.event("sound")?["data"].as_str().unwrap())?
                .len(),
            8000
        );
        self.check_download_review(grant)?;
        self.ask("load")?;
        wait(&self.owner, &self.guest, "loaded", &|_, _| {
            self.guest.mode.lock().session().unwrap().planned().decks[0].id == self.id
        })?;
        Ok(())
    }
    pub(super) fn owner_keeps_analysis(&self) -> Result<()> {
        // Nobody has analysed this one. Loading it gives everybody its BPM and
        // grid, and its owner keeps them.
        let song = crate::desk::catalog::tests::drums(&self.root.join("drums.wav"));
        self.owner.lib.entries.write().insert(song.id, song.clone());
        self.owner.generation.fetch_add(1, Ordering::Release);
        self.event("index")?;
        self.guest.dispatch(json!({"cmd":"sharing","action":"load","room":self.guest_room,"owner":self.role,"id":song.id,"side":1}))?;
        let board = |desk: &Arc<Desk>| desk.mode.lock().session().unwrap().planned();
        wait(&self.owner, &self.guest, "unanalysed track", &|_, _| {
            [&self.owner, &self.guest]
                .iter()
                .all(|d| board(d).decks[..2].iter().all(|d| d.ready()))
        })?;
        for desk in [&self.owner, &self.guest] {
            let b = board(desk);
            assert!((b.tempo(1).unwrap() - 174.).abs() < 0.02 && b.decks[1].has_grid == Some(true));
            assert_eq!(b.tempo(0), None, "one second of silence has no tempo");
        }
        // As the owner's window asks, once it knows that this DJ supplies the deck.
        let rev = board(&self.owner).decks[1].rev;
        wait(
            &self.owner,
            &self.guest,
            "the owner's measurement",
            &|_, _| {
                let ask = json!({"cmd":"analysis","side":1,"id":song.id,"rev":rev});
                !self.owner.dispatch(ask).unwrap().is_null()
            },
        )?;
        let kept = self.owner.lib.lookup(song.id)?;
        assert!(kept.has_grid && kept.marks.grid > 0.);
        assert_eq!(kept.marks, board(&self.guest).decks[1].marks);
        self.event("index")?;
        self.guest.dispatch(json!({"cmd":"sharing","action":"fetch","room":self.guest_room,"owner":self.role,"key":wire_key("all")}))?;
        let pages = [self.event("page")?, self.event("page")?];
        assert!(
            pages
                .iter()
                .flat_map(|p| p["tracks"].as_array().unwrap())
                .any(|t| t["id"] == json!(song.id) && t["has_grid"] == true)
        );
        Ok(())
    }
    pub(super) fn connect_unread(&self) -> Result<(Id, Value)> {
        // Linked tracks nobody has opened here. One is a copy of a private track,
        // which only its sound tells, and one is gone.
        let file = |name: &str| self.root.join(name);
        let write = |name: &str, level: u8, end: &[u8]| -> Result<Entry> {
            let mut bytes = self.wav.clone();
            bytes[44..].fill(level);
            bytes.extend(end);
            fs::write(file(name), bytes)?;
            scan(&file(name))
        };
        let unread = write("unread.wav", 1, b"")?;
        let secret = write("secret.wav", 2, b"")?;
        write("copy.wav", 2, b"LIST\x04\0\0\0INFO")?;
        self.owner
            .lib
            .entries
            .write()
            .insert(secret.id, secret.clone());
        lock(&self.owner, secret.id, true)?;
        let row = |name: &str| {
            json!({"fields":{"Location":file(name),"Name":name,"Artist":"Lake",
            "AverageBpm":"174","Tonality":"8A","TotalTime":"1"}})
        };
        fs::create_dir_all(self.owner.root.join("Imports"))?;
        let index = json!({"schema":1,"folders":0,"skipped_refs":0,"items":{
        "rb:1":row("unread.wav"),"rb:2":row("copy.wav"),"rb:3":row("gone.wav")},
        "lists":[{"key":"rk-list-1","name":"Dubs","folder":[],"ids":["rb:3","rb:2","rb:1"]}]});
        fs::write(
            self.owner.root.join("Imports/master.db"),
            serde_json::to_vec(&index)?,
        )?;
        self.owner
            .dispatch(json!({"cmd":"xml","method":"connect"}))?;
        let seen = self.event("index")?;
        let dubs = seen["lists"].as_array().unwrap().iter();
        assert!(dubs.clone().any(|l| l["title"] == "Dubs"));
        self.guest.dispatch(json!({"cmd":"sharing","action":"fetch","room":self.guest_room,"owner":self.role,"key":wire_key("rk-list-1")}))?;
        let page = self.event("page")?;
        let rows = page["tracks"].as_array().unwrap();
        let titles: Vec<_> = rows.iter().map(|t| &t["title"]).collect();
        assert_eq!(titles, ["copy.wav", "unread.wav"]);
        assert_eq!(rows[1]["marks"]["bpm"], 174.);
        assert_ne!(rows[1]["id"], json!(unread.id));
        Ok((unread.id, page))
    }
    fn ask_for(&self, action: &str, row: &Value, side: usize) -> Result<Value> {
        self.guest.dispatch(json!({"cmd":"sharing","action":action,"room":self.guest_room,"owner":self.role,"id":row["id"],"side":side}))
    }

    pub(super) fn unread_load(&self, unread: Id, page: &Value) -> Result<()> {
        let rows = page["tracks"].as_array().unwrap();
        let file = |name: &str| self.root.join(name);

        // Refused while its drive is away. Listening to it later loads no deck.
        fs::rename(file("unread.wav"), file("away.wav"))?;
        self.ask_for("load", &rows[1], 3)?;
        self.event("refused")?;
        fs::rename(file("away.wav"), file("unread.wav"))?;
        self.ask_for("preview", &rows[1], 0)?;
        self.event("sound")?;
        self.ask_for("load", &rows[1], 1)?;
        wait(&self.owner, &self.guest, "read, then loaded", &|_, _| {
            self.guest.mode.lock().session().unwrap().planned().decks[1].id == unread
        })?;
        Ok(())
    }
    pub(super) fn unread_identity(&self, unread: Id, page: &Value) -> Result<()> {
        let rows = page["tracks"].as_array().unwrap();
        let file = |name: &str| self.root.join(name);

        // The row a friend still sees keeps working.
        self.ask_for("preview", &rows[1], 0)?;
        self.event("sound")?;
        self.ask_for("download", &rows[1], 0)?;
        let saved = self.event("saved")?;
        assert_eq!(scan(saved["path"].as_str().unwrap().as_ref())?.id, unread);
        self.ask_for("load", &rows[0], 2)?;
        self.event("refused")?;
        let refused = scan(&file("copy.wav"))?.id;
        assert!(self.owner.data.lock().catalog.protected(refused));
        let decks = self.guest.mode.lock().session()?.planned().decks;
        assert_eq!([decks[2].id, decks[3].id], [Id::default(); 2]);
        Ok(())
    }
    pub(super) fn outsider_cannot_borrow_grant(&self) -> Result<Arc<Desk>> {
        // A second DJ without a grant is not the trusted device.
        let outsider = join(self.root, "Other", &self.invite)?;
        let start = Instant::now();
        loop {
            let r = poll(&outsider)?;
            let a = poll(&self.owner)?;
            poll(&self.guest)?;
            assert!(
                r["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|e| e["op"] != "index" || e["lists"].as_array().unwrap().is_empty())
            );
            if a["people"].as_array().is_some_and(|people| {
                people.len() == 2 && people.iter().all(|p| p["device"].is_string())
            }) {
                break;
            }
            ensure!(start.elapsed().as_secs() < 10, "Third DJ unavailable");
            thread::sleep(Duration::from_millis(25));
        }
        let outsider_room = outsider.mode.lock().session()?.library_generation();
        outsider.dispatch(
        json!({"cmd":"sharing","action":"preview","owner":self.role,"room":outsider_room,"id":self.id}),
    )?;
        wait(&self.owner, &self.guest, "third DJ denied", &|_, _| {
            poll(&outsider).unwrap()["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["op"] == "refused")
        })?;
        Ok(outsider)
    }
    pub(super) fn revoke(&self) -> Result<()> {
        self.save(&Policy::default())?;
        assert!(self.event("index")?["lists"].as_array().unwrap().is_empty());
        self.ask("preview")?;
        self.event("refused")?;
        Ok(())
    }
}
