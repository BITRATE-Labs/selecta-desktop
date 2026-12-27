//! Match website entries to the local playlist without sending local row
//! keys, folder names, playlist ownership or edits to the website.
use super::*;
use std::collections::VecDeque;

type Keys = HashMap<String, String>;

impl Requested {
    pub(super) fn check_rows(&self) -> Result<()> {
        let ids: HashSet<_> = self.ids.iter().collect();
        let mut entries = HashSet::new();
        ensure!(
            self.files
                .iter()
                .all(|(id, f)| ids.contains(id) && remote_id(f))
                && self.rows.iter().all(|(entry, id)| remote_id(entry)
                    && ids.contains(id)
                    && entries.insert(entry)),
            "Check the playlist preview"
        );
        Ok(())
    }

    fn target<'a>(&self, cat: &'a Catalog, name: &str) -> Result<Option<&'a List>> {
        let name = name.to_lowercase();
        let mut matching = cat.playlists.iter().filter(|l| {
            self.expected_key
                .as_ref()
                .map_or_else(|| l.name.to_lowercase() == name, |key| key == &l.key)
        });
        let list = matching.next();
        ensure!(
            matching.next().is_none(),
            "Choose a distinct local playlist name"
        );
        Ok(list)
    }
    pub(super) fn review(
        &self,
        cat: &Catalog,
        name: &str,
        member: &Option<String>,
    ) -> Result<(Edit, Keys)> {
        let Some(list) = self.target(cat, name)? else {
            ensure!(
                self.expected.is_none() && self.expected_key.is_none(),
                "The local playlist changed. Review the new order first."
            );
            return Ok((
                Edit::Create {
                    name: name.to_owned(),
                    id: None,
                    ids: self.ids.iter().map(Id::to_string).collect(),
                    labels: Default::default(),
                },
                Keys::new(),
            ));
        };
        ensure!(
            list.key != "mine-queue"
                && self.expected.as_ref() == Some(&list.ids)
                && list.name == name
                && self
                    .expected_rows
                    .as_ref()
                    .is_none_or(|rows| rows == &list.rows),
            "The local playlist changed. Review the new order first."
        );
        let mut prior = Keys::new();
        if let Some(saved) = cat.selecta_links.get(&list.key)
            && &saved.member == member
            && saved.source == self.source
        {
            ensure!(
                self.revision >= saved.revision,
                "Refresh the newer playlist before saving"
            );
            let current = list.rows.iter().zip(&list.ids).collect::<HashMap<_, _>>();
            for (entry, id) in &saved.rows {
                if let Some(row) = saved.keys.get(entry)
                    && current.get(row) == Some(&id)
                {
                    prior.insert(entry.clone(), row.clone());
                }
            }
        }
        Ok((
            Edit::Replace {
                key: list.key.clone(),
                ids: self.ids.clone(),
            },
            prior,
        ))
    }
}

pub(super) fn pair(list: &mut List, rows: &[Row], prior: &Keys) -> Result<Keys> {
    list.number_rows();
    let mut positions: HashMap<_, VecDeque<usize>> = HashMap::new();
    for (i, id) in list.ids.iter().enumerate() {
        positions.entry(id).or_default().push_back(i);
    }
    let mut keys = Keys::new();

    let mut assigned = Vec::new();
    for (entry, id) in rows {
        let i = positions
            .get_mut(id)
            .and_then(VecDeque::pop_front)
            .context("Check the playlist preview")?;
        assigned.push((entry, i));
    }
    // Reserve the exact keys before assigning unmatched occurrences. This
    // matters when the first of two copies disappears on the other computer.
    let held: HashSet<_> = assigned
        .iter()
        .filter_map(|(entry, _)| prior.get(*entry))
        .collect();
    for key in &mut list.rows {
        if held.contains(key) {
            key.clear();
        }
    }
    for (entry, i) in &assigned {
        if let Some(row) = prior.get(*entry) {
            list.rows[*i] = row.clone();
        }
    }
    list.number_rows();
    for (entry, i) in assigned {
        keys.insert(entry.clone(), list.rows[i].clone());
    }
    Ok(keys)
}
impl Sent {
    fn keeps_private(&self, cat: &Catalog, item: &SentItem, id: Id) -> bool {
        let Some(link) = cat.selecta_links.get(&self.key) else {
            return false;
        };
        link.member == cat.selecta_owner
            && self.crate_id.as_ref() == Some(&link.source)
            && link.rows.iter().any(|(entry, track)| {
                Some(entry) == item.entry_id.as_ref() && *track == id.to_string()
            })
            && cat
                .selecta_files
                .get(&id.to_string())
                .is_some_and(|file| item.target["fileId"] == *file)
    }
    pub(super) fn review(&self, cat: &Catalog, member: &str) -> Result<()> {
        let list = cat
            .lists()
            .find(|l| l.key == self.key)
            .context("The local playlist changed. Review it first.")?;
        ensure!(
            self.key != "mine-queue" && !cat.is_private(&self.key),
            "Private playlists stay on this computer"
        );
        if let Some(link) = cat.selecta_links.get(&self.key)
            && let Some(source) = &self.crate_id
        {
            ensure!(
                link.member.as_deref() == Some(member) && &link.source == source,
                "Review this playlist again"
            );
        }
        let available = list.rows.iter().zip(&list.ids).collect::<HashMap<_, _>>();
        for item in &self.items {
            if let Some(id) = item.id {
                // Restored files start private. A reorder may refer to
                // an existing occurrence, but cannot add another one.
                if cat.protected(id) {
                    ensure!(
                        self.keeps_private(cat, item, id),
                        "Private tracks stay on this computer"
                    );
                }
                if let Some(row) = &item.local_row {
                    ensure!(
                        available.get(row) == Some(&&id.to_string()),
                        "The local playlist changed. Review it first."
                    );
                }
            } else {
                ensure!(
                    item.entry_id.is_some() && self.crate_id.is_some(),
                    "Review this playlist again"
                );
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_surviving_repeat_keeps_its_own_notes() {
        let mut list = List {
            ids: vec!["a".into(), "a".into()],
            ..Default::default()
        };
        let before = pair(
            &mut list,
            &[("first".into(), "a".into()), ("second".into(), "a".into())],
            &Keys::new(),
        )
        .unwrap();
        list.ids.truncate(1);
        let kept = pair(&mut list, &[("second".into(), "a".into())], &before).unwrap();
        assert_eq!(kept["second"], before["second"]);
        assert_eq!(list.rows, [before["second"].clone()]);
    }
}
