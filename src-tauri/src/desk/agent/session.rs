//! Playlists, recording, open dialogs and quitting. Each step is the
//! command the window sends, so the desk's guards and the screen follow.
use super::*;
use selecta_room::playlists::List;

/// An absolute path on a drive of this PC. Never a share: opening one would
/// contact another computer.
pub(in crate::desk) fn local_path(v: &Value) -> Result<PathBuf> {
    use std::path::{Component, Prefix};
    let path = PathBuf::from(v["path"].as_str().context("Send path")?);
    ensure!(
        path.is_absolute()
            && matches!(path.components().next(), Some(Component::Prefix(p))
                if matches!(p.kind(), Prefix::Disk(_))),
        "path is a full path on this PC, such as C:\\Music\\Set.m3u8"
    );
    ensure!(path.exists(), "Nothing at that path");
    Ok(path)
}

/// Buttons that leave things as they are. Any other answer needs confirm.
pub(super) fn dismisses(label: &str) -> bool {
    let label = label.trim().to_lowercase();
    // "Keep in tray" closes the window and stops the sound.
    if label == "keep in tray" {
        return false;
    }
    matches!(
        label.as_str(),
        "cancel" | "close" | "no" | "back" | "not now" | "later" | "cancel load"
    ) || label.starts_with("keep ")
        || label.starts_with("stay ")
}

fn only(v: &Value, keys: &[&str]) -> Result<()> {
    let object = v.as_object().context("Send a JSON object")?;
    for key in object.keys() {
        ensure!(
            keys.contains(&key.as_str()),
            "Unknown field {key}. Allowed: {}",
            keys.join(", ")
        );
    }
    Ok(())
}

impl Agent {
    /// How the window closes, set once when it opens.
    pub(super) fn closes_with(&self, close: impl Fn() + Send + Sync + 'static) {
        let _ = self.close.set(Box::new(close));
    }
}

impl Desk {
    pub(crate) fn on_quit(&self, close: impl Fn() + Send + Sync + 'static) {
        self.agent.closes_with(close);
    }
    /// True once, when an agent's checked quit is what closes the window.
    pub(crate) fn agent_quitting(&self) -> bool {
        self.agent.leaving.swap(false, Ordering::AcqRel)
    }

    /// What closing now would cut off, in words for the DJ.
    fn cut_off(&self) -> Vec<String> {
        let mut out = vec![];
        if let Mode::Active(s) = &*self.mode.lock() {
            let live = s.live.lock();
            // As in `Desk::active`: an automatic recording is just saved.
            if live.recorder.as_ref().is_some_and(|r| !r.automatic) {
                out.push("a recording the DJ started is running".to_owned());
            }
            let playing: Vec<String> = live
                .mix
                .board
                .decks
                .iter()
                .enumerate()
                .filter(|(_, d)| d.playing)
                .map(|(i, _)| (i + 1).to_string())
                .collect();
            drop(live);
            if !playing.is_empty() {
                out.push(format!("deck {} is playing", playing.join(", ")));
            }
            let status = s.status.lock();
            if status.group.as_ref().is_some_and(|g| g.ended.is_none()) {
                out.push("you are in a room".to_owned());
            }
        }
        // Live inputs sound without a playing deck.
        let lines: Vec<String> = (0..DECKS)
            .filter(|&i| self.line(i))
            .map(|i| (i + 1).to_string())
            .collect();
        if !lines.is_empty() {
            out.push(format!(
                "deck {} is playing an outside input",
                lines.join(", ")
            ));
        }
        if self.mic() && self.audio.local.lock().mic != 0 {
            out.push("the microphone is on".to_owned());
        }
        if selecta_room::stage::keeping_time_for_others() {
            out.push("this PC keeps the room in time for the other DJs".to_owned());
        }
        if self
            .obs
            .lock()
            .as_ref()
            .is_some_and(|l| l.status()["connected"] == true)
        {
            out.push("OBS is playing the audio feed".to_owned());
        }
        if json!(*self.importing.lock())["active"] == true {
            out.push("an import is running".to_owned());
        }
        out
    }

