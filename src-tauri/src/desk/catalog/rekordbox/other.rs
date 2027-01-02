//! A linked collection owns its own identity map. Deck reservations, background
//! preloads and library writes use the same path for every local reader.
use super::*;
use crate::exchange::{Exported, serato, virtualdj};

#[derive(Deserialize, Serialize, Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub(in crate::desk) enum Kind {
    Serato,
    VirtualDj,
    Traktor,
    Engine,
    Usb,
    Mixxx,
    Djay,
    Itunes,
    MusicBee,
    MediaMonkey,
}
impl Kind {
    /// As the library tree names it (`providerNames` in src/music.ts).
    pub(in crate::desk) fn name(self) -> &'static str {
        match self {
            Self::Serato => "Serato",
            Self::VirtualDj => "VirtualDJ",
            Self::Traktor => "Traktor Pro",
            Self::Engine => "Engine DJ",
            Self::Usb => "Rekordbox USB",
            Self::Mixxx => "Mixxx",
            Self::Djay => "djay Pro",
            Self::Itunes => "Apple Music / iTunes",
            Self::MusicBee => "MusicBee",
            Self::MediaMonkey => "MediaMonkey",
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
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
    Library(Kind, HashMap<String, String>),
}
impl Reader {
    pub(super) fn kind(&self) -> Option<Kind> {
        match self {
            Self::Rekordbox => None,
            Self::Serato { .. } => Some(Kind::Serato),
            Self::Library(kind, _) => Some(*kind),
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
    pub(in crate::desk::catalog) fn validate(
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
            Reader::Library(_, stamps) => {
                ensure!(
                    stamps.get(key).map(String::as_str) == Some(stamp),
                    "The file changed. Refresh the library and select it again."
                );
                virtualdj::validate(path, item)
            }
        }
    }
    pub(in crate::desk::catalog) fn apply(
        &self,
        key: &str,
        item: &Exported,
        row: &mut Entry,
    ) -> Result<Option<Arc<Exported>>> {
        match &self.reader {
            Reader::Rekordbox => {
                return Ok(
                    snapshot::beatgrid::apply(&self.file, &self.index, key, item, row)
                        .map(Arc::new),
                );
            }
            Reader::Serato { files, .. } => {
                let mut enriched = item.clone();
                files
                    .get(key)
                    .context("Missing Serato audio")?
                    .apply(&mut enriched, row);
                return Ok(Some(Arc::new(enriched)));
            }
            Reader::Library(_, _) => item.apply(row),
        }
        Ok(None)
    }
    pub(in crate::desk::catalog) fn previous<'a>(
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

// Probe only the applications' known library locations. A saved link
// always wins, even if its drive is offline.
fn serato_library(music: &Path, local: &Path) -> Option<PathBuf> {
    let legacy = music.join("_Serato_");
    for dir in [
        local.join("Serato/Library"),
        legacy.join("Library"),
        legacy.clone(),
    ] {
        // Only master.sqlite knows the songs on every drive.
        for name in ["master.sqlite", "root.sqlite"] {
            let file = dir.join(name);
            if available_file(&file) {
                return Some(file);
            }
        }
    }
    if available_file(&legacy.join("database V2")) {
        return Some(legacy);
    }
    for folder in ["Subcrates", "Crates"] {
        let sub = legacy.join(folder);
        if available_folder(&sub)
            && std::fs::read_dir(&sub).ok()?.flatten().any(|f| {
                f.path()
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("crate"))
                    && available_file(&f.path())
            })
        {
            return Some(legacy);
        }
    }
    None
}

fn discover(
    kind: Kind,
    music: &Path,
    docs: &Path,
    local: &Path,
    roaming: &Path,
) -> Option<PathBuf> {
    let candidates = match kind {
        Kind::Traktor => {
            let dir = docs.join("Native Instruments");
            if !available_folder(&dir) {
                return None;
            }
            return std::fs::read_dir(dir)
                .ok()?
                .flatten()
                .filter(|e| {
                    e.file_name()
                        .to_string_lossy()
                        .strip_prefix("Traktor ")
                        .is_some_and(|v| v.starts_with(|c: char| c.is_ascii_digit()))
                })
                .map(|e| e.path().join("collection.nml"))
                .filter(|p| available_file(p))
                .max_by_key(|p| p.metadata().and_then(|m| m.modified()).ok());
        }
        Kind::Engine => vec![music.join("Engine Library/Database2/m.db")],
        Kind::Usb => vec![
            music.join("PIONEER/rekordbox/export.pdb"),
            music.join("PIONEER/rekordbox/exportLibrary.db"),
        ],
        Kind::Mixxx => vec![
            local.join("Mixxx/mixxxdb.sqlite"),
            roaming.join("Mixxx/mixxxdb.sqlite"),
        ],
        Kind::Djay => vec![
            music.join("djay/djay Media Library/MediaLibrary.db"),
            music.join("djay/djay Media Library.djayMediaLibrary/MediaLibrary.db"),
        ],
        Kind::MediaMonkey => vec![
            roaming.join("MediaMonkey5/MM5.DB"),
            roaming.join("MediaMonkey/MM.DB"),
        ],
        Kind::Itunes => vec![
            music.join("iTunes/iTunes Music Library.xml"),
            music.join("iTunes/iTunes Library.xml"),
            music.join("Music/Library.xml"),
        ],
        Kind::MusicBee => vec![
            music.join("MusicBee/iTunes Music Library.xml"),
            music.join("MusicBee/MusicBee Library.xml"),
        ],
        Kind::Serato => return serato_library(music, local),
        Kind::VirtualDj => vec![local.join("VirtualDJ/database.xml")],
    };
    candidates.into_iter().find(|p| available_file(p))
}

const NOT_FOUND: &str = "No library found. Connect its drive or choose it.";

#[cfg(windows)]
fn removable(kind: Kind) -> Option<PathBuf> {
    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};
    // SAFETY: no arguments, then a NUL-terminated drive root.
    let drives = unsafe { GetLogicalDrives() };
    let mut matches = (b'D'..=b'Z')
        .filter(|d| drives & (1 << (d - b'A')) != 0)
        .filter(|d| unsafe { GetDriveTypeW([*d as u16, 58, 92, 0].as_ptr()) } == 2)
        .filter_map(|d| {
            let root = PathBuf::from(format!("{}:\\", d as char));
            discover(kind, &root, &root, &root, &root)
        });
    let first = matches.next()?;
    matches.next().is_none().then_some(first)
}

fn fingerprint(kind: Kind, file: &Path) -> Result<String> {
    if kind == Kind::VirtualDj {
        return virtualdj::fingerprint(file);
    }
    ensure!(virtualdj::local_path(file), "Choose a local library file");
    let meta = virtualdj::plain_file(file, &mut Default::default())?;
    ensure!(meta.len() > 0, "Empty library file");
    exchange::stamp(file)
}

#[cfg(windows)]
fn installed_library(kind: Kind) -> Option<PathBuf> {
    let local = dirs::data_local_dir()?;
    match kind {
        Kind::VirtualDj => virtualdj::installed_library(),
        Kind::Usb => removable(kind),
        _ => discover(
            kind,
            &dirs::audio_dir()?,
            &dirs::document_dir()?,
            &local,
            &dirs::data_dir()?,
        )
        .or_else(|| match kind {
            Kind::Engine => removable(kind),
            Kind::Serato => serato::installed().into_iter().next(),
            _ => None,
        }),
    }
}
#[cfg(not(windows))]
fn installed_library(_: Kind) -> Option<PathBuf> {
    None
}

impl Desk {
    fn select_other(
        &self,
        kind: Kind,
        method: &str,
        custom: bool,
    ) -> Result<Option<(PathBuf, Option<PathBuf>)>> {
        if matches!(method, "refresh" | "reopen" | "check") {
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
            (_, "detected") => {
                if !self.discovery.personal || self.root.join(".isolated").exists() {
                    return Ok(None);
                }
                {
                    let data = self.data.lock();
                    if data.catalog.removed_sources.contains(&kind)
                        || data.catalog.collections.contains_key(&kind)
                    {
                        return Ok(None);
                    }
                }
                if test {
                    discover(kind, &fixtures, &fixtures, &fixtures, &fixtures)
                } else {
                    installed_library(kind)
                }
            }
            // The user asked, so look again even after a link was removed.
            (_, "find") => Some(
                if test {
                    discover(kind, &fixtures, &fixtures, &fixtures, &fixtures)
                } else {
                    installed_library(kind)
                }
                .context(NOT_FOUND)?,
            ),
            (Kind::Serato, "folder") if test => Some(fixtures.join("_Serato_")),
            (Kind::Serato, "folder") => rfd::FileDialog::new()
                .set_title("Choose your _Serato_ folder")
                .pick_folder(),
            (Kind::Serato, "file") if test => Some(fixtures.join("Single.crate")),
            (Kind::Serato, "file") => rfd::FileDialog::new()
                .set_title("Choose master.sqlite, database V2 or one crate")
                .add_filter("Serato files", &["crate", "scrate", "sqlite"])
                .add_filter("All files", &["*"])
                .pick_file(),
            (Kind::VirtualDj, "file") if test => Some(fixtures.join("VirtualDJ/database.xml")),
            (Kind::VirtualDj, "file") => rfd::FileDialog::new()
                .set_title("Choose VirtualDJ database.xml")
                .add_filter("VirtualDJ database", &["xml"])
                .pick_file(),
            (_, "file") if test => discover(kind, &fixtures, &fixtures, &fixtures, &fixtures),
            (_, "file") => {
                let exts: &[&str] = match kind {
                    Kind::Traktor => &["nml"],
                    Kind::Mixxx => &["sqlite"],
                    Kind::Usb => &["pdb", "db"],
                    Kind::Itunes | Kind::MusicBee => &["xml"],
                    Kind::Djay => &["db", "csv"],
                    _ => &["db"],
                };
                rfd::FileDialog::new()
                    .add_filter("Music library", exts)
                    .pick_file()
            }
            _ => bail!("Choose a supported collection"),
        };
        let Some(file) = selected else {
            return Ok(None);
        };
        if kind != Kind::Serato {
            return Ok(Some((file, None)));
        }
        let volume = if test {
            Some(fixtures)
        } else if custom {
            rfd::FileDialog::new()
                .set_title("Choose the drive or folder that holds the music")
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
                let newly_removed = data.catalog.removed_sources.insert(kind);
                if let Err(e) = self.store_with_samples(&mut data) {
                    if newly_removed {
                        data.catalog.removed_sources.remove(&kind);
                    }
                    data.catalog.collections.insert(kind, old);
                    self.follow_samples(&mut data);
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
        if method == "check" {
            let current = self.native.others.lock().get(&kind).cloned();
            if let Some(current) = current {
                let observed = if kind == Kind::Serato {
                    serato::fingerprint(
                        &file,
                        volume.as_deref().context("Choose the music drive")?,
                    )?
                } else {
                    fingerprint(kind, &file)?
                };
                if current.file == file && current.stamp == observed {
                    return Ok(Value::Null);
                }
            }
        }
        self.import_job(false, || {
            // A manual choice may have completed while discovery checked disk.
            if method == "detected" {
                let data = self.data.lock();
                if data.catalog.collections.contains_key(&kind)
                    || data.catalog.removed_sources.contains(&kind)
                {
                    return Ok(Value::Null);
                }
            }
            if method == "check"
                && self
                    .data
                    .lock()
                    .catalog
                    .collections
                    .get(&kind)
                    .is_none_or(|c| c.link.file != file)
            {
                return Ok(Value::Null);
            }
            self.importing.lock().provider = Some(kind);
            let progress = |i, n| self.advance_import(i, n);
            let (mut index, stamp, reader) = match kind {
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
                        artwork: Default::default(),
                        provider_grids: Default::default(),
                        smart: 0,
                        skipped_refs: link.skipped_refs,
                        unread: link.unread,
                    };
                    (index, link.stamp, Reader::Serato { volume, files })
                }
                _ => {
                    let stamp = fingerprint(kind, &file)?;
                    let mut index = match kind {
                        Kind::VirtualDj => virtualdj::read(&file, progress),
                        Kind::Traktor => exchange::traktor::read(&file, progress),
                        Kind::Engine => exchange::engine_dj::read(&file, progress),
                        Kind::Usb => exchange::usb::read(&file, progress),
                        Kind::Mixxx => exchange::mixxx::read(&file, progress),
                        Kind::MediaMonkey => exchange::mediamonkey::read(&file, progress),
                        Kind::Itunes => exchange::itunes::read(&file, "itunes", progress),
                        Kind::MusicBee => exchange::itunes::read(&file, "musicbee", progress),
                        Kind::Djay => exchange::djay::read(&file, progress),
                        Kind::Serato => unreachable!(),
                    }?;
                    let mut checked = Default::default();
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
                            .map(Path::new)
                            .filter(|p| {
                                virtualdj::local_path(p)
                                    && virtualdj::plain_file(p, &mut checked).is_ok()
                            })
                            .and_then(|p| exchange::stamp(p).ok())
                        else {
                            row.issue = "Reconnect the music drive and refresh.".into();
                            continue;
                        };
                        stamps.insert(key.clone(), time);
                    }
                    ensure!(
                        fingerprint(kind, &file)? == stamp,
                        "The library changed while reading. Refresh and try again."
                    );
                    (index, stamp, Reader::Library(kind, stamps))
                }
            };
            let dropped = exchange::leftovers::drop_from(&mut index.items, &mut index.lists);
            let missing = index.items.values().filter(|i| !i.issue.is_empty()).count();
            progress(1, 1)?;
            let edition = Arc::new(Edition {
                reader,
                index,
                stamp,
                file,
                missing,
                dropped,
                epoch: self.native.next.fetch_add(1, Ordering::Relaxed) + 1,
                packed: Default::default(),
                known: Default::default(),
                references: Default::default(),
            });
            edition.pack();
            let summary = edition.summary();
            self.install_index(edition, false)?;
            self.clear_previews();
            Ok(summary)
        })
    }
}

