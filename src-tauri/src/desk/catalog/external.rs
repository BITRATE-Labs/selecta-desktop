//! A pull commits an editable local playlist only after both snapshots match.
use super::*;
use selecta_room::playlists::Edit;
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct ListSource {
    source: String,
    revision: u64,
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
}
impl Requested {
    fn apply(self, cat: &mut Catalog, lib: &Library) -> Result<Value> {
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
        ensure!(
            self.beatport
                .iter()
                .all(|(id, edit)| cat.beatport.pinned.get(id) == Some(&Some(*edit))),
            "Your Beatport copy changed. Refresh the playlist preview."
        );
        let name = self.name.trim().to_owned();
        let count = self.ids.len();
        let current = cat.playlists.iter().find(|l| {
            l.name.eq_ignore_ascii_case(&name) || l.name.to_lowercase() == name.to_lowercase()
        });
        let edit = match (current, self.expected) {
            (None, None) => Edit::Create {
                name: name.clone(),
                id: None,
                ids: self.ids,
            },
            (Some(list), Some(ids)) if ids == list.ids && list.name == name => {
                if let Some(saved) = cat.selecta_links.get(&list.key)
                    && saved.source == self.source
                {
                    ensure!(
                        self.revision >= saved.revision,
                        "Refresh the newer playlist before saving"
                    );
                }
                Edit::Replace {
                    key: list.key.clone(),
                    ids: self.ids,
                }
            }
            _ => bail!("The local playlist changed. Review the new order first."),
        };
        let linked = cat.linked.as_ref().map_or(&[][..], |s| s.lists.as_slice());
        let key = edit.apply(
            &mut cat.playlists,
            linked,
            lib,
            format!("mine-{:016x}", rand::random::<u64>()),
        )?;
        cat.selecta_links.insert(
            key,
            ListSource {
                source: self.source,
                revision: self.revision,
            },
        );
        Ok(json!({"name":name,"count":count}))
    }
}
impl Desk {
    pub(in crate::desk) fn apply_selecta(&self, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        ensure!(
            self.services.selecta_ready(),
            "Reconnect and open your playlist again"
        );
        let request: Requested = serde_json::from_value(v.clone())?;
        let result = {
            let _serialize = self.files.lock();
            let mut data = self.data.lock();
            let before = (
                data.catalog.playlists.clone(),
                data.catalog.selecta_links.clone(),
            );
            let result = request.apply(&mut data.catalog, &self.lib)?;
            if let Err(err) = self
                .collection_bytes(&mut data)
                .and_then(|b| self.store_collection(b))
            {
                (data.catalog.playlists, data.catalog.selecta_links) = before;
                return Err(err);
            }
            result
        };
        self.generation.fetch_add(1, Ordering::Relaxed);
        self.clear_previews();
        Ok(result)
    }
}
