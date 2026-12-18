//! A linked collection owns its own identity map. Deck reservations, background
//! preloads and library writes use the same path for every local reader.
use super::*;
use crate::exchange::{Exported, serato, virtualdj};

#[derive(Deserialize, Serialize, Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub(in crate::desk) enum Kind {
    Serato,
    VirtualDj,
}

#[derive(Serialize, Deserialize)]
pub(in crate::desk) struct Collection {
    pub link: Linked,
    pub ids: HashMap<String, Binding>,
    pub volume: Option<PathBuf>,
}

pub(super) enum Reader {
    Rekordbox,
    Serato {
        volume: PathBuf,
        files: HashMap<String, serato::Local>,
    },
    VirtualDj(HashMap<String, String>),
}
impl Reader {
    pub(super) fn kind(&self) -> Option<Kind> {
        match self {
            Self::Rekordbox => None,
            Self::Serato { .. } => Some(Kind::Serato),
            Self::VirtualDj(_) => Some(Kind::VirtualDj),
        }
    }
    pub(super) fn volume(&self) -> Option<PathBuf> {
        match self {
            Self::Serato { volume, .. } => Some(volume.clone()),
            _ => None,
        }
    }
}
impl Edition {
    pub(super) fn validate(
        &self,
        key: &str,
        item: &Exported,
        path: &Path,
        stamp: &str,
    ) -> Result<()> {
        match &self.reader {
            Reader::Rekordbox => Ok(()),
            Reader::Serato { files, .. } => files
                .get(key)
                .context("Reopen this Serato crate")?
                .validate(path, stamp),
            Reader::VirtualDj(stamps) => {
                ensure!(
                    stamps.get(key).map(String::as_str) == Some(stamp),
                    "The file changed. Refresh VirtualDJ and select it again."
                );
                virtualdj::validate(path, item)
            }
        }
    }
    pub(super) fn apply(
        &self,
        key: &str,
        item: &Exported,
        row: &mut Entry,
    ) -> Result<Option<Arc<Exported>>> {
        match &self.reader {
            Reader::Rekordbox => snapshot::beatgrid::apply(&self.file, &self.index, key, item, row),
            Reader::Serato { files, .. } => {
                let mut enriched = item.clone();
                files
                    .get(key)
                    .context("Missing Serato audio")?
                    .apply(&mut enriched, row);
                return Ok(Some(Arc::new(enriched)));
            }
            Reader::VirtualDj(_) => item.apply(row),
        }
        Ok(None)
    }
    pub(super) fn previous<'a>(
        &self,
        cat: &'a Catalog,
    ) -> Option<(&'a Linked, &'a HashMap<String, Binding>)> {
        if let Some(kind) = self.reader.kind() {
            cat.collections.get(&kind).map(|c| (&c.link, &c.ids))
        } else {
            cat.linked.as_ref().map(|s| (s, &cat.native_ids))
        }
    }
    pub(super) fn bindings(&self, cat: &Catalog) -> HashMap<String, Binding> {
        self.previous(cat)
            .filter(|(link, _)| link.file == self.file)
            .map(|(_, ids)| ids.clone())
            .unwrap_or_default()
    }
    pub(super) fn install(
        &self,
        cat: &mut Catalog,
        source: Option<Collection>,
    ) -> Option<Collection> {
        if let Some(kind) = self.reader.kind() {
            match source {
                Some(source) => cat.collections.insert(kind, source),
                None => cat.collections.remove(&kind),
            }
        } else {
            let old = cat.linked.take();
            let ids = std::mem::take(&mut cat.native_ids);
            if let Some(source) = source {
                cat.linked = Some(source.link);
                cat.native_ids = source.ids;
            }
            old.map(|link| Collection {
                link,
                ids,
                volume: None,
            })
        }
    }
}

impl Source {
    pub(in crate::desk) fn other_summary(&self) -> Value {
        let current = self.others.lock();
        json!(
            current
                .iter()
                .map(|(k, v)| (k, v.summary()))
                .collect::<BTreeMap<_, _>>()
        )
    }
}

