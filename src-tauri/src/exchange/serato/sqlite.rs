//! Serato 4 and 5 keep one SQLite library. `master.sqlite` joins every drive
//! and holds the history. `root.sqlite` has only the computer's own drive.
//! Cues, loops and grids stay in the music files.
use super::*;
use crate::exchange::sqlite::Db;
#[cfg(test)]
pub(super) use crate::exchange::sqlite::synthetic;
use std::collections::HashSet;

/// The part of the library that holds the DJ's own songs and crates. The
/// others show iTunes, streaming services, samples and plugins.
const OWN: &str = "Serato Library";
const LONGEST: i32 = 1024 * 1024;

struct Crate {
    parent: Option<i64>,
    name: String,
    order: Option<i64>,
    space: Option<i64>,
    heading: bool,
    rows: Vec<(i64, i64)>,
}

fn id(raw: &str) -> Result<i64> {
    raw.parse::<i64>()
        .context("Unrecognized Serato row identifier")
}

fn optional(raw: &str) -> Result<Option<i64>> {
    if raw.is_empty() {
        Ok(None)
    } else {
        id(raw).map(Some)
    }
}

/// The tag columns of a table that holds songs, as a query and as labels.
struct Tags {
    query: String,
    labels: Vec<&'static str>,
}

impl Tags {
    fn new(columns: &HashSet<String>) -> Self {
        let mut tags = Self {
            query: String::new(),
            labels: Vec::new(),
        };
        for (column, label) in [
            ("name", "Name"),
            ("artist", "Artist"),
            ("album", "Album"),
            ("genre", "Genre"),
            ("key", "Tonality"),
            ("bpm", "AverageBpm"),
            ("label", "Label"),
            ("composer", "Composer"),
            ("remixer", "Remixer"),
            ("comments", "Comments"),
            ("grouping", "Grouping"),
            ("year", "Year"),
            ("track_number", "TrackNumber"),
            ("length_ms", "TotalTime"),
            ("time_added", "DateAdded"),
            ("dj_play_count", "PlayCount"),
            ("rating", "Rating"),
            ("color", "Colour"),
        ] {
            if columns.contains(column) {
                tags.query.push_str(&format!(",[{column}]"));
                tags.labels.push(label);
            }
        }
        tags
    }

    fn fields(&self, row: &[String]) -> Fields {
        let mut fields = Fields::new();
        for (label, value) in self.labels.iter().zip(row) {
            let number = value.parse::<f64>().ok();
            let value = match *label {
                "AverageBpm" => number
                    .filter(|n| (30.0..=360.0).contains(n))
                    .map(|_| value.clone()),
                "PlayCount" => value.parse::<u32>().ok().map(|n| n.to_string()),
                "TotalTime" => number
                    .filter(|n| *n > 0.0)
                    .map(|n| (n / 1000.0).to_string()),
                "DateAdded" => value.parse().ok().and_then(date),
                // Serato 5 saves 0 to 1.
                "Rating" => number
                    .filter(|n| *n > 0.0 && *n <= 1.0)
                    .map(|n| (n * 5.0).round().to_string()),
                "Colour" => value
                    .parse::<u32>()
                    .ok()
                    .and_then(track_color)
                    .map(str::to_owned),
                _ => (!value.trim().is_empty()).then(|| value.clone()),
            };
            if let Some(value) = value {
                fields.insert((*label).to_owned(), value);
            }
        }
        fields
    }
}

/// Which drive each location in the library is, by its database's address.
struct Places {
    volumes: HashMap<i64, usize>,
    /// Connected drives, for one that has a new letter.
    drives: Vec<(PathBuf, usize)>,
    /// Without addresses every song is on the library's own drive.
    known: bool,
}

