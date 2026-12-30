//! A signed-in tab mounts Cloud playlists next to the local lists. Keep
//! account-only rows and references outside the catalogue saved by the page.
use super::*;
use selecta_room::playlists::{Edit, Labels, List};

#[derive(Default)]
pub(super) struct Cloud {
    editable: bool,
    known: HashSet<Id>,
    deferred: HashSet<Id>,
    lists: Vec<List>,
    labels: HashMap<String, Labels>,
    changed: HashSet<String>,
    touched: HashSet<Id>,
}
impl Cloud {
    pub(super) fn include(&mut self, id: Id, new: bool) {
        self.known.insert(id);
        if new {
            self.deferred.insert(id);
        }
    }
    pub(super) fn waiting(&self, id: &Id) -> bool {
        self.deferred.contains(id)
    }
    pub(super) fn edited(&mut self, id: Id) {
        if self.editable && self.known.contains(&id) {
            self.touched.insert(id);
        }
    }
    pub(super) fn include_playlists(&self, catalog: &mut Value) {
        if self.lists.is_empty() {
            return;
        }
        if let Some(lists) = catalog["playlists"].as_array_mut() {
            lists.extend(self.lists.iter().map(|list| json!(list)));
        }
        if let Some(references) = catalog["playlist_references"].as_object_mut() {
            for labels in self.labels.values() {
                for (id, text) in labels {
                    references.entry(id).or_insert_with(|| json!(text));
                }
            }
        }
    }
    pub(super) fn accepts(&self, v: &Value, edit: &Edit) -> bool {
        if let Edit::Create { id, ids, .. } = edit {
            return self.editable
                && v["local"] != true
                && id.is_none_or(|id| self.known.contains(&id))
                && ids.iter().all(|s| self.has_file(s));
        }
        v["key"]
            .as_str()
            .is_some_and(|key| key.starts_with("mine-cloud-"))
    }
    fn has_file(&self, id: &str) -> bool {
        Id::try_from(id.to_owned()).is_ok_and(|key| self.known.contains(&key))
    }
    pub(super) fn edit(&mut self, v: &Value, edit: Edit, lib: &Library) -> Result<Value> {
        ensure!(self.editable, "This cloud library is read only");
        let created = matches!(edit, Edit::Create { .. } | Edit::Duplicate { .. });
        let key = v["key"].as_str().unwrap_or("");
        let old = self.lists.iter().find(|l| l.key == key).cloned();
        let new_key = format!("mine-cloud-{:016x}", rand::random::<u64>());
        let changed = edit.apply(&mut self.lists, &[], lib, new_key)?;
        if let Some(next) = self.lists.iter().find(|l| l.key == changed) {
            let available = next
                .ids
                .iter()
                .all(|id| self.has_file(id) || old.as_ref().is_some_and(|l| l.ids.contains(id)));
            if !available || next.ids.len() > 500 {
                if created {
                    self.lists.retain(|l| l.key != changed);
                } else if let Some(prev) = old
                    && let Some(row) = self.lists.iter_mut().find(|l| l.key == changed)
                {
                    *row = prev;
                }
                ensure!(
                    available,
                    "Add the track to your Vault before adding it to a cloud playlist"
                );
                bail!("Cloud playlists hold up to 500 tracks");
            }
        }
        if created && let Some(copy) = self.labels.get(key).cloned() {
            self.labels.insert(changed.clone(), copy);
        }
        if v["action"] != "reorder" {
            self.changed.insert(changed.clone());
        }
        Ok(if created {
            json!({"created":changed})
        } else {
            Value::Null
        })
    }
    fn replace(&mut self, v: &Value) -> Result<bool> {
        let key: String = field(v, "key")?;
        ensure!(key.starts_with("mine-cloud-"), "Invalid cloud playlist");
        let expected: Option<List> = field(v, "expected")?;
        let old = self.lists.iter().position(|l| l.key == key);
        if self.changed.contains(&key) || old.map(|i| &self.lists[i]) != expected.as_ref() {
            return Ok(false);
        }
        let next: Option<List> = field(v, "list")?;
        if let Some(list) = next {
            ensure!(
                list.key == key
                    && list.ids.len() <= 500
                    && list.ids.len() == list.rows.len()
                    && list.group.is_empty(),
                "Invalid cloud playlist"
            );
            let labels: Labels = field(v, "labels")?;
            self.labels.insert(key, labels);
            if let Some(i) = old {
                self.lists[i] = list;
            } else {
                self.lists.push(list);
            }
        } else if let Some(i) = old {
            self.lists.remove(i);
            self.labels.remove(&key);
        }
        Ok(true)
    }
}
impl Desk {
    pub(super) fn cloud(&mut self, v: &Value) -> Result<Value> {
        use catalog::Preparation;
        let shelf = self.shelf.get_mut();
        let cloud = &mut shelf.cloud;
        match v["action"].as_str() {
            Some("configure") => {
                cloud.editable = v["edit"] == true;
                Ok(Value::Null)
            }
            Some("replace") => {
                let changed = cloud.replace(v)?;
                if changed {
                    self.generation += 1;
                }
                Ok(json!(changed))
            }
            Some("changes") => {
                let lists = cloud
                    .changed
                    .drain()
                    .map(|key| {
                        let list = cloud.lists.iter().find(|l| l.key == key);
                        json!({"key":key,"list":list})
                    })
                    .collect::<Vec<_>>();
                Ok(json!({"lists":lists,"tracks":cloud.touched.drain().collect::<Vec<_>>() }))
            }
            Some("forget") => {
                for id in field::<Vec<Id>>(v, "ids")? {
                    cloud.known.remove(&id);
                    cloud.deferred.remove(&id);
                    cloud.touched.remove(&id);
                }
                self.files("desktop_closed", &json!({"ids":v["ids"],"vault":true}))
            }
            Some("hydrate") => {
                let row: Entry = field(v, "row")?;
                let id = row.id;
                if shelf.temporary.get(&id) != Some(&Temporary::Vault)
                    || !cloud.deferred.remove(&id)
                {
                    return Ok(json!(false));
                }
                let mut entries = self.core.lib.entries.write();
                let entry = entries.get_mut(&id).context("Missing track")?;
                let mut row = row;
                if let Some(edits) = shelf.local.get(&id) {
                    edits.apply(entry, &mut row);
                }
                *entry = row;
                self.displayed.changed(id);
                self.generation += 1;
                Ok(json!(true))
            }
            Some("prepared") | Some("prepare") => {
                let id: Id = field(v, "id")?;
                if shelf.temporary.get(&id) != Some(&Temporary::Vault)
                    || cloud.waiting(&id)
                    || !cloud.known.contains(&id)
                {
                    return Ok(Value::Null);
                }
                let mut entries = self.core.lib.entries.write();
                let e = entries.get_mut(&id).context("Missing track")?;
                let current = Preparation::capture(e, shelf.local.get(&id));
                if v["action"] == "prepare" {
                    let expected: Preparation = field(v, "expected")?;
                    if cloud.touched.contains(&id) || current != expected {
                        return Ok(Value::Null);
                    }
                    let prep: Preparation = field(v, "preparation")?;
                    let length = field(v, "length")?;
                    prep.validate(length)?;
                    prep.apply(e, shelf.local.entry(id).or_default(), length)?;
                    self.displayed.changed(id);
                    self.generation += 1;
                    return Ok(json!(true));
                }
                Ok(json!(current))
            }
            _ => bail!("Unknown cloud operation"),
        }
    }
}
