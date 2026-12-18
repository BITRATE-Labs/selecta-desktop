//! Selected, closed SQLite snapshot. Query only ordinary tables and fixed
//! columns. Windows provides the SQLite runtime. No write path is compiled
//! into the application and no user-supplied SQL is executed.
use super::*;
use std::{
    collections::HashSet,
    ffi::{CString, c_char, c_int, c_void},
    fs::OpenOptions,
    os::windows::fs::OpenOptionsExt,
    ptr,
};
use url::Url;
use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

type Handle = *mut c_void;
#[link(name = "winsqlite3")]
unsafe extern "C" {
    fn sqlite3_open_v2(
        uri: *const c_char,
        out: *mut Handle,
        flags: c_int,
        vfs: *const c_char,
    ) -> c_int;
    fn sqlite3_close(db: Handle) -> c_int;
    fn sqlite3_prepare_v2(
        db: Handle,
        sql: *const c_char,
        n: c_int,
        out: *mut Handle,
        tail: *mut *const c_char,
    ) -> c_int;
    fn sqlite3_stmt_readonly(stmt: Handle) -> c_int;
    fn sqlite3_step(stmt: Handle) -> c_int;
    fn sqlite3_finalize(stmt: Handle) -> c_int;
    fn sqlite3_column_text(stmt: Handle, i: c_int) -> *const u8;
    fn sqlite3_column_type(stmt: Handle, i: c_int) -> c_int;
    fn sqlite3_column_bytes(stmt: Handle, i: c_int) -> c_int;
    fn sqlite3_column_count(stmt: Handle) -> c_int;
    fn sqlite3_limit(db: Handle, category: c_int, limit: c_int) -> c_int;
    #[cfg(test)]
    fn sqlite3_exec(
        db: Handle,
        sql: *const c_char,
        cb: Handle,
        arg: Handle,
        error: *mut *mut c_char,
    ) -> c_int;
}

struct Db(Handle);
struct Statement(Handle);

impl Drop for Db {
    fn drop(&mut self) {
        // SAFETY: this type owns the connection, including partial opens.
        unsafe {
            sqlite3_close(self.0);
        }
    }
}

impl Drop for Statement {
    fn drop(&mut self) {
        // SAFETY: each statement is finalized exactly once before its db.
        unsafe {
            sqlite3_finalize(self.0);
        }
    }
}

impl Db {
    fn open(path: &Path) -> Result<Self> {
        let mut uri =
            Url::from_file_path(path).map_err(|_| anyhow::anyhow!("Invalid SQLite path"))?;
        uri.set_query(Some("mode=ro&immutable=1"));
        let uri = CString::new(uri.as_str())?;
        let mut db = Self(ptr::null_mut());
        const READONLY_URI: i32 = 0x01 | 0x40;
        // SAFETY: the URI is NUL-terminated and the out pointer is live.
        let rc = unsafe { sqlite3_open_v2(uri.as_ptr(), &mut db.0, READONLY_URI, ptr::null()) };
        ensure!(
            rc == 0 && !db.0.is_null(),
            "Cannot open this Serato snapshot read-only"
        );
        // SAFETY: live connection. Limit 0 is SQLITE_LIMIT_LENGTH.
        unsafe {
            sqlite3_limit(db.0, 0, 16 * 1024 * 1024);
        }
        Ok(db)
    }

    fn rows(&self, query: &str, mut visit: impl FnMut(&[String]) -> Result<()>) -> Result<()> {
        let query = CString::new(query)?;
        let mut stmt = Statement(ptr::null_mut());
        // SAFETY: the owned statement stays in scope for the whole loop.
        // Column bytes are copied before any step, conversion or finalize.
        unsafe {
            let rc = sqlite3_prepare_v2(self.0, query.as_ptr(), -1, &mut stmt.0, ptr::null_mut());
            ensure!(
                rc == 0 && !stmt.0.is_null() && sqlite3_stmt_readonly(stmt.0) != 0,
                "Unsupported Serato SQLite layout. Choose another saved snapshot or Subcrates"
            );
            let columns = sqlite3_column_count(stmt.0);
            loop {
                match sqlite3_step(stmt.0) {
                    100 => (),
                    101 => return Ok(()),
                    _ => bail!("Cannot read this saved Serato database"),
                }
                let mut row = Vec::new();
                for i in 0..columns {
                    if sqlite3_column_type(stmt.0, i) == 5 {
                        row.push(String::new());
                        continue;
                    }
                    let p = sqlite3_column_text(stmt.0, i);
                    let n = sqlite3_column_bytes(stmt.0, i);
                    ensure!(
                        !p.is_null() && (0..=65_536).contains(&n),
                        "Unreadable Serato field"
                    );
                    let value = std::str::from_utf8(std::slice::from_raw_parts(p, n as usize))?;
                    ensure!(!value.contains('\0'), "Malformed Serato field");
                    row.push(value.to_owned());
                }
                visit(&row)?;
            }
        }
    }

    fn columns(&self, table: &'static str, required: &[&str]) -> Result<HashSet<String>> {
        // All callers use literal names. Reject views and virtual tables.
        let mut physical = false;
        self.rows(
            &format!("SELECT sql FROM sqlite_master WHERE type='table' AND name='{table}'"),
            |row| {
                physical = row[0]
                    .trim_start()
                    .to_ascii_uppercase()
                    .starts_with("CREATE TABLE");
                Ok(())
            },
        )?;
        ensure!(physical, "Missing Serato table {table}");
        let mut cols = HashSet::new();
        self.rows(&format!("PRAGMA table_info({table})"), |row| {
            cols.insert(
                row.get(1)
                    .context("Cannot read Serato table layout")?
                    .to_owned(),
            );
            Ok(())
        })?;
        ensure!(
            required.iter().all(|c| cols.contains(*c)),
            "Unsupported {table} layout in Serato snapshot"
        );
        Ok(cols)
    }
}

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

#[cfg(test)]
pub(super) fn synthetic(path: &Path, schema: &str) {
    let path = CString::new(path.to_str().unwrap()).unwrap();
    let schema = CString::new(schema).unwrap();
    let mut db = Db(ptr::null_mut());
    // SAFETY: this helper exists only for a new, isolated synthetic database.
    unsafe {
        assert_eq!(sqlite3_open_v2(path.as_ptr(), &mut db.0, 6, ptr::null()), 0);
        assert_eq!(
            sqlite3_exec(
                db.0,
                schema.as_ptr(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut()
            ),
            0
        );
    }
}
