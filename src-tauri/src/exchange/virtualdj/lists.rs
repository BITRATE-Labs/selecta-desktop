//! Find saved lists. VirtualDJ keeps one tree per drive, splits a list over
//! the drives that hold its songs and puts the sidebar order in plain text.
use super::*;

pub(super) struct Saved {
    pub name: String,
    pub folder: Vec<String>,
    /// Where the list sits, or would sit, beside the chosen database. Its
    /// identity stays the same when a drive holds only part of it.
    pub place: PathBuf,
    pub files: Vec<PathBuf>,
    /// A directory of the same name holds this entry's children.
    pub parent: bool,
}

const MODERN: &str = "vdjfolder xml";

#[derive(Default)]
pub(super) struct Lists {
    pub saved: Vec<Saved>,
    /// Every file that decides the result, for noticing changes.
    pub sources: Vec<PathBuf>,
    pub passed: bool,
}

#[derive(Default)]
struct Child {
    name: String,
    files: BTreeMap<String, Vec<PathBuf>>,
    dirs: Vec<PathBuf>,
}

fn strip<'a>(name: &'a str, suffix: &str) -> &'a str {
    name.len()
        .checked_sub(suffix.len())
        .and_then(|at| name.split_at_checked(at))
        .filter(|(_, end)| end.eq_ignore_ascii_case(suffix))
        .map_or(name, |(name, _)| name)
}

impl Lists {
    /// Each home is on its own version of VirtualDJ, so each picks its own
    /// folder. Lists in the picked folders are then joined.
    pub fn find(homes: &[&Path]) -> Result<Self> {
        let mut picked = Vec::new();
        let mut converted = Vec::new();
        let mut place = "MyLists";
        let mut passed = false;
        for home in homes {
            for root in ["MyLists", "My Lists"] {
                let dir = home.join(root);
                let mut own = Self::default();
                own.walk(vec![dir.clone()], &dir, &mut Vec::new(), MODERN)?;
                passed |= own.passed;
                if own.saved.is_empty() {
                    continue;
                }
                if *home == homes[0] {
                    place = root;
                }
                picked.push(dir);
                let titles: HashSet<_> = own.saved.iter().map(Saved::title).collect();
                converted.push((home.join("Folders"), titles));
                break;
            }
        }
        let mut lists = Self {
            passed,
            ..Self::default()
        };
        lists.walk(picked, &homes[0].join(place), &mut Vec::new(), MODERN)?;
        // Older versions kept lists here. A home's converted copy wins.
        let first = lists.saved.len();
        lists.root(homes.iter(), "Folders", "vdjfolder", homes[0])?;
        for list in &mut lists.saved[first..] {
            let title = list.title();
            list.files.retain(|file| {
                !converted
                    .iter()
                    .any(|(dir, titles)| file.starts_with(dir) && titles.contains(&title))
            });
        }
        lists.saved.retain(|l| !l.files.is_empty());
        // Current versions leave converted and exported playlists behind.
        let old = homes
            .iter()
            .filter(|h| !h.join("MyLists").is_dir() && !h.join("My Lists").is_dir());
        lists.root(old, "Playlists", "m3u m3u8", homes[0])?;
        Ok(lists)
    }