#[cfg(test)]
mod discovery_tests {
    use super::*;
    #[test]
    fn finds_only_expected_library_files() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        for (kind, relative) in [
            (
                Kind::Traktor,
                "Native Instruments/Traktor 4.1.0/collection.nml",
            ),
            (Kind::Mixxx, "Mixxx/mixxxdb.sqlite"),
            (Kind::MediaMonkey, "MediaMonkey5/MM5.DB"),
            (Kind::Engine, "Engine Library/Database2/m.db"),
            (Kind::Usb, "PIONEER/rekordbox/export.pdb"),
            (Kind::Djay, "djay/djay Media Library/MediaLibrary.db"),
            (Kind::Itunes, "iTunes/iTunes Music Library.xml"),
            (Kind::MusicBee, "MusicBee/iTunes Music Library.xml"),
        ] {
            assert!(discover(kind, root, root, root, root).is_none());
            let file = root.join(relative);
            std::fs::create_dir_all(file.parent().unwrap())?;
            std::fs::write(&file, "fixture")?;
            assert_eq!(discover(kind, root, root, root, root), Some(file));
        }
        Ok(())
    }
    #[test]
    fn serato_skips_empty_folders_and_prefers_the_current_database() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let old = root.join("_Serato_");
        let crates = old.join("Subcrates");
        std::fs::create_dir_all(&crates)?;
        std::fs::write(crates.join("readme.txt"), "")?;
        assert!(serato_library(root, root).is_none());
        std::fs::write(crates.join("Test.CRATE"), "")?;
        assert_eq!(serato_library(root, root), Some(old.clone()));
        let modern = root.join("Serato/Library/root.sqlite");
        std::fs::create_dir_all(modern.parent().unwrap())?;
        std::fs::write(&modern, "")?;
        assert_eq!(serato_library(root, root), Some(modern.clone()));
        let whole = modern.with_file_name("master.sqlite");
        std::fs::write(&whole, "")?;
        assert_eq!(serato_library(root, root), Some(whole));
        Ok(())
    }
}