impl Places {
    fn read(db: &Db, library: &mut Collection) -> Result<Self> {
        let mut places = Self {
            volumes: HashMap::new(),
            drives: Vec::new(),
            known: library.automatic && db.has("connection")?,
        };
        if !places.known {
            return Ok(places);
        }
        db.columns("connection", &["location_id", "database_uri"])?;
        db.rows(
            "SELECT location_id,database_uri FROM connection NOT INDEXED",
            |row| {
                let address = row[1].replace('/', "\\");
                if let Some(root) = files::drive_of(Path::new(&address), &library.drives) {
                    let volume = library.volume(Some(&root));
                    places.volumes.insert(id(&row[0])?, volume);
                }
                Ok(())
            },
        )?;
        for drive in library.drives.clone() {
            if drive.join("_Serato_").is_dir() {
                let volume = library.volume(Some(&drive));
                places.drives.push((drive, volume));
            }
        }
        Ok(places)
    }

    fn volume(&self, library: &mut Collection, location: Option<i64>, path: &str) -> usize {
        if !self.known {
            return 0;
        }
        let volume = location.and_then(|n| self.volumes.get(&n)).copied();
        if volume == Some(0) {
            return 0;
        }
        let Ok(relative) = files::relative(path) else {
            return volume.unwrap_or_default();
        };
        let here = |root: &Path| root.join(&relative).is_file();
        if let Some(volume) = volume
            && library.volumes[volume].as_deref().is_some_and(here)
        {
            return volume;
        }
        // The drive's letter changed, or it is not connected. Follow it only
        // when one drive with a Serato folder has this very path.
        let mut found = self.drives.iter().filter(|(root, _)| here(root));
        if let (Some((_, volume)), None) = (found.next(), found.next()) {
            return *volume;
        }
        volume.unwrap_or_else(|| library.volume(None))
    }
}

fn read_mapping(db: &Db, table: &'static str, link: &'static str) -> Result<HashMap<i64, i64>> {
    db.columns(table, &["id", link])?;
    let mut result = HashMap::new();
    db.rows(
        &format!("SELECT id,{link} FROM {table} NOT INDEXED"),
        |row| {
            ensure!(result.len() < MAX_REFS, "Too many Serato associations");
            ensure!(
                result.insert(id(&row[0])?, id(&row[1])?).is_none(),
                "Duplicate Serato association"
            );
            Ok(())
        },
    )?;
    Ok(result)
}

fn crates(db: &Db) -> Result<BTreeMap<i64, Crate>> {
    let columns = db.columns("container", &["id", "parent_id", "name"])?;
    let column = |name: &'static str| {
        if columns.contains(name) { name } else { "NULL" }
    };
    let mut crates = BTreeMap::new();
    db.rows(
        &format!(
            "SELECT id,parent_id,name,{},{},{} FROM container NOT INDEXED",
            column("list_order"),
            column("space_id"),
            column("type")
        ),
        |row| {
            ensure!(crates.len() < MAX_LISTS, "Too many Serato crates");
            let node = Crate {
                parent: optional(&row[1])?,
                name: row[2].clone(),
                order: optional(&row[3])?,
                space: optional(&row[4])?,
                heading: row[5] == "0" || row[1].is_empty() && row[2].is_empty(),
                rows: Vec::new(),
            };
            ensure!(
                crates.insert(id(&row[0])?, node).is_none(),
                "Duplicate Serato crate ID"
            );
            Ok(())
        },
    )?;
    if db.has("smart_crate_rules")? {
        db.rows(
            "SELECT container_id FROM smart_crate_rules NOT INDEXED",
            |row| {
                if let Some(node) = crates.get_mut(&id(&row[0])?) {
                    node.name.push_str(SMART);
                }
                Ok(())
            },
        )?;
    }
    Ok(crates)
}