    /// `POST /quit {confirm?}`: closes the window the ordinary way, which
    /// saves the recording and preferences, without the on-screen question.
    pub(super) fn agent_quit(self: &Arc<Self>, v: &Value) -> Result<(Value, String)> {
        only(v, &["confirm"])?;
        #[cfg(windows)]
        ensure!(
            crate::dialogs::open().is_empty(),
            "A dialog is open. Read GET /dialog and answer it first"
        );
        let cut = self.cut_off();
        ensure!(
            cut.is_empty() || v["confirm"] == true,
            "Quitting would cut something off: {}. Send \"confirm\": true, as the app asks first",
            cut.join("; ")
        );
        ensure!(
            self.agent.close.get().is_some(),
            "The window is not open yet"
        );
        self.agent.leaving.store(true, Ordering::Release);
        let desk = self.clone();
        // Let the answer out before the address goes.
        thread::Builder::new()
            .name("agent-quit".into())
            .spawn(move || {
                thread::sleep(Duration::from_millis(300));
                if let Some(close) = desk.agent.close.get() {
                    close();
                }
            })?;
        Ok((json!({"closing": true, "cut_off": cut}), "quit".into()))
    }

    /// `POST /record {action, replay?, wav?, confirm?}`, solo or in a room.
    pub(super) fn agent_record(self: &Arc<Self>, v: &Value) -> Result<(Value, String)> {
        only(v, &["action", "replay", "wav", "confirm"])?;
        match v["action"].as_str() {
            Some("start") => {
                let flag = |key: &str| match &v[key] {
                    Value::Null => Ok(true),
                    Value::Bool(b) => Ok(*b),
                    _ => Err(anyhow!("{key} is true or false")),
                };
                // As the Record button: outside inputs exist only in the WAV.
                let inputs = self.audio.armed();
                let (replay, wav) = (flag("replay")? && !inputs, flag("wav")? || inputs);
                let name = self.agent_act(json!({"cmd": "start", "replay": replay, "wav": wav}))?;
                Ok((
                    json!({"recording": name, "replay": replay, "wav": wav}),
                    "record start".into(),
                ))
            }
            Some("stop") => {
                ensure!(
                    v["confirm"] == true,
                    "Stopping ends the recording. Send \"confirm\": true"
                );
                let name = self.agent_act(json!({"cmd": "stop"}))?;
                ensure!(!name.is_null(), "Nothing is recording");
                Ok((json!({"saved": name}), "record stop".into()))
            }
            _ => bail!("action is start or stop"),
        }
    }

    /// `GET /dialog`: the frontmost Windows dialog, else the app's own. The
    /// words can hold room codes or file names, so they need Full.
    pub(super) fn agent_dialog(&self, level: Level, shared: &Shared) -> Result<(Value, String)> {
        #[cfg(windows)]
        if let Some(d) = crate::dialogs::open().into_iter().next() {
            if d.secret {
                return Ok((
                    json!({"open": true, "kind": "windows", "title": d.title, "buttons": [],
                        "note": "A sign-in. Only the DJ can answer it"}),
                    String::new(),
                ));
            }
            let mut out =
                json!({"open": true, "kind": "windows", "title": d.title, "buttons": d.labels()});
            if level >= Level::Full {
                out["text"] = json!(d.text);
            }
            return Ok((out, String::new()));
        }
        self.agent
            .app_action(shared, Level::Watch, "dialog", json!({ "level": level }))
    }

