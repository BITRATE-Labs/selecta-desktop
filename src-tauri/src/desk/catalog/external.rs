//! A pull commits an editable local playlist only after both snapshots match.
//! A send names the revision it was reviewed against, and the service refuses
//! it if anyone changed the playlist since.
use super::*;
use crate::services::Refusal;
use selecta_room::playlists::Edit;
mod matching;
/// A website entry and the local edit that stands for it.
type Row = (String, String);
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct ListSource {
    source: String,
    revision: u64,
    /// The entries this copy held when it last matched the website. An entry
    /// outside this list was never here, so its absence is not a removal.
    #[serde(default)]
    rows: Vec<Row>,
    /// Local occurrence keys stay on this computer. Repeated tracks have
    /// independent cues and notes, even after just the first copy is removed.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    keys: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    member: Option<String>,
}
fn remote_id(s: &str) -> bool {
    (1..=240).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b':'))
}
#[derive(Deserialize)]
struct Requested {
    name: String,
    source: String,
    revision: u64,
    ids: Vec<Id>,
    #[serde(default)]
    beatport: HashMap<String, Id>,
    expected: Option<Vec<String>>,
    expected_key: Option<String>,
    expected_rows: Option<Vec<String>>,
    /// The website entries these tracks stand for. The others are only here.
    #[serde(default)]
    rows: Vec<(String, Id)>,
    #[serde(default)]
    files: HashMap<Id, String>,
}
impl Requested {
    fn apply(self, cat: &mut Catalog, lib: &Library, member: Option<String>) -> Result<Value> {
        ensure!(
            !self.ids.is_empty()
                && self.ids.len() <= 100_000
                && self.source.len() <= 128
                && !self.source.is_empty()
                && self
                    .source
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')),
            "Check the playlist preview"
        );
        self.check_rows()?;
        ensure!(
            self.beatport
                .iter()
                .all(|(id, edit)| cat.beatport.pinned.get(id) == Some(&Some(*edit))),
            "Your Beatport copy changed. Refresh the playlist preview."
        );
        let name = self.name.trim().to_owned();
        let count = self.ids.len();
        let (edit, prior) = self.review(cat, &name, &member)?;
        let linked = cat.linked.as_ref().map_or(&[][..], |s| s.lists.as_slice());
        let key = edit.apply(
            &mut cat.playlists,
            linked,
            lib,
            format!("mine-{:016x}", rand::random::<u64>()),
        )?;
        let list = cat
            .playlists
            .iter_mut()
            .find(|l| l.key == key)
            .context("The playlist changed")?;
        let rows = self
            .rows
            .into_iter()
            .map(|(entry, id)| (entry, id.to_string()))
            .collect::<Vec<_>>();
        let keys = matching::pair(list, &rows, &prior)?;
        if let Some(owner) = member.as_deref() {
            cat.use_vault(owner);
            cat.selecta_files.extend(
                self.files
                    .into_iter()
                    .map(|(id, file)| (id.to_string(), file)),
            );
        }
        cat.selecta_links.insert(
            key,
            ListSource {
                source: self.source,
                revision: self.revision,
                rows,
                keys,
                member,
            },
        );
        Ok(json!({"name":name,"count":count}))
    }
}
impl Desk {
    /// The offline account fixture owns only its local links. Real accounts
    /// always require an exact match and never see an unbound playlist.
    pub(super) fn account_view(&self, catalog: &mut serde_json::Map<String, Value>) {
        let member = self.services.selecta_member();
        let fixture = self.services.selecta_fixture();
        if let Some(links) = catalog
            .get_mut("selecta_links")
            .and_then(Value::as_object_mut)
        {
            links.retain(|_, link| {
                (member.is_some() || fixture) && link["member"].as_str() == member.as_deref()
            });
            for link in links.values_mut().filter_map(Value::as_object_mut) {
                link.remove("member");
            }
        }
        let owner = catalog.remove("selecta_owner");
        if member.is_none() || owner.as_ref().and_then(Value::as_str) != member.as_deref() {
            catalog.remove("selecta_files");
            catalog.remove("selecta_vault");
        }
    }
    pub(in crate::desk) fn apply_selecta(&self, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        ensure!(
            self.services.selecta_ready(),
            "Reconnect and open your playlist again"
        );
        let request: Requested = serde_json::from_value(v.clone())?;
        let member = self.services.selecta_member();
        let result = self.keep_selecta(|cat| request.apply(cat, &self.lib, member))?;
        self.clear_previews();
        Ok(result)
    }
    /// Change the playlists and website links together, or not at all.
    pub(super) fn keep_selecta<T>(
        &self,
        change: impl FnOnce(&mut Catalog) -> Result<T>,
    ) -> Result<T> {
        let _serialize = self.files.lock();
        let mut data = self.data.lock();
        let before = (
            data.catalog.playlists.clone(),
            data.catalog.selecta_links.clone(),
            data.catalog.selecta_owner.clone(),
            data.catalog.selecta_files.clone(),
            data.catalog.selecta_vault.clone(),
        );
        let result = change(&mut data.catalog).and_then(|out| {
            self.store_collection(&mut data)?;
            Ok(out)
        });
        match result {
            Ok(out) => {
                self.generation.fetch_add(1, Ordering::Relaxed);
                Ok(out)
            }
            Err(err) => {
                (
                    data.catalog.playlists,
                    data.catalog.selecta_links,
                    data.catalog.selecta_owner,
                    data.catalog.selecta_files,
                    data.catalog.selecta_vault,
                ) = before;
                Err(err)
            }
        }
    }
    /// Create a playlist, or replace one revision of it with the next.
    pub(in crate::desk) fn send_selecta(&self, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        let request: Sent = serde_json::from_value(v.clone())?;
        let member = self
            .services
            .selecta_member()
            .context("Sign in to Selecta first.")?;
        request.review(&self.data.lock().catalog, &member)?;
        let mut link = match request.exchange(|path, body| self.services.selecta_post(path, body)) {
            Err(e) if e.downcast_ref::<Refusal>().is_some_and(|r| r.status == 409) => {
                return Ok(json!({"conflict":true}));
            }
            other => other?,
        };
        ensure!(
            self.services.selecta_member().as_ref() == Some(&member),
            "The Selecta account changed."
        );
        link.member = Some(member);
        let out = json!({"source":link.source,"revision":link.revision});
        self.keep_selecta(|cat| {
            cat.selecta_links.insert(request.key, link);
            Ok(())
        })?;
        Ok(out)
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SentItem {
    entry_id: Option<String>,
    group_entry_id: Option<String>,
    #[serde(rename = "ref")]
    target: Value,
    /// The local edit, for a row this computer holds.
    id: Option<Id>,
    local_row: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sent {
    key: String,
    name: String,
    items: Vec<SentItem>,
    /// Creating: repeat a lost request with the same one.
    request_id: Option<String>,
    crate_id: Option<String>,
    expected_revision: Option<u64>,
}
impl Sent {
    fn validate(&self) -> Result<&str> {
        let name = self.name.trim();
        ensure!(
            !name.is_empty()
                && name.chars().count() <= 120
                && !name.chars().any(char::is_control)
                && self.items.len() <= 500,
            "A Selecta playlist has a name of 1 to 120 characters and up to 500 tracks"
        );
        for item in &self.items {
            let id = |v: &Value| v.as_str().is_some_and(remote_id);
            ensure!(
                item.target
                    .as_object()
                    .is_some_and(|value| value.len() == 2)
                    && match item.target["kind"].as_str() {
                        Some("file") => id(&item.target["fileId"]),
                        Some("platform") => id(&item.target["platformTrackId"]),
                        _ => false,
                    }
                    && item
                        .entry_id
                        .iter()
                        .chain(&item.group_entry_id)
                        .all(|s| remote_id(s)),
                "Review this playlist again"
            );
        }
        Ok(name)
    }
    fn exchange(&self, post: impl Fn(&str, &Value) -> Result<Value>) -> Result<ListSource> {
        let name = self.validate()?;
        let (source, saved) = match (&self.crate_id, self.expected_revision, &self.request_id) {
            (Some(source), Some(revision), None) if remote_id(source) => {
                let items: Vec<_> = self
                    .items
                    .iter()
                    .map(|item| {
                        let mut out = json!({"ref":item.target});
                        if let Some(entry) = &item.entry_id {
                            out["entryId"] = json!(entry);
                        }
                        if let Some(entry) = &item.group_entry_id {
                            out["groupEntryId"] = json!(entry);
                        }
                        out
                    })
                    .collect();
                let saved = post(
                    "api/playlists/edit",
                    &json!({"crateId":source,"expectedRevision":revision,"name":name,"items":items}),
                )?;
                (source.clone(), saved)
            }
            (None, None, Some(request)) => {
                let refs: Vec<_> = self.items.iter().map(|i| &i.target).collect();
                let made = post(
                    "api/playlists/create",
                    &json!({"name":name,"requestId":request,"refs":refs}),
                )?;
                let source = made
                    .as_str()
                    .filter(|s| remote_id(s))
                    .context("Selecta returned an incomplete answer")?
                    .to_owned();
                let saved = post("api/playlists/get", &json!({"crateId":source}))?;
                (source, saved)
            }
            _ => bail!("Review this playlist again"),
        };
        self.receipt(source, &saved)
    }
    fn receipt(&self, source: String, saved: &Value) -> Result<ListSource> {
        let mut kept: Vec<_> = saved["items"]
            .as_array()
            .context("Selecta returned an incomplete answer")?
            .iter()
            .collect();
        kept.sort_by_key(|item| item["position"].as_u64());
        let exact = kept.len() == self.items.len()
            && self
                .items
                .iter()
                .zip(&kept)
                .all(|(item, saved)| saved["ref"] == item.target);
        // A repeated create answers with the playlist the first one made, which
        // may hold an earlier selection. Link it and let the next review
        // compare the two.
        ensure!(
            exact || self.crate_id.is_none(),
            "Selecta saved this playlist. Open it to check the result."
        );
        let mut rows = Vec::new();
        let mut keys = HashMap::new();
        for (item, saved) in self.items.iter().zip(kept).filter(|_| exact) {
            if let Some(id) = item.id {
                let entry = saved["entryId"].as_str().filter(|s| remote_id(s));
                let entry = entry
                    .context("Selecta returned an incomplete answer")?
                    .to_owned();
                if let Some(key) = &item.local_row {
                    keys.insert(entry.clone(), key.clone());
                }
                rows.push((entry, id.to_string()));
            }
        }
        Ok(ListSource {
            source,
            revision: saved["revision"]
                .as_u64()
                .context("Selecta returned an incomplete answer")?,
            rows,
            keys,
            member: None,
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_fixture_reopens_exact_occurrences_only_while_connected() -> Result<()> {
        let root = tempfile::tempdir()?;
        let data = root.path().join("Data");
        let desk = Desk::open(data, root.path().into(), "connections-one".into(), true)?;
        let path = root.path().join("test.wav");
        crate::services::fake::song(&path, 1, 65);
        let track = selecta_engine::scan(&path)?;
        let id = track.id;
        desk.lib.entries.write().insert(id, track);
        let request = json!({"name":"Test", "source":"fixture","revision":1,
          "ids":[id,id],"rows":[["one",id],["two",id]]});
        desk.apply_selecta(&request)?;
        // Even in a rehearsal profile a bound link belongs to its own member.
        {
            let mut data = desk.data.lock();
            let mut bound = data.catalog.selecta_links.values().next().unwrap().clone();
            bound.member = Some("other".into());
            data.catalog.selecta_links.insert("bound".into(), bound);
        }
        let catalog = desk.collection()["catalog"].clone();
        assert!(catalog["selecta_links"]["bound"].is_null());
        assert!(catalog["selecta_files"].is_null() && catalog["selecta_vault"].is_null());
        let list = &catalog["playlists"][0];
        let key = list["key"].as_str().unwrap();
        let rows = &list["rows"];
        let linked = &catalog["selecta_links"][key];
        assert_eq!(linked["source"], "fixture");
        assert_eq!(linked["keys"]["two"], rows[1]);
        assert_ne!(rows[0], rows[1]);
        for (row, text) in [(0, "first occurrence"), (1, "last occurrence")] {
            desk.dispatch(json!({"cmd":"cues","action":"note","list":key,"row":rows[row],"was":"","text":text}))?;
        }
        let mut update = json!({"name":"Test","source":"fixture","revision":2,
          "ids":[id],"rows":[["two",id]],"expected":[id,id],"expected_key":key,
          "expected_rows":[rows[1],rows[0]]});
        assert!(
            desk.apply_selecta(&update).is_err(),
            "an older occurrence order was accepted"
        );
        update["expected_rows"] = rows.clone();
        desk.apply_selecta(&update)?;
        let next = desk.collection()["catalog"].clone();
        assert_eq!(next["playlists"][0]["rows"][0], rows[1]);
        assert_eq!(next["shelf"][key]["rows"][0]["note"], "last occurrence");
        desk.dispatch(json!({"cmd":"selecta","op":"disconnect"}))?;
        let signed_out = desk.collection()["catalog"].clone();
        assert!(signed_out["selecta_links"][key].is_null());
        assert_eq!(signed_out["playlists"][0]["ids"], json!([id]));
        Ok(())
    }

    fn sent(extra: Value) -> Sent {
        let (a, b) = ("ab".repeat(32), "cd".repeat(32));
        let mut v = json!({"key":"mine-1","name":" Warm up ","items":[
            {"entryId":"kept","localRow":"first","ref":{"kind":"file","fileId":"file-a"},"id":a},
            {"entryId":"theirs","ref":{"kind":"platform","platformTrackId":"p"},"id":null},
            {"ref":{"kind":"file","fileId":"file-b"},"id":b},
        ]});
        v.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        serde_json::from_value(v).unwrap()
    }
    // The service names each new entry and returns them all.
    fn saved(items: &Value, revision: u64) -> Value {
        let items: Vec<_> = items
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
            .map(|(position, item)| {
                let entry = item["entryId"]
                    .as_str()
                    .map_or(format!("new-{position}"), str::to_owned);
                json!({"entryId":entry,"position":position,"ref":item["ref"]})
            })
            .collect();
        json!({"revision":revision,"items":items})
    }
    #[test]
    fn an_edit_names_its_revision_and_remembers_only_local_rows() {
        let edit = sent(json!({"crateId":"set","expectedRevision":7}));
        let link = edit
            .exchange(|path, body| {
                assert_eq!(path, "api/playlists/edit");
                assert_eq!(
                    (&body["expectedRevision"], &body["name"]),
                    (&json!(7), &json!("Warm up"))
                );
                assert!(!body.to_string().contains("first"));
                // The service rejects a request with fields it doesn't know.
                assert_eq!(
                    body["items"][2],
                    json!({"ref":{"kind":"file","fileId":"file-b"}})
                );
                Ok(saved(&body["items"], 8))
            })
            .unwrap();
        assert_eq!((link.source.as_str(), link.revision), ("set", 8));
        assert_eq!(
            link.rows,
            [
                ("kept".to_owned(), "ab".repeat(32)),
                ("new-2".to_owned(), "cd".repeat(32))
            ]
        );
        assert!(
            edit.exchange(|_, _| Ok(json!({"revision":8,"items":[]})))
                .is_err()
        );
    }
    #[test]
    fn local_metadata_cannot_be_attached_to_a_remote_reference() {
        let mut edit = sent(json!({"crateId":"set","expectedRevision":7}));
        edit.items[0].target["notes"] = json!("private");
        assert!(edit.exchange(|_, _| panic!("sent")).is_err());
    }

    #[test]
    fn a_new_playlist_repeats_one_request_and_reads_its_entries() {
        let new = sent(json!({"requestId":"0123456789abcdef"}));
        let link = new
            .exchange(|path, body| match path {
                "api/playlists/create" => {
                    assert_eq!(body["requestId"], "0123456789abcdef");
                    assert_eq!(body["refs"].as_array().unwrap().len(), 3);
                    Ok(json!("made"))
                }
                _ => {
                    assert_eq!(body, &json!({"crateId":"made"}));
                    let refs = json!(
                        new.items
                            .iter()
                            .map(|i| json!({"ref":i.target}))
                            .collect::<Vec<_>>()
                    );
                    Ok(saved(&refs, 0))
                }
            })
            .unwrap();
        assert_eq!((link.source.as_str(), link.revision), ("made", 0));
        assert_eq!(link.rows[1].0, "new-2");
        assert_eq!(link.keys["new-0"], "first");
        // The first attempt had made it with fewer tracks.
        let link = new
            .exchange(|path, _| match path {
                "api/playlists/create" => Ok(json!("made")),
                _ => Ok(saved(
                    &json!([{"ref":{"kind":"file","fileId":"file-a"}}]),
                    0,
                )),
            })
            .unwrap();
        assert_eq!(link.rows, []);
        // Neither a new playlist nor an edit of a known revision.
        for bad in [
            json!({}),
            json!({"crateId":"set"}),
            json!({"crateId":"set","expectedRevision":1,"requestId":"0123456789abcdef"}),
            json!({"name":" ","requestId":"0123456789abcdef"}),
        ] {
            assert!(sent(bad).exchange(|_, _| panic!("sent")).is_err());
        }
    }
}