/// Put every crate's rows in place, in the order Serato saved them.
fn members(
    db: &Db,
    crates: &mut BTreeMap<i64, Crate>,
    spaces: Option<&HashMap<i64, i64>>,
    library: &mut Collection,
    progress: &mut Progress<'_>,
) -> Result<()> {
    let columns = db.columns("container_asset", &["list_order"])?;
    let (container, places) = if columns.contains("location_container_id") {
        (
            "location_container_id",
            Some(read_mapping(db, "location_container", "container_id")?),
        )
    } else {
        ensure!(
            columns.contains("container_id"),
            "Unknown Serato crate link"
        );
        ("container_id", None)
    };
    let column = |name: &'static str| {
        if columns.contains(name) { name } else { "NULL" }
    };
    ensure!(
        columns.contains("asset_id") || columns.contains("space_asset_id") && spaces.is_some(),
        "Unknown Serato asset link"
    );
    let mut n = 0usize;
    db.rows(
        &format!(
            "SELECT {container},{},{},list_order FROM container_asset NOT INDEXED",
            column("space_asset_id"),
            column("asset_id")
        ),
        |row| {
            n += 1;
            ensure!(n <= MAX_REFS, "Too many Serato references");
            if n.is_multiple_of(512) {
                progress(0, 0)?;
            }
            let link = id(&row[0])?;
            let container = match &places {
                Some(map) => map.get(&link).copied(),
                None => Some(link),
            };
            let asset = match optional(&row[2])? {
                Some(asset) => Some(asset),
                None => optional(&row[1])?.and_then(|n| spaces?.get(&n).copied()),
            };
            match (container.and_then(|n| crates.get_mut(&n)), asset) {
                (Some(node), Some(asset)) => node.rows.push((id(&row[3])?, asset)),
                _ => library.skipped += 1,
            }
            Ok(())
        },
    )
}

fn read_assets(
    db: &Db,
    wanted: impl Fn(i64, bool) -> bool,
    places: &Places,
    library: &mut Collection,
    progress: &mut Progress<'_>,
) -> Result<HashMap<i64, usize>> {
    let columns = db.columns("asset", &["id", "portable_id"])?;
    let tags = Tags::new(&columns);
    let column = |name: &'static str| {
        if columns.contains(name) { name } else { "NULL" }
    };
    let mut result = HashMap::new();
    let mut n = 0usize;
    db.rows_with_limit(
        &format!(
            "SELECT id,portable_id,{},{}{} FROM asset NOT INDEXED",
            column("location_id"),
            column("type"),
            tags.query
        ),
        LONGEST,
        |row| {
            n += 1;
            if n.is_multiple_of(512) {
                progress(0, 0)?;
            }
            let number = id(&row[0])?;
            // Samples, patterns and plugins are assets as well.
            let music = matches!(row[3].as_str(), "" | "audio" | "video");
            if !wanted(number, music) {
                return Ok(());
            }
            let path = if row[1].is_empty() {
                format!("unresolved:{number}")
            } else {
                row[1].clone()
            };
            let volume = places.volume(library, optional(&row[2])?, &path);
            let index = library.track(volume, path, tags.fields(&row[4..]))?;
            ensure!(
                result.insert(number, index).is_none(),
                "Duplicate Serato asset ID"
            );
            Ok(())
        },
    )?;
    Ok(result)
}