    /// `POST /dialog {button, title?, confirm?}`: press one of its buttons.
    pub(super) fn agent_answer(&self, v: &Value, shared: &Shared) -> Result<(Value, String)> {
        only(v, &["button", "title", "confirm"])?;
        let button = v["button"]
            .as_str()
            .filter(|b| !b.trim().is_empty())
            .context("Send button: a label from GET /dialog")?;
        ensure!(
            dismisses(button) || v["confirm"] == true,
            "\"{button}\" goes ahead with what the dialog asks. Send \"confirm\": true"
        );
        #[cfg(windows)]
        if let Some(d) = crate::dialogs::open().into_iter().next() {
            ensure!(!d.secret, "Refused: only the DJ can answer a sign-in");
            ensure!(
                v["title"].is_null() || v["title"] == d.title.as_str(),
                "Another dialog is open now. Read GET /dialog again"
            );
            d.answer(button, Duration::from_secs(5))?;
            return Ok((json!({"answered": button}), "answered".into()));
        }
        let (out, _) = self.agent.app_action(
            shared,
            Level::Full,
            "dialog",
            json!({"level": Level::Full, "button": button, "title": v["title"],
                "confirm": v["confirm"] == true}),
        )?;
        Ok((out, "answered".into()))
    }

    /// `GET /playlists`, or one playlist's tracks with `?key=`.
    pub(super) fn agent_lists(&self, key: Option<&str>) -> Result<Value> {
        let data = self.data.lock();
        let c = &data.catalog;
        let row = |l: &List, linked: bool| {
            json!({
                "key": l.key, "name": l.name, "folder": l.folder, "tracks": l.ids.len(),
                "private": c.is_private(&l.key), "linked": linked,
            })
        };
        let all = c.with_linked();
        let Some(key) = key else {
            let rows: Vec<Value> = all.iter().map(|(l, linked)| row(l, *linked)).collect();
            return Ok(json!({ "playlists": rows }));
        };
        let (list, linked) = all
            .iter()
            .find(|(l, _)| l.key == key)
            .context("No playlist with that key. Read GET /playlists")?;
        let entries = self.lib.entries.read();
        let rows: Vec<Value> = list
            .ids
            .iter()
            .enumerate()
            .map(|(i, id)| {
                let local = Id::try_from(id.clone())
                    .ok()
                    .and_then(|id| entries.get(&id));
                let (title, artist) = local.map_or_else(
                    || c.reference_label(id),
                    |e| (Some(e.title.clone()), Some(e.artist.clone())),
                );
                json!({"position": i + 1, "id": id, "title": title, "artist": artist, "local": local.is_some()})
            })
            .collect();
        let mut out = row(list, *linked);
        out["rows"] = json!(rows);
        Ok(out)
    }

