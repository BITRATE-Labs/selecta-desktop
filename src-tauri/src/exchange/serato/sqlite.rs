use super::*;
use crate::exchange::sqlite::Db;
#[cfg(test)]
pub(super) use crate::exchange::sqlite::synthetic;
use std::{collections::HashSet, fs::OpenOptions, os::windows::fs::OpenOptionsExt};
use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
struct Crate {
    parent: Option<i64>,
    name: String,
    order: Option<i64>,
    rows: Vec<(i64, usize)>,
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

fn read_assets(
    db: &Db,
    library: &mut Collection,
    progress: &mut Progress<'_>,
) -> Result<HashMap<i64, usize>> {
    let cols = db.columns("asset", &["id", "portable_id"])?;
    let tags = [
        ("title", "Name"),
        ("artist", "Artist"),
        ("album", "Album"),
        ("genre", "Genre"),
        ("key", "Tonality"),
        ("bpm", "AverageBpm"),
        ("label", "Label"),
        ("composer", "Composer"),
        ("comment", "Comments"),
        ("grouping", "Grouping"),
        ("play_count", "PlayCount"),
    ];
    let mut query = String::from("SELECT id,portable_id");
    let mut labels = Vec::new();
    for (column, key) in tags {
        if cols.contains(column) {
            query.push_str(&format!(",[{column}]"));
            labels.push(key);
        }
    }
    let has_location = cols.contains("location_id");
    if has_location {
        query.push_str(",location_id");
    }
    query.push_str(" FROM asset NOT INDEXED");
    let mut result = HashMap::new();
    let mut volume = None;
    db.rows(&query, |row| {
        ensure!(result.len() < MAX_ROWS, "Too many Serato assets");
        if result.len() % 512 == 0 {
            progress(0, 0)?;
        }
        let number = id(&row[0])?;
        let path = if row[1].is_empty() {
            format!("unresolved:{number}")
        } else {
            row[1].clone()
        };
        if has_location && files::relative(&path).is_ok() {
            let local = row.last().unwrap();
            ensure!(
                volume.get_or_insert_with(|| local.clone()) == local,
                "Multiple music volumes. Choose a single-volume Serato snapshot"
            );
        }
        let mut fields = Fields::new();
        for (key, value) in labels.iter().zip(&row[2..]) {
            if value.is_empty() {
                continue;
            }
            if *key == "AverageBpm"
                && !value
                    .parse::<f64>()
                    .is_ok_and(|n| (30.0..=360.0).contains(&n))
            {
                continue;
            }
            if *key == "PlayCount" && value.parse::<u32>().is_err() {
                continue;
            }
            fields.insert((*key).to_owned(), value.clone());
        }
        let index = library.track(path, fields)?;
        ensure!(
            result.insert(number, index).is_none(),
            "Duplicate Serato asset ID"
        );
        Ok(())
    })?;
    Ok(result)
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

pub(super) fn read(
    path: &Path,
    library: &mut Collection,
    progress: &mut Progress<'_>,
) -> Result<()> {
    // Keep writers and replacement from changing the snapshot while SQLite
    // treats it as immutable. Reject pending journals at both boundaries.
    let _guard = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(path)
        .context("Close Serato and choose a saved database")?;
    files::closed(path)?;
    let db = Db::open(path)?;
    let columns = db.columns("container", &["id", "parent_id", "name"])?;
    let members = db.columns("container_asset", &["list_order"])?;
    let assets = read_assets(&db, library, progress)?;
    let sort = if columns.contains("list_order") {
        "list_order"
    } else {
        "NULL"
    };
    let mut crates = BTreeMap::new();
    db.rows(
        &format!("SELECT id,parent_id,name,{sort} FROM container NOT INDEXED"),
        |row| {
            ensure!(crates.len() < MAX_LISTS, "Too many Serato crates");
            let node = Crate {
                parent: optional(&row[1])?,
                name: row[2].clone(),
                order: optional(&row[3])?,
                rows: Vec::new(),
            };
            ensure!(
                crates.insert(id(&row[0])?, node).is_none(),
                "Duplicate Serato crate ID"
            );
            Ok(())
        },
    )?;

    let (container, mapping) = if members.contains("location_container_id") {
        (
            "location_container_id",
            Some(read_mapping(&db, "location_container", "container_id")?),
        )
    } else {
        ensure!(
            members.contains("container_id"),
            "Unknown Serato crate link"
        );
        ("container_id", None)
    };
    let (space, asset_map) = if members.contains("space_asset_id") {
        (
            "space_asset_id",
            Some(read_mapping(&db, "space_asset", "asset_id")?),
        )
    } else {
        ensure!(members.contains("asset_id"), "Unknown Serato asset link");
        ("NULL", None)
    };
    let direct = if members.contains("asset_id") {
        "asset_id"
    } else {
        "NULL"
    };
    let mut n = 0usize;
    db.rows(
        &format!("SELECT {container},{space},{direct},list_order FROM container_asset NOT INDEXED"),
        |row| {
            n += 1;
            ensure!(n <= MAX_REFS, "Too many Serato references");
            if n.is_multiple_of(512) {
                progress(0, 0)?;
            }
            let link = id(&row[0])?;
            let container = match &mapping {
                Some(map) => *map.get(&link).context("Missing Serato location link")?,
                None => link,
            };
            let node = crates
                .get_mut(&container)
                .context("Unknown crate for Serato entry")?;
            let direct = optional(&row[2])?;
            let resolved = match (&asset_map, optional(&row[1])?) {
                (Some(map), Some(key)) => {
                    let number = *map.get(&key).context("Missing Serato asset link")?;
                    ensure!(
                        direct.is_none_or(|value| value == number),
                        "Conflicting Serato file references"
                    );
                    number
                }
                _ => direct.context("Unresolved Serato membership")?,
            };
            let index = match assets.get(&resolved) {
                Some(index) => *index,
                None => library.track(format!("missing-asset:{resolved}"), Fields::new())?,
            };
            node.rows.push((id(&row[3])?, index));
            Ok(())
        },
    )?;

    let keys: Vec<_> = crates.keys().copied().collect();
    for number in keys {
        let mut names = Vec::new();
        let mut cursor = Some(number);
        let mut seen = HashSet::new();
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
            if node.name.is_empty() && node.parent.is_none() && node.rows.is_empty() {
                break;
            }
            names.push(node.name.clone());
            cursor = node.parent;
        }
        if names.is_empty() {
            continue;
        }
        names.reverse();
        let node = crates.get_mut(&number).unwrap();
        node.rows.sort_by_key(|row| row.0);
        let entries = std::mem::take(&mut node.rows)
            .into_iter()
            .map(|(_, i)| i)
            .collect();
        library.insert(
            &names,
            entries,
            node.order,
            Some(format!("container:{number}")),
        )?;
    }
    files::closed(path)
}
