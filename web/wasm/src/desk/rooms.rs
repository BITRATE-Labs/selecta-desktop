//! Room admission, preview permission, session commands and socket actions.
use super::*;

impl Desk {
    pub(super) fn connection(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        let core = &self.core;
        Ok(match cmd {
            "join" => {
                self.join(v)?;
                Value::Null
            }
            "admitted" => self.admitted(field(v, "attempt")?)?,
            "cancel_room" => {
                let attempt = Some(field(v, "attempt")?);
                if self.joining == attempt
                    || (v["preview"] == true && self.preview_attempt == attempt)
                {
                    self.leave();
                }
                Value::Null
            }
            "offline" => {
                {
                    let mode = core.mode.lock();
                    if v["endShared"] == true {
                        let s = mode.session()?;
                        ensure!(s.status.lock().role != Actor::Solo, "No shared set");
                    } else {
                        mode.replaceable()?;
                    }
                }
                self.leave();
                Value::Null
            }
            _ => bail!(LATER),
        })
    }

    pub(super) fn room_command(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        Ok(match cmd {
            "preview" | "manage" | "lead" | "react" | "annotate" => {
                return self.room_action(cmd, v);
            }
            "sharing" => {
                let matched = self.core.preferences.get().match_loudness;
                self.sharing
                    .request(self.core.mode.lock().session()?, v, matched)?
            }
            "pointer" => {
                if let Ok(point) = field(v, "point") {
                    self.session(|s| s.pointer(point))?;
                }
                Value::Null
            }
            "public_rooms" => return Self::public_rooms(v),
            "privacy" => return self.privacy(v),
            "previews" => return self.previews(v),
            _ => bail!(LATER),
        })
    }

    fn room_action(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        let core = &self.core;
        // A tab never takes the clock: no listening socket, and
        // closing it would end the room for everyone.
        if cmd == "lead" && matches!(v["change"]["action"].as_str(), Some("accept" | "host_here")) {
            bail!(HOSTING)
        }
        let shelf = self.shelf.lock();
        self.session(|s| session::request(s, cmd, v, |id| shelf.automatic(&core.lib, id)))??;
        Ok(Value::Null)
    }

    fn unlock_tracks(&mut self, v: &Value) -> Result<Value> {
        let core = &self.core;
        let mut shelf = self.shelf.lock();
        let key = v["key"].as_str().context("Choose a playlist")?;
        let list = shelf
            .playlists
            .iter()
            .find(|l| l.key == key)
            .context("Playlist no longer available")?;
        let ids = selecta_desk::catalog::confirmed_unlock(v, list.ids.iter().cloned())?;
        let locked = shelf.hidden(&core.lib);
        for id in &ids {
            ensure!(
                locked.contains(id),
                "Track locks changed. Review the playlist again."
            );
            core.lib.lookup(*id)?;
        }
        for id in &ids {
            shelf.private.remove(id);
            shelf.unlocked.insert(*id);
        }
        drop(shelf);
        for id in ids {
            self.displayed.changed(id);
        }
        self.changed();
        self.clear_previews();
        Ok(Value::Null)
    }

    fn privacy(&mut self, v: &Value) -> Result<Value> {
        if v.get("action").is_some() || v.get("ids").is_some() {
            return self.unlock_tracks(v);
        }
        let core = &self.core;
        let id: Id = field(v, "id").context("Playlists are not in the browser yet")?;
        core.lib.lookup(id)?;
        let private: bool = field(v, "private")?;
        let mut shelf = self.shelf.lock();
        if private {
            shelf.private.insert(id);
            shelf.unlocked.remove(&id);
        } else {
            shelf.private.remove(&id);
            if shelf.protected(&core.lib, id) {
                shelf.unlocked.insert(id);
            }
        }
        drop(shelf);
        self.row_changed(id);
        self.clear_previews();
        Ok(Value::Null)
    }

    fn previews(&mut self, v: &Value) -> Result<Value> {
        let core = &self.core;
        let off = !field::<bool>(v, "enabled")?;
        if std::mem::replace(&mut self.shelf.lock().previews_off, off) != off {
            core.preferences.touched("previews");
        }
        self.changed();
        self.clear_previews();
        Ok(Value::Null)
    }