    /// `POST /playlists {action, ...}`. Positions are 1-based. Rows name the
    /// track at a position, so a playlist that changed is never edited blind.
    pub(super) fn agent_lists_edit(self: &Arc<Self>, v: &Value) -> Result<(Value, String)> {
        let action = v["action"].as_str().unwrap_or_default();
        let confirm = |what: &str| {
            ensure!(
                v["confirm"] == true,
                "{what} deletes data. Send \"confirm\": true, as the app asks first"
            );
            Ok(())
        };
        let ids_at = |key: &str| -> Result<Vec<String>> {
            Ok(self.agent_lists(Some(key))?["rows"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|r| r["id"].as_str().map(str::to_owned))
                .collect())
        };
        let position = |v: &Value, key: &str, most: usize| {
            v[key]
                .as_u64()
                .filter(|n| (1..=most as u64).contains(n))
                .map(|n| n as usize)
                .with_context(|| format!("{key} is a position from 1 to {most}"))
        };
        let key = match action {
            "import" => {
                only(v, &["action", "path", "name"])?;
                let review = self.preview_playlist(local_path(v)?)?;
                let lists = review["lists"].as_array().cloned().unwrap_or_default();
                let names: Vec<&str> = lists.iter().filter_map(|l| l["name"].as_str()).collect();
                let index = match v["name"].as_str() {
                    Some(name) => names.iter().position(|n| *n == name),
                    None => (names.len() == 1).then_some(0),
                }
                .with_context(|| {
                    format!(
                        "Send name: one of the playlists in this file: {}",
                        names.join(", ")
                    )
                })?;
                let missing = lists[index]["missing"].as_u64().unwrap_or(0);
                ensure!(
                    missing == 0,
                    "{missing} tracks in this playlist are not in the library. Add their folder first: POST /do {{\"cmd\": \"import\", \"path\": ...}}"
                );
                self.agent_act(
                    json!({"cmd": "playlist_accept", "ticket": review["ticket"], "index": index}),
                )?["key"]
                    .clone()
            }
            "create" => {
                only(v, &["action", "name", "ids"])?;
                let ids = v.get("ids").cloned().unwrap_or(json!([]));
                self.agent_act(
                    json!({"cmd": "playlist", "action": "create", "name": v["name"], "ids": ids}),
                )?["created"]
                    .clone()
            }
            "rename" | "delete" | "add" | "remove" | "move" => {
                let key: String = field(v, "key")?;
                let mut edit = json!({"cmd": "playlist", "action": action, "key": key});
                match action {
                    "rename" => {
                        only(v, &["action", "key", "name"])?;
                        edit["name"] = v["name"].clone();
                    }
                    "delete" => {
                        only(v, &["action", "key", "confirm"])?;
                        confirm("Deleting a playlist")?;
                    }
                    "add" => {
                        only(v, &["action", "key", "ids", "position", "allow_duplicates"])?;
                        edit["action"] = json!("insert");
                        edit["ids"] = v["ids"].clone();
                        edit["allow_duplicates"] = json!(v["allow_duplicates"] == true);
                        edit["anchor"] = Value::Null;
                        let now = ids_at(&key)?;
                        if !v["position"].is_null() {
                            let at = position(v, "position", now.len() + 1)? - 1;
                            // Anchored to a neighbour that is a local track.
                            let local = |i: usize| {
                                now.get(i).filter(|id| Id::try_from((*id).clone()).is_ok())
                            };
                            edit["anchor"] = if at == now.len() {
                                Value::Null
                            } else if let Some(id) = local(at) {
                                json!({"index": at, "id": id, "after": false})
                            } else if let Some((i, id)) =
                                at.checked_sub(1).and_then(|i| Some((i, local(i)?)))
                            {
                                json!({"index": i, "id": id, "after": true})
                            } else {
                                bail!(
                                    "Add at the end, then move it here: the rows beside this position are streaming links"
                                )
                            };
                        }
                    }
                    "remove" => {
                        only(v, &["action", "key", "rows", "confirm"])?;
                        confirm("Removing tracks from a playlist")?;
                        let most = ids_at(&key)?.len();
                        let rows = v["rows"]
                            .as_array()
                            .filter(|r| !r.is_empty())
                            .context("Send rows: [{\"position\": 3, \"id\": \"...\"}]")?
                            .iter()
                            .map(|r| {
                                let id: String = field(r, "id")?;
                                Ok(json!([position(r, "position", most)? - 1, id]))
                            })
                            .collect::<Result<Vec<_>>>()?;
                        edit["action"] = json!("remove_rows");
                        edit["rows"] = json!(rows);
                    }
                    _ => {
                        only(v, &["action", "key", "id", "from", "to"])?;
                        let now = ids_at(&key)?;
                        let from = position(v, "from", now.len())?;
                        ensure!(
                            v["id"] == now[from - 1].as_str(),
                            "The playlist changed. Read it again: that id is not at position {from}"
                        );
                        edit["from"] = json!(from);
                        edit["to"] = json!(position(v, "to", now.len())?);
                    }
                }
                self.agent_act(edit)?;
                if action == "delete" {
                    return Ok((json!({"deleted": key}), "delete".into()));
                }
                json!(key)
            }
            _ => bail!("action is import, create, rename, delete, add, remove or move"),
        };
        Ok((
            self.agent_lists(Some(key.as_str().context("No playlist came back")?))?,
            action.to_owned(),
        ))
    }
}
