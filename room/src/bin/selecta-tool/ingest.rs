//! Explicit local imports. Provider identifiers stay references, never audio.
use super::*;
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    name: String,
    items: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Item {
    Local {
        path: PathBuf,
    },
    Reference {
        provider: String,
        id: String,
        #[serde(default)]
        title: String,
        #[serde(default)]
        artist: String,
    },
}

fn digest(v: &Value) -> Result<String> {
    Ok(hex::encode(Sha256::digest(serde_json::to_vec(v)?)))
}

struct Destination {
    lists: Vec<List>,
    key: String,
    before: Option<List>,
    prior: String,
    seed: String,
}

impl Book {
    fn resolve(&mut self, app: &std::path::Path, item: &Value) -> Result<(String, &'static str)> {
        match serde_json::from_value(item.clone())
            .context("Supply an absolute path or provider and numeric ID string")?
        {
            Item::Local { path } => self.local_audio(app, path),
            Item::Reference {
                provider,
                id,
                title,
                artist,
            } => self.provider_reference(&provider, &id, &title, &artist),
        }
    }

    fn local_audio(
        &mut self,
        app: &std::path::Path,
        path: PathBuf,
    ) -> Result<(String, &'static str)> {
        ensure!(
            path.is_absolute() && path.is_file() && selecta_engine::music_file(&path),
            "Missing or unsupported local audio file"
        );
        ensure!(
            !selecta_room::version::bundled(app, &path),
            "Choose a personal file"
        );
        let entry = selecta_engine::scan(&path)
            .map_err(|_| anyhow::anyhow!("Cannot read this audio file"))?;
        let key = entry.id.to_string();
        let mut entries = self.lib.entries.write();
        let rows = self.data["entries"].as_array_mut().unwrap();
        ensure!(
            !entries.values().any(|e| e.path == path && e.id != entry.id),
            "Path is indexed with a different identity. Relink it first"
        );
        if let Some(old) = entries.get_mut(&entry.id) {
            ensure!(
                rows.iter().filter(|e| e["id"] == key).count() == 1,
                "Ambiguous local file identity"
            );
            if old.path != path && old.path.is_file() {
                ensure!(
                    selecta_engine::scan(&old.path).is_ok_and(|e| e.id == old.id),
                    "Existing copy changed. Relink it first"
                );
            } else if old.path != path {
                rows.iter_mut().find(|e| e["id"] == key).unwrap()["path"] = json!(path);
                old.path = path;
            }
        } else {
            ensure!(
                !rows.iter().any(|e| e["id"] == key),
                "Edit belongs to a bundled track"
            );
            rows.push(json!(entry));
            entries.insert(entry.id, entry);
        }
        if let Some(ids) = self.data["catalog"]["beatport"]["unavailable"].as_array_mut() {
            ids.retain(|id| id != &key);
        }
        Ok((key, "local"))
    }

    fn provider_reference(
        &mut self,
        provider: &str,
        id: &str,
        title: &str,
        artist: &str,
    ) -> Result<(String, &'static str)> {
        let limit = match provider {
            "beatport" => 10,
            "soundcloud" => 19,
            _ => bail!("Unsupported provider"),
        };
        ensure!(
            !id.is_empty()
                && id.len() <= limit
                && !id.starts_with('0')
                && id.bytes().all(|c| c.is_ascii_digit()),
            "Invalid provider track ID"
        );
        ensure!(
            [title, artist]
                .iter()
                .all(|s| s.len() <= 512 && !s.chars().any(char::is_control)),
            "Invalid track label"
        );
        let key = format!("ref:{provider}:{id}");
        let label = &mut self.data["catalog"]["playlist_references"][&key];
        if label.is_null() {
            *label = json!({"title":title,"artist":artist});
        }
        Ok((key, "reference"))
    }

    fn read_batch(&self, request: &Value) -> Result<Batch> {
        ensure!(
            self.data["catalog"].is_null() || self.data["catalog"].is_object(),
            "Unknown catalog format"
        );
        ensure!(
            self.data["catalog"]["playlist_references"].is_null()
                || self.data["catalog"]["playlist_references"].is_object(),
            "Unknown playlist reference format"
        );
        let batch: Batch = serde_json::from_value(request.clone())?;
        ensure!(
            (1..=1000).contains(&batch.items.len()),
            "Supply 1 to 1000 items"
        );
        Ok(batch)
    }

