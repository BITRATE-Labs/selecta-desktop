//! External pages and account changes.
use super::*;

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
        ensure!(
            side < DECKS && self.mode.lock().session()?.status.lock().role == Actor::Solo,
            "Friend playback is for solo decks"
        );
        let (ext, bytes) = self.services.friend_audio(&v["args"])?;
        let name = format!("Friend.{ext}");
        let mut row = scan_bytes(std::path::Path::new(&name), bytes.clone())?;
        let clip = decode_bytes(&row, bytes, &|| true)?;
        clip.find_loudness(None);
        if let Some(marks) = self.lib.measure(&clip).and_then(|m| m.grid_on(&row)) {
            row.marks = marks;
            row.has_grid = true;
        }
        ensure!(
            self.mode.lock().session()?.status.lock().role == Actor::Solo,
            "A room has opened. Choose the track again later."
        );
        let id = Id(rand::random());
        Ok(json!(self.lib.offer_borrowed(side, row, clip, id)?))
    }

    fn selecta_action(self: &Arc<Self>, v: &Value) -> Result<Value> {
        match v["op"].as_str() {
            Some("friend_track_share") => {
                self.check_track_share(v)?;
                self.services.handle("selecta", v)
            }
            Some("friend_vault_refresh") => {
                self.check_friend_page(v)?;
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
