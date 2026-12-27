//! The page can reuse its last sorted song list. Only it holds those rows.
use super::*;

/// Fresh clients and large imports get a complete snapshot. A single load,
/// correction or removal only needs the affected rows and their positions.
/// A page that missed a reply supplies an older version and starts fresh.
#[derive(Default)]
pub(super) struct Displayed {
    generation: Option<u64>,
    order: Vec<Id>,
    changed: HashSet<Id>,
}

impl Displayed {
    pub(super) fn invalidate(&mut self) {
        self.generation = None;
        self.changed.clear();
        self.order.clear();
    }

    pub(super) fn changed(&mut self, id: Id) {
        if self.generation.is_some() {
            self.changed.insert(id);
            if self.changed.len() > 32 {
                self.invalidate();
            }
        }
    }

    pub(super) fn include(
        &mut self,
        lib: &Library,
        generation: u64,
        request: &Value,
        reply: &mut Value,
    ) {
        let Some(base) = request.get("song_version") else {
            reply["songs"] = json!(lib.list());
            return;
        };
        let current = self.generation.is_some() && self.generation == base.as_u64();
        if !current || !self.patch(lib, reply) {
            let songs = lib.list();
            self.order = songs.iter().map(|s| s.id).collect();
            reply["songs"] = json!(songs);
        }
        self.generation = Some(generation);
        self.changed.clear();
    }

    fn patch(&mut self, lib: &Library, reply: &mut Value) -> bool {
        let entries = lib.entries.read();
        let mut rows = Vec::new();
        let mut positions = Vec::new();
        if !self.changed.is_empty() {
            if self.changed.len() == 1 {
                let changed = self.changed.iter().next().unwrap();
                self.order.retain(|id| id != changed);
            } else {
                self.order.retain(|id| !self.changed.contains(id));
            }
            for row in self.changed.iter().filter_map(|id| entries.get(id)) {
                let key = row.label().to_lowercase();
                let at = self.order.partition_point(|id| {
                    entries
                        .get(id)
                        .is_some_and(|e| e.label().to_lowercase() <= key)
                });
                self.order.insert(at, row.id);
                positions.push(at);
                rows.push(row);
            }
        }
        if self.order.len() != entries.len() {
            return false;
        }
        reply["song_patch"] = json!({"remove": self.changed, "positions": positions});
        reply["songs"] = json!(rows);
        true
    }
}