    fn destination(&mut self, name: String, request: &Value) -> Result<Destination> {
        let (mut lists, linked) = self.lists()?;
        let wanted = name.trim().to_lowercase();
        let mut matches = lists
            .iter()
            .filter(|l| l.name.trim().to_lowercase() == wanted);
        let existing = matches.next();
        ensure!(matches.next().is_none(), "Ambiguous personal playlist name");
        let private = &self.data["catalog"]["private_lists"];
        let mut locked: Vec<String> = if private.is_null() {
            vec![]
        } else {
            serde_json::from_value(private.clone())?
        };
        let before = existing.cloned();
        let prior = digest(&self.data)?;
        let seed = digest(&json!([self.profile.root(), prior, request]))?;
        let key = if let Some(list) = existing {
            ensure!(
                locked.contains(&list.key)
                    && list.key != "mine-queue"
                    && self.data["catalog"]["selecta_links"][&list.key].is_null(),
                "Choose a private, unlinked personal playlist"
            );
            list.key.clone()
        } else {
            let key = Edit::Create {
                name,
                id: None,
                ids: vec![],
                labels: Default::default(),
            }
            .apply(
                &mut lists,
                &linked,
                &self.lib,
                format!("mine-{}", &seed[..16]),
            )?;
            locked.push(key.clone());
            self.data["catalog"]["private_lists"] = json!(locked);
            key
        };
        Ok(Destination {
            lists,
            key,
            before,
            prior,
            seed,
        })
    }

    fn save_ingest(
        &self,
        app: &std::path::Path,
        prior: &str,
        result: &str,
        after: &List,
    ) -> Result<()> {
        if result != prior {
            self.save()?;
        }
        let saved = Book::open(app, &self.profile)?;
        ensure!(
            digest(&saved.data)? == result && saved.lists()?.0.contains(after),
            "Readback failed. Inspect playlists before retrying"
        );
        Ok(())
    }

    pub(super) fn ingest(
        mut self,
        app: PathBuf,
        request: Value,
        token: Option<&str>,
    ) -> Result<Value> {
        let batch = self.read_batch(&request)?;
        let Destination {
            mut lists,
            key,
            before,
            prior,
            seed,
        } = self.destination(batch.name, &request)?;
        let list = lists.iter_mut().find(|l| l.key == key).unwrap();
        let mut seen: HashSet<_> = list.ids.iter().cloned().collect();
        let mut issues = vec![];
        let mut rows = vec![];
        let initial = list.ids.len();
        for (i, item) in batch.items.iter().enumerate() {
            match self.resolve(&app, item) {
                Ok((id, kind)) => {
                    let add = seen.insert(id.clone());
                    if add {
                        list.ids.push(id.clone());
                    }
                    rows.push(json!({"position":i+1,"id":id,"kind":kind,"added":add}));
                }
                Err(e) => issues.push(json!({"position":i+1,"error":e.to_string()})),
            }
        }
        if !issues.is_empty() {
            ensure!(token.is_none(), "Unresolved rows. Preview again");
            return Ok(json!({"applied":false,"ready":false,"issues":issues,"rows":rows}));
        }
        if list.ids.len() != initial {
            list.number_rows();
        }
        let after = list.clone();
        let added = after.ids.len() - initial;
        self.data["catalog"]["playlists"] = json!(lists);
        let result = digest(&self.data)?;
        let preview = digest(&json!([self.profile.revision(), seed, result]))?;
        if let Some(t) = token {
            ensure!(t == preview, "Input or collection changed. Preview again");
            self.save_ingest(&app, &prior, &result, &after)?;
        }
        Ok(json!({
            "profile":if selecta_room::version::installed(&app) {"installed"} else {"portable"},
            "ready":true,"preview":preview,"applied":token.is_some(),"verified":token.is_some(),
            "private":true,"key":key,"before":before,"after":after,"added":added,"rows":rows,"issues":[]
        }))
    }
}

#[test]
fn ingest_keeps_repeated_rows_and_leaves_notes_out_of_the_reply() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let app = dir.path().to_owned();
    let root = app.join("Data");
    assert_eq!(selecta_room::version::data_dir(&app), root);
    fs::create_dir(&root)?;
    let profile = super::current_profile(&app)?;
    let mut book = Book::open(&app, &profile)?;
    let mut list = List {
        key: "mine-a".into(),
        name: "Mix".into(),
        ids: vec!["ref:beatport:42".into(); 2],
        ..Default::default()
    };
    list.number_rows();
    list.rows.swap(0, 1);
    let note = json!({"key": list.rows[0], "dot":[1,"writer"], "note":"private text"});
    book.data["catalog"] = json!({
        "playlists":[list], "private_lists":["mine-a"],
        "shelf":{"mine-a":{"rows":[note]}}
    });
    book.save()?;
    let batch = json!({"name":"Mix","items":[
        {"provider":"beatport","id":"42"},{"provider":"soundcloud","id":"43"}
    ]});
    let preview = book.ingest(app.clone(), batch.clone(), None)?;
    let token = preview["preview"].as_str().unwrap();
    let result = Book::open(&app, &profile)?.ingest(app.clone(), batch, Some(token))?;
    assert_eq!(result["added"], 1);
    assert_eq!(result["verified"], true);
    for reply in [preview, result] {
        assert!(!reply.to_string().contains("private text"));
    }
    let saved = Book::open(&app, &profile)?;
    let after = &saved.lists()?.0[0];
    assert_eq!(after.rows.len(), 3);
    assert_eq!(&after.rows[..2], list.rows);
    assert_eq!(saved.data["catalog"]["shelf"]["mine-a"]["rows"][0], note);
    Ok(())
}
