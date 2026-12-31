//! External pages and account changes.
use super::*;

/// The same checks as a file from a folder. An exact file has to be that file.
fn open_borrowed(path: &std::path::Path, exact: &Value) -> Result<(Entry, Arc<Clip>)> {
    let row = scan(path).context("Selecta could not read this track")?;
    ensure!(
        exact.is_null() || *exact == json!(row.id),
        "The shared track changed. Choose it again."
    );
    let clip = selecta_engine::decode_deck(&row, &|| true)?;
    Ok((row, clip))
}

impl Desk {
    pub(super) fn launch_friends(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let link = crate::https::friend_link(v["action"].as_str(), v["code"].as_str())?;
        crate::https::open_in_browser(&link)?;
        Ok(Value::Null)
    }

    pub(super) fn open_privacy(self: &Arc<Self>) -> Result<Value> {
        crate::https::open_in_browser(&url::Url::parse(
            "https://github.com/BITRATE-Labs/selecta-desktop/blob/main/docs/Privacy.md",
        )?)?;
        Ok(Value::Null)
    }

    pub(super) fn open_repository(&self) -> Result<Value> {
        if self.qa.is_empty() {
            crate::https::open_in_browser(&url::Url::parse(
                "https://github.com/BITRATE-Labs/selecta-desktop",
            )?)?;
        }
        Ok(Value::Null)
    }

    pub(super) fn open_upload(self: &Arc<Self>) -> Result<Value> {
        if self.qa.is_empty() {
            crate::https::open_in_browser(&url::Url::parse(crate::https::SOUNDCLOUD_UPLOAD)?)?;
        }
        Ok(Value::Null)
    }

    pub(super) fn connect_soundcloud(self: &Arc<Self>) -> Result<Value> {
        ensure!(
            self.qa.is_empty(),
            "Connect to SoundCloud outside the test session."
        );
        crate::soundcloud::connect()?;
        Ok(Value::Null)
    }

    pub(super) fn search_soundcloud(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let id: String = field(v, "id")?;
        ensure!(
            id.starts_with("ref:soundcloud:"),
            "Choose a SoundCloud track"
        );
        let query = {
            let data = self.data.lock();
            let label = data.catalog.reference_search(&id)?;
            ensure!(!label.trim().is_empty(), "No track name available");
            label
        };
        let mut url = url::Url::parse("https://soundcloud.com/search/sounds")?;
        url.query_pairs_mut().append_pair("q", &query);
        if self.qa.is_empty() {
            crate::https::open_in_browser(&url)?;
        }
        Ok(Value::Null)
    }

    pub(super) fn sign_in(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        let _idle = self
            .account_work
            .try_write()
            .context("The last account request is finishing. Try again.")?;
        if v["op"] == "sign_in" && !self.services.selecta_ready() {
            self.leave_vault();
        }
        self.services.handle(cmd, v)
    }

    fn borrow_track(&self, v: &Value) -> Result<Value> {
        let side = field::<usize>(v, "side")?;
        ensure!(side < DECKS, "Unknown deck");
        let file = self.services.friend_audio(&v["args"])?;
        self.hold_borrowed(side, file.path(), v)
    }

    /// From here on it loads like a track of this desk, alone or in a room.
    pub(in crate::desk) fn hold_borrowed(
        &self,
        side: usize,
        path: &std::path::Path,
        v: &Value,
    ) -> Result<Value> {
        // The file can lack tags, and the room sees the names on this DJ's row.
        let (title, artist): (String, String) = (field(v, "title")?, field(v, "artist")?);
        let (mut row, clip) = open_borrowed(path, &v["args"]["reference"]["fileSha"])?;
        clip.find_loudness(None);
        if let Some(marks) = self.lib.measure(&clip).and_then(|m| m.grid_on(&row)) {
            row.marks = marks;
            row.has_grid = true;
        }
        (row.title, row.artist) = (title, artist);
        let id = Id(rand::random());
        Ok(json!(self.lib.offer_borrowed(side, row, clip, id)?))
    }