fn read_history(
    db: &Db,
    assets: &HashMap<i64, usize>,
    places: &Places,
    library: &mut Collection,
) -> Result<()> {
    if !db.has("history_session")? || !db.has("history_entry")? {
        return Ok(());
    }
    let columns = db.columns("history_session", &["id", "start_time"])?;
    let name = if columns.contains("name") {
        "name"
    } else {
        "NULL"
    };
    let mut sets = BTreeMap::new();
    db.rows(
        &format!("SELECT id,start_time,{name} FROM history_session NOT INDEXED"),
        |row| {
            ensure!(sets.len() < MAX_LISTS, "Too many played sets");
            sets.insert(
                id(&row[0])?,
                (id(&row[1])?, row[2].clone(), Vec::<usize>::new()),
            );
            Ok(())
        },
    )?;
    let columns = db.columns(
        "history_entry",
        &[
            "id",
            "session_id",
            "asset_id",
            "location_id",
            "portable_id",
            "start_time",
            "played",
        ],
    )?;
    let tags = Tags::new(&columns);
    // Loaded but never played is not part of the set.
    db.rows_with_limit(
        &format!(
            "SELECT session_id,asset_id,location_id,portable_id{} FROM history_entry NOT INDEXED \
             WHERE played<>0 ORDER BY start_time,id",
            tags.query
        ),
        LONGEST,
        |row| {
            let Some((_, _, rows)) = sets.get_mut(&id(&row[0])?) else {
                return Ok(());
            };
            let known = optional(&row[1])?.and_then(|n| assets.get(&n).copied());
            rows.push(match known {
                Some(index) => index,
                // The song has left the library. Its own copy of the tags stays.
                None if row[3].is_empty() => return Ok(()),
                None => {
                    let volume = places.volume(library, optional(&row[2])?, &row[3]);
                    library.track(volume, row[3].clone(), tags.fields(&row[4..]))?
                }
            });
            Ok(())
        },
    )?;
    for (number, (start, name, rows)) in sets {
        library.session(&number.to_string(), session_name(start, &name), start, rows)?;
    }
    Ok(())
}

pub(super) fn read(
    path: &Path,
    library: &mut Collection,
    progress: &mut Progress<'_>,
) -> Result<()> {
    let db = Db::open_busy(path)?;
    let mut own = None;
    if db.has("space")? {
        db.columns("space", &["id", "name"])?;
        db.rows("SELECT id,name FROM space NOT INDEXED", |row| {
            if row[1].eq_ignore_ascii_case(OWN) {
                own = Some(id(&row[0])?);
            }
            Ok(())
        })?;
    }
    let mut crates = crates(&db)?;
    let spaces = if db.has("space_asset")? {
        Some(read_mapping(&db, "space_asset", "asset_id")?)
    } else {
        None
    };
    members(&db, &mut crates, spaces.as_ref(), library, progress)?;

    let mut paths = Vec::new();
    for &number in crates.keys() {
        let mut steps = Vec::new();
        let mut cursor = Some(number);
        let mut seen = HashSet::new();
        let mut space = None;
        while let Some(current) = cursor {
            if current == 0 && !crates.contains_key(&0) {
                break;
            }
            ensure!(
                seen.insert(current) && seen.len() <= MAX_DEPTH,
                "Invalid Serato crate ancestry"
            );
            let node = crates
                .get(&current)
                .context("Missing Serato parent crate")?;
            space = space.or(node.space);
            // Serato's own headings above the crates.
            if !node.heading {
                steps.push(Step {
                    identity: format!("container:{current}"),
                    name: node.name.clone(),
                    order: node.order,
                });
            }
            cursor = node.parent;
        }
        if !crates[&number].heading && (own.is_none() || space == own) {
            steps.reverse();
            paths.push((number, steps));
        }
    }

    let mut wanted: HashSet<i64> = paths
        .iter()
        .flat_map(|(number, _)| crates[number].rows.iter().map(|row| row.1))
        .collect();
    let named = wanted.clone();
    if let Some(own) = own {
        db.rows(
            &format!("SELECT asset_id FROM space_asset NOT INDEXED WHERE space_id={own}"),
            |row| {
                wanted.insert(id(&row[0])?);
                Ok(())
            },
        )?;
    }
    let places = Places::read(&db, library)?;
    let assets = read_assets(
        &db,
        |n, music| named.contains(&n) || music && (own.is_none() || wanted.contains(&n)),
        &places,
        library,
        progress,
    )?;
    for (number, steps) in paths {
        let mut rows = std::mem::take(&mut crates.get_mut(&number).unwrap().rows);
        rows.sort_by_key(|row| row.0);
        let rows = rows
            .into_iter()
            .map(|(_, asset)| match assets.get(&asset) {
                Some(index) => Ok(*index),
                None => library.track(0, format!("missing-asset:{asset}"), Fields::new()),
            })
            .collect::<Result<_>>()?;
        library.insert(steps, rows, false)?;
    }
    read_history(&db, &assets, &places, library)
}
