//! Visuals, headsets and playlist file operations.
use super::*;

impl Desk {
    pub(super) fn visuals_command(self: &Arc<Self>, v: &Value) -> Result<Value> {
        self.agent.check_action(v)?;
        ensure!(
            crate::flags::on(crate::flags::Flag::Stage),
            "Stage is unavailable"
        );
        let limit = self.visuals.limit_flashing();
        let logo = (v["action"] == "logo").then(|| self.visuals.logo());
        let result = self.visuals.command(&self.root, v)?;
        if v["action"] == "limit" && v["on"].is_boolean() && result != limit {
            self.preferences.touched("visuals.limitFlashing");
        }
        if logo.is_some_and(|before| *before != result) {
            self.preferences.touched("visuals.logo");
        }
        Ok(result)
    }

    pub(super) fn headset_command(self: &Arc<Self>, v: &Value) -> Result<Value> {
        self.headset.configure(
            self,
            field(v, "options")?,
            field(v, "preview")?,
            v["show"].as_bool(),
            v["recenter"] == true,
        )?;
        Ok(Value::Null)
    }

    pub(super) fn point_at_deck(self: &Arc<Self>, v: &Value) -> Result<Value> {
        if let Some(mode) = self.mode.try_lock()
            && let Ok(s) = mode.session()
        {
            s.pointer(field(v, "point")?);
        }
        Ok(Value::Null)
    }

    pub(super) fn library_view(self: &Arc<Self>, v: &Value) -> Result<Value> {
        Ok(self.library_part(v).unwrap_or_else(|| self.collection()))
    }
    /// The answer to `library` as text for the window.
    pub(crate) fn library_text(&self, v: &Value) -> Result<String> {
        self.library_part(v)
            .map_or_else(|| self.collection_text(), |part| Ok(part.to_string()))
    }
    fn library_part(&self, v: &Value) -> Option<Value> {
        let part =
            |name: &str, read: &dyn Fn(u64) -> Option<Value>| v[name].as_u64().and_then(read);
        part("since", &|since| self.small_answer(since))
            .or_else(|| part("known", &|known| self.known_collection(known)))
    }

    #[cfg(windows)]
    pub(super) fn accept_file_drop(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let mut paths = self.drops.take(&field::<String>(v, "ticket")?)?;
        if v["playlist"] == true {
            ensure!(
                self.qa.is_empty() && paths.len() == 1,
                "Drop one playlist at a time"
            );
            return self.preview_playlist(paths.remove(0));
        }
        self.add_files(paths)
    }

    pub(super) fn pick_playlist(self: &Arc<Self>) -> Result<Value> {
        ensure!(
            self.qa.is_empty(),
            "Choose a playlist outside the test session"
        );
        self.mode.lock().session()?;
        let Some(path) = rfd::FileDialog::new()
            .set_title("Import a playlist")
            .add_filter("Playlists", &["selecta", "xml", "m3u", "m3u8"])
            .pick_file()
        else {
            return Ok(Value::Null);
        };
        self.preview_playlist(path)
    }
}