    /// A lock can land between the window building a page and sending it.
    fn check_open_tracks(&self, v: &Value) -> Result<()> {
        let rows = v["args"]["tracks"]
            .as_array()
            .context("Check your Vault again.")?;
        let (mut here, mut listed) = (vec![], vec![]);
        for row in rows {
            let id: Id = field(row, "fileSha")?;
            if self.lib.entries.read().contains_key(&id) {
                here.push(row.clone());
            } else {
                listed.push(id);
            }
        }
        let locked = {
            let data = self.data.lock();
            listed.iter().any(|&id| data.catalog.protected(id))
        };
        ensure!(!locked, "Track access changed. Check your Vault again.");
        self.check_friend_page(&json!({"member":v["member"],"args":{"tracks":here}}))
    }

    fn selecta_action(self: &Arc<Self>, v: &Value) -> Result<Value> {
        match v["op"].as_str() {
            Some("friend_track_share") => {
                self.check_track_share(v)?;
                self.services.handle("selecta", v)
            }
            Some("friend_vault_tracks") => {
                self.check_open_tracks(v)?;
                self.services.handle("selecta", v)
            }
            Some("friend_vault_play") => self.borrow_track(v),
            Some("friend_vault_discard") => {
                self.lib.discard_borrowed(field(v, "id")?);
                Ok(Value::Null)
            }
            _ => self.services.handle("selecta", v),
        }
    }

    pub(super) fn account_action(self: &Arc<Self>, cmd: &str, v: &Value) -> Result<Value> {
        let _working = self.account_work.read();
        if let Some(owner) = v["member"].as_str() {
            ensure!(
                self.services.selecta_member().as_deref() == Some(owner),
                "The Selecta account changed. Try again."
            );
        }
        let result = match cmd {
            "selecta" => self.selecta_action(v),
            "selecta_apply" => self.apply_selecta(v),
            "selecta_send" => self.send_selecta(v),
            "selecta_download" => self.get_group_file(v),
            "selecta_vault" => self.vault_request(v),
            _ => self.services.handle(cmd, v),
        };
        if !self.services.selecta_ready() && (result.is_err() || cmd == "selecta_vault") {
            self.leave_vault();
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn aiff(frames: u32) -> Vec<u8> {
        let mut sound = vec![0; 8];
        for i in 0..frames {
            let sample = ((i % 100) as i16 - 50) * 200;
            sound.extend(sample.to_be_bytes().repeat(2));
        }
        let mut form = [2u16.to_be_bytes().to_vec(), frames.to_be_bytes().to_vec()].concat();
        form.extend(16u16.to_be_bytes());
        form.extend([0x40, 0x0E, 0xAC, 0x44, 0, 0, 0, 0, 0, 0]);
        let chunk =
            |name: &[u8], body: &[u8]| [name, &(body.len() as u32).to_be_bytes(), body].concat();
        let body = [
            b"AIFF".to_vec(),
            chunk(b"COMM", &form),
            chunk(b"SSND", &sound),
        ]
        .concat();
        chunk(b"FORM", &body)
    }

    #[test]
    fn a_friends_aiff_plays_and_another_file_in_its_place_does_not() -> Result<()> {
        let folder = tempfile::tempdir()?;
        let path = folder.path().join("track.aiff");
        std::fs::write(&path, aiff(44100))?;
        let (row, clip) = open_borrowed(&path, &Value::Null)?;
        assert_eq!(row.id, clip.id);
        assert!(
            (47_900..48_100).contains(&clip.data.len()),
            "{}",
            clip.data.len()
        );
        open_borrowed(&path, &json!(row.id))?;
        assert!(open_borrowed(&path, &json!("0".repeat(64))).is_err());
        Ok(())
    }
}