    fn root<'a>(
        &mut self,
        homes: impl Iterator<Item = &'a &'a Path>,
        name: &str,
        kinds: &str,
        first: &Path,
    ) -> Result<()> {
        let dirs = homes.map(|h| h.join(name)).collect();
        self.walk(dirs, &first.join(name), &mut Vec::new(), kinds)
    }

    fn walk(
        &mut self,
        dirs: Vec<PathBuf>,
        place: &Path,
        folder: &mut Vec<String>,
        kinds: &str,
    ) -> Result<()> {
        ensure!(folder.len() <= 32, "VirtualDJ lists are too deeply nested");
        let mut children = BTreeMap::<String, Child>::new();
        let mut order = HashMap::<String, usize>::new();
        for dir in dirs {
            let m = match dir.symlink_metadata() {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                result => result?,
            };
            if !m.is_dir() || !ordinary(&m) {
                self.passed = true;
                continue;
            }
            for entry in fs::read_dir(&dir)? {
                let path = entry?.path();
                let m = path.symlink_metadata()?;
                if !ordinary(&m) {
                    self.passed = true;
                    continue;
                }
                let full = path.file_name().unwrap_or_default().to_string_lossy();
                if m.is_dir() {
                    // Streaming services, not lists of the user's own files.
                    if folder.is_empty() && full.eq_ignore_ascii_case("OnlineMusic") {
                        continue;
                    }
                    let name = strip(&full, ".subfolders");
                    let child = children.entry(name.to_lowercase()).or_default();
                    child.name = name.into();
                    child.dirs.push(path);
                } else if full.eq_ignore_ascii_case("order") && m.len() <= 1024 * 1024 {
                    let text = fs::read(&path)?;
                    for line in String::from_utf8_lossy(&text)
                        .trim_start_matches('\u{feff}')
                        .lines()
                    {
                        let name = strip(strip(line.trim(), ".vdjfolder"), ".subfolders");
                        let next = order.len();
                        order.entry(name.to_lowercase()).or_insert(next);
                    }
                    self.sources.push(path);
                } else if m.is_file() && kinds.split(' ').any(|k| k == extension(&path)) {
                    ensure!(
                        self.sources.len() < 25_000 && m.len() <= MAX_LIST,
                        "VirtualDJ lists exceed the import limit"
                    );
                    let name = path.file_stem().unwrap_or_default().to_string_lossy();
                    let child = children.entry(name.to_lowercase()).or_default();
                    child.name = name.into();
                    child
                        .files
                        .entry(full.to_lowercase())
                        .or_default()
                        .push(path.clone());
                    self.sources.push(path);
                }
            }
        }
        // Entries missing from the order file follow by name.
        let mut children: Vec<_> = children.into_iter().collect();
        children.sort_by_key(|(key, _)| order.get(key).copied().unwrap_or(usize::MAX));
        for (_, child) in children {
            for files in child.files.into_values() {
                self.saved.push(Saved {
                    name: child.name.clone(),
                    folder: folder.clone(),
                    place: place.join(files[0].file_name().unwrap_or_default()),
                    files,
                    parent: !child.dirs.is_empty(),
                });
            }
            if let Some(dir) = child.dirs.first() {
                let place = place.join(dir.file_name().unwrap_or_default());
                folder.push(child.name);
                self.walk(child.dirs, &place, folder, kinds)?;
                folder.pop();
            }
        }
        Ok(())
    }
}

impl Saved {
    fn title(&self) -> String {
        format!("{}/{}", self.folder.join("/"), self.name).to_lowercase()
    }

    /// `None` is a dynamic list, whose rules only VirtualDJ can run.
    pub fn rows(&self) -> Result<Option<Vec<Fields>>> {
        let mut rows = Vec::new();
        for file in &self.files {
            let Some(part) = playlist(file)? else {
                return Ok(None);
            };
            rows.extend(part);
        }
        sort(&mut rows);
        Ok(Some(rows))
    }
}

// Partial or colliding indices cannot justify reordering a saved list.
fn sort(rows: &mut [Fields]) {
    let mut seen = HashSet::new();
    if rows
        .iter()
        .all(|r| get(r, "idx").parse::<u32>().is_ok_and(|n| seen.insert(n)))
    {
        rows.sort_by_cached_key(|r| get(r, "idx").parse::<u32>().ok());
    }
}

fn playlist(file: &Path) -> Result<Option<Vec<Fields>>> {
    let mut rows = Vec::new();
    if matches!(extension(file).as_str(), "m3u" | "m3u8") {
        let base = file.parent().context("Missing playlist directory")?;
        let mut data = Vec::new();
        fs::File::open(file)?
            .take(MAX_LIST + 1)
            .read_to_end(&mut data)?;
        ensure!(data.len() as u64 <= MAX_LIST, "Playlist grew during import");
        // Old playlists can predate UTF-8.
        let text = String::from_utf8(data)
            .unwrap_or_else(|e| e.as_bytes().iter().map(|b| *b as char).collect());
        for line in text.trim_start_matches('\u{feff}').lines().map(str::trim) {
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            // Only a lookup against the database. No path from this list is opened.
            let mut resolved = PathBuf::new();
            for part in base.join(line).components() {
                match part {
                    std::path::Component::CurDir => (),
                    std::path::Component::ParentDir => {
                        resolved.pop();
                    }
                    _ => resolved.push(part),
                }
            }
            rows.push(Fields::from([(
                "path".into(),
                resolved.to_string_lossy().into_owned(),
            )]));
        }
        return Ok(Some(rows));
    }
    let Some(root) = xml(file, LIST, |raw| {
        rows.push(raw.attrs);
        Ok(())
    })?
    else {
        return Ok(None);
    };
    if get(&root, "ordered").eq_ignore_ascii_case("no") {
        for row in &mut rows {
            row.remove("idx");
        }
    }
    sort(&mut rows);
    Ok(Some(rows))
}