    // The page fetched the relay's list; the room crate says which
    // this build can join, as the desktop does.

    fn public_rooms(v: &Value) -> Result<Value> {
        let rooms: Vec<PublicRoom> = field(v, "rooms")?;
        let code: Option<String> = serde_json::from_value(v["code"].clone())?;
        let rooms = PublicRoom::checked(rooms, code.as_deref())?;
        let rooms: Vec<Value> = rooms
            .iter()
            .map(|r| {
                let mut x = json!(r);
                x["invite"] = json!(r.invite());
                x["problem"] = json!(r.problem());
                x
            })
            .collect();
        Ok(json!(rooms))
    }
    /// Join a room by code, from the public list, or as a listener the host
    /// accepted (`promoted/…`). The room session starts at once; the page
    /// opens its sockets and asks `admitted` until the clock welcomes it.
    pub(super) fn join(&mut self, v: &Value) -> Result<()> {
        let invite: String = field(v, "invite")?;
        let invite = invite.trim();
        ensure!(
            !invite.contains('/')
                || invite.starts_with("listen/")
                || invite.starts_with("promoted/"),
            "Ask for a room code from the latest version of Selecta."
        );
        {
            let mode = self.core.mode.lock();
            mode.room_switch(v)?;
            ensure!(
                mode.session()?.status.lock().role == Actor::Solo,
                "Leave the current room first"
            );
        }
        let s = Session::polled_room(
            self.core.lib.clone(),
            invite,
            v["name"].as_str().unwrap_or(""),
        )?;
        session::previews(&s, !self.shelf.lock().previews_off);
        s.live.lock().on_air = Some(self.play_tx.clone());
        // Device frames count on from the page's first quantum, so a check
        // can tell when each mixer second reached the speakers.
        self.output = Device::new(RATE);
        self.output.frame = self.device;
        let mut mode = self.core.mode.lock();
        self.core.enter(&mut mode, s);
        drop(mode);
        self.joining = Some(field(v, "attempt").unwrap_or(1));
        self.preview_attempt = self.joining.filter(|_| v["preview"] == true);
        Ok(())
    }

    pub(super) fn admitted(&mut self, attempt: u64) -> Result<Value> {
        ensure!(self.joining == Some(attempt), "Cancelled");
        match self.session(session::admitted)? {
            Ok(true) => {
                self.joining = None;
                Ok(json!(true))
            }
            Ok(false) => Ok(json!(false)),
            Err(e) => {
                self.leave();
                Err(e)
            }
        }
    }

    /// Leave a room (its goodbye and closes wait in `outbox`) for practice.
    pub(super) fn leave(&mut self) {
        let mut mode = self.core.mode.lock();
        if let Ok(s) = mode.session()
            && let Some(mut room) = s.net()
        {
            room.leave();
            while let Some(a) = room.action() {
                self.outbox.push_back(a);
            }
        }
        let offline = self.core.preferences.get().offline();
        let solo = Session::polled(self.core.lib.clone(), offline, Faults::default());
        solo.live.lock().on_air = Some(self.play_tx.clone());
        self.core.enter(&mut mode, solo);
        self.joining = None;
        self.preview_attempt = None;
    }

    pub(super) fn clear_previews(&self) {
        let enabled = !self.shelf.lock().previews_off;
        let _ = self.session(|s| session::clear_previews(s, enabled));
    }

    /// One frame from a room socket of pair `conn`.
    pub fn net_receive(&mut self, conn: u32, lane: usize, data: &[u8], now: f64) {
        let _ = self.session(|s| s.net().map(|mut r| r.receive(conn, lane, data, now)));
    }
    /// That pair's socket closed with this code.
    pub fn net_closed(&mut self, conn: u32, code: u16) {
        let _ = self.session(|s| s.net().map(|mut r| r.closed(conn, code)));
    }
    /// The page has time to spare for the room's exact mix.
    pub fn catch_up(&mut self) {
        let _ = self.session(|s| s.net().map(|mut r| r.catch_up()));
    }
    /// The next thing the room asks of the page's sockets.
    pub fn net_action(&mut self) -> Option<Action> {
        self.outbox.pop_front().or_else(|| {
            self.session(|s| s.net().and_then(|mut r| r.action()))
                .ok()
                .flatten()
        })
    }
}
