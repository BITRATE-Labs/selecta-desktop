//! Private library labels. The imported Genre field and the audio stay intact.
use super::*;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tag {
    pub id: String,
    pub name: String,
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
}

#[derive(Default, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct TagLibrary {
    pub revision: u64,
    pub definitions: Vec<Tag>,
    pub assigned: BTreeMap<String, BTreeSet<String>>,
}

#[derive(Deserialize)]
pub struct Target {
    pub key: String,
    /// Earlier exact linked row and path keys, now resolved to this file.
    #[serde(default)]
    pub aliases: Vec<String>,
}

#[derive(Deserialize)]
pub struct Change {
    revision: u64,
    definitions: Vec<Tag>,
    #[serde(default)]
    pub tracks: Vec<Target>,
    #[serde(default)]
    add: BTreeSet<String>,
    #[serde(default)]
    remove: BTreeSet<String>,
}

fn linked(key: &str) -> bool {
    key.starts_with('[')
        && key.len() <= 140_000
        && serde_json::from_str::<(String, String)>(key)
            .is_ok_and(|(source, path)| !source.is_empty() && !path.is_empty())
}

fn validate(definitions: &[Tag]) -> Result<BTreeSet<&str>> {
    ensure!(definitions.len() <= 2048, "This library has too many tags");
    let mut names = BTreeSet::new();
    let mut by_id = BTreeMap::new();
    for tag in definitions {
        ensure!(
            !tag.id.is_empty()
                && tag.id.len() <= 64
                && tag
                    .id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                && by_id.insert(tag.id.as_str(), tag).is_none(),
            "Each tag needs its own ID"
        );
        ensure!(
            !tag.name.is_empty()
                && tag.name.trim() == tag.name
                && tag.name.chars().count() <= 64
                && !tag.name.chars().any(char::is_control),
            "Give each tag a name up to 64 characters long"
        );
        ensure!(
            names.insert(tag.name.to_lowercase()),
            "A tag already has that name"
        );
        ensure!(
            tag.color.len() == 7
                && tag.color.starts_with('#')
                && tag.color[1..].bytes().all(|b| b.is_ascii_hexdigit()),
            "Choose a color for each tag"
        );
    }
    let mut checked = BTreeSet::new();
    for tag in definitions {
        let mut path = BTreeSet::new();
        let mut node = tag;
        while !checked.contains(node.id.as_str()) {
            ensure!(
                path.insert(node.id.as_str()),
                "A tag cannot be its own ancestor"
            );
            let Some(parent) = &node.parent else {
                break;
            };
            node = by_id
                .get(parent.as_str())
                .context("Choose a parent tag that still exists")?;
        }
        checked.extend(path);
    }
    Ok(checked)
}
impl TagLibrary {
    /// Build the entire batch before replacing the saved version. The UI
    /// only sends the changed memberships, preserving mixed selections.
    pub fn apply(&self, change: Change) -> Result<Self> {
        ensure!(
            self.revision == change.revision,
            "Tags changed elsewhere. Open Tags again to see the latest changes."
        );
        let known = validate(&change.definitions)?;
        ensure!(
            change.add.is_disjoint(&change.remove)
                && change
                    .add
                    .union(&change.remove)
                    .all(|id| known.contains(id.as_str())),
            "Select a current tag to add or remove"
        );
        let mut assigned = self.assigned.clone();
        let mut touched = BTreeSet::new();
        for track in change.tracks {
            let key = track.key;
            let file = Id::try_from(key.clone())
                .is_ok_and(|id| id.to_string() == key && id != Id::default());
            ensure!(file || linked(&key), "Choose a library track");
            ensure!(
                touched.insert(key.clone()),
                "A track appears twice in this selection"
            );
            let mut set = assigned.remove(&key).unwrap_or_default();
            for alias in track.aliases {
                ensure!(
                    file && linked(&alias) && touched.insert(alias.clone()),
                    "A linked track has changed. Open Tags again."
                );
                if let Some(old) = assigned.remove(&alias) {
                    set.extend(old);
                }
            }
            set.retain(|id| !change.remove.contains(id));
            set.extend(change.add.iter().cloned());
            assigned.insert(key, set);
        }
        assigned.retain(|_, set| {
            set.retain(|id| known.contains(id.as_str()));
            !set.is_empty()
        });
        Ok(Self {
            revision: self
                .revision
                .checked_add(1)
                .context("Tag revision overflow")?,
            definitions: change.definitions,
            assigned,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn edit(lib: &TagLibrary, updates: Value) -> Result<TagLibrary> {
        let mut change = json!({"revision": lib.revision,"definitions":lib.definitions});
        change
            .as_object_mut()
            .unwrap()
            .extend(updates.as_object().unwrap().clone());
        lib.apply(serde_json::from_value(change)?)
    }
    fn tags() -> Value {
        json!([
            {"id":"main","name":"DnB","color":"#40efd9"},
            {"id":"a","name":"Jungle","color":"#FF70AE","parent":"main"},
            {"id":"b","name":"Liquid","color":"#235cdf","parent":"main"}
        ])
    }
    #[test]
    fn batch_changes_are_additive_and_reject_stale_dialogs() -> Result<()> {
        let one = "a".repeat(64);
        let two = "b".repeat(64);
        let old = TagLibrary::default();
        let first = edit(
            &old,
            json!({"definitions":tags(),"tracks":[{"key":one}],"add":["a"]}),
        )?;
        let mut next = edit(
            &first,
            json!({"tracks":[{"key":one},{"key":two}],"add":["b"]}),
        )?;
        assert_eq!(next.assigned[&one].len(), 2);
        assert_eq!(next.assigned[&two].len(), 1);
        assert_eq!(first.assigned[&one].len(), 1);
        assert!(edit(&next, json!({"revision":0,"definitions":[]})).is_err());
        let mut defs = tags();
        defs[1]["name"] = json!("Deep Jungle");
        defs.as_array_mut().unwrap().pop();
        next = edit(&next, json!({"definitions":defs}))?;
        assert!(next.assigned[&one].contains("a"));
        assert!(!next.assigned.contains_key(&two));
        assert_eq!(next, serde_json::from_value(serde_json::to_value(&next)?)?);
        assert!(edit(&next, json!({"definitions":[]}))?.assigned.is_empty());
        Ok(())
    }
    #[test]
    fn binding_a_linked_row_preserves_other_tags_and_allows_removal() -> Result<()> {
        let key = "a".repeat(64);
        let row = json!(["source-1", "album/track.wav"]).to_string();
        let first = edit(
            &TagLibrary::default(),
            json!({"definitions":tags(),"tracks":[{"key":row}],"add":["a","b"]}),
        )?;
        let next = edit(
            &first,
            json!({"tracks":[{"key":key,"aliases":[row]}],"remove":["a"]}),
        )?;
        assert_eq!(next.assigned.len(), 1);
        assert_eq!(next.assigned[&key], BTreeSet::from([String::from("b")]));
        Ok(())
    }
    #[test]
    fn bad_labels_and_parent_loops_leave_the_saved_set_intact() -> Result<()> {
        let lib = edit(&TagLibrary::default(), json!({"definitions":tags()}))?;
        for (field, value) in [
            ("name", ""),
            ("name", " dNB "),
            ("name", "liQUid"),
            ("color", "red"),
            ("color", "#eeeeeg"),
            ("parent", "missing"),
            ("parent", "a"),
            ("id", "b"),
        ] {
            let mut defs = tags();
            defs[1][field] = json!(value);
            assert!(edit(&lib, json!({"definitions":defs})).is_err());
        }
        let mut defs = tags();
        defs[0]["parent"] = json!("b");
        assert!(edit(&lib, json!({"definitions":defs})).is_err());
        let key = "a".repeat(64);
        assert!(edit(&lib, json!({"tracks":[{"key":key}],"add":["missing"]})).is_err());
        assert!(
            edit(
                &lib,
                json!({"tracks":[{"key":key}],"add":["a"],"remove":["a"]})
            )
            .is_err()
        );
        assert!(edit(&lib, json!({"tracks":[{"key":"bad"}],"add":["a"]})).is_err());
        Ok(())
    }
}