impl Desk {
    fn select_other(
        &self,
        kind: Kind,
        method: &str,
        custom: bool,
    ) -> Result<Option<(PathBuf, Option<PathBuf>)>> {
        if method == "refresh" || method == "reopen" {
            let data = self.data.lock();
            let prior = data
                .catalog
                .collections
                .get(&kind)
                .context("Choose the library first")?;
            return Ok(Some((prior.link.file.clone(), prior.volume.clone())));
        }
        let test = !self.qa.is_empty();
        let fixtures = self.root.join("Imports");
        let selected = match (kind, method) {
            (Kind::Serato, "folder") if test => Some(fixtures.join("_Serato_")),
            (Kind::Serato, "folder") => rfd::FileDialog::new()
                .set_title("Choose _Serato_, Subcrates or Crates")
                .pick_folder(),
            (Kind::Serato, "file") if test => Some(fixtures.join("Single.crate")),
            (Kind::Serato, "file") => rfd::FileDialog::new()
                .set_title("Choose a crate, database V2 or a closed Serato library")
                .add_filter("Crates and libraries", &["crate", "sqlite"])
                .add_filter("All files", &["*"])
                .pick_file(),
            (Kind::VirtualDj, "file") if test => Some(fixtures.join("VirtualDJ/database.xml")),
            (Kind::VirtualDj, "file") => rfd::FileDialog::new()
                .set_title("Choose VirtualDJ database.xml")
                .add_filter("VirtualDJ database", &["xml"])
                .pick_file(),
            _ => bail!("Choose a supported collection"),
        };
        let Some(file) = selected else {
            return Ok(None);
        };
        if kind == Kind::VirtualDj {
            return Ok(Some((file, None)));
        }
        let volume = if test {
            Some(fixtures)
        } else if custom {
            rfd::FileDialog::new()
                .set_title("Choose the original music drive or its backup folder")
                .pick_folder()
        } else {
            file.ancestors().last().map(Path::to_owned)
        };
        Ok(volume.map(|v| (file, Some(v))))
    }

    pub(in crate::desk::catalog) fn other_library(&self, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        let kind: Kind = field(v, "provider")?;
        let method = field::<String>(v, "method")?;
        if method == "disconnect" {
            return self.import_job(false, || {
                let _select = self.native.resolving.lock();
                let _writer = self.files.lock();
                let mut data = self.data.lock();
                let old = data
                    .catalog
                    .collections
                    .remove(&kind)
                    .context("Already disconnected")?;
                if let Err(e) = self
                    .collection_bytes(&mut data)
                    .and_then(|b| self.store_collection(b))
                {
                    data.catalog.collections.insert(kind, old);
                    return Err(e);
                }
                self.native.others.lock().remove(&kind);
                self.generation.fetch_add(1, Ordering::Relaxed);
                drop(data);
                self.clear_previews();
                Ok(json!({"removed":true}))
            });
        }
        let Some((file, volume)) = self.select_other(kind, &method, v["otherDrive"] == true)?
        else {
            return Ok(Value::Null);
        };
        self.import_job(false, || {
            self.importing.lock().provider = Some(kind);
            let progress = |i, n| self.advance_import(i, n);
            let (index, stamp, reader) = match kind {
                Kind::Serato => {
                    let volume = volume.context("Choose the music drive")?;
                    let (link, files) = serato::browse(&file, &volume, progress)?.split();
                    let index = Index {
                        schema: 1,
                        folders: link.outline.len(),
                        items: link.items,
                        lists: link.lists,
                        outline: link.outline,
                        analysis: Default::default(),
                        provider_grids: Default::default(),
                        smart: 0,
                        skipped_refs: link.skipped_refs,
                    };
                    (index, link.stamp, Reader::Serato { volume, files })
                }
                Kind::VirtualDj => {
                    let stamp = virtualdj::fingerprint(&file)?;
                    let mut index = virtualdj::read(&file, progress)?;
                    let mut stamps = HashMap::new();
                    let count = index.items.len();
                    for (i, (key, row)) in index.items.iter_mut().enumerate() {
                        if i.is_multiple_of(256) {
                            progress(i, count)?
                        }
                        if !row.issue.is_empty() {
                            continue;
                        }
                        let Some(time) = row
                            .fields
                            .get("Location")
                            .and_then(|p| exchange::stamp(Path::new(p)).ok())
                        else {
                            row.issue = "Reconnect the music drive and refresh.".into();
                            continue;
                        };
                        stamps.insert(key.clone(), time);
                    }
                    ensure!(
                        virtualdj::fingerprint(&file)? == stamp,
                        "VirtualDJ changed while reading. Refresh and try again."
                    );
                    (index, stamp, Reader::VirtualDj(stamps))
                }
            };
            let missing = index.items.values().filter(|i| !i.issue.is_empty()).count();
            let buffer = compressed(&index)?;
            progress(1, 1)?;
            let edition = Arc::new(Edition {
                reader,
                index,
                stamp,
                file,
                missing,
                epoch: self.native.next.fetch_add(1, Ordering::Relaxed) + 1,
                buffer,
                known: Default::default(),
                references: Default::default(),
            });
            let summary = edition.summary();
            self.install_index(edition, false)?;
            self.clear_previews();
            Ok(summary)
        })
    }
}
