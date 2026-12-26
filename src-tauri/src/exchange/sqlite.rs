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

/// The connection, a guard on the original and a private copy, if any.
pub(crate) struct Db(Handle, Option<fs::File>, Option<tempfile::TempDir>);
struct Statement(Handle);

impl Drop for Db {
    fn drop(&mut self) {
        // SAFETY: this type owns the connection, including partial opens.
        unsafe {
            sqlite3_close(self.0);
            self.1.take();
            self.2.take();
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

/// Files beside a database that hold changes not yet in it.
pub(crate) fn pending(path: &Path) -> Result<Vec<PathBuf>> {
    let mut found = Vec::new();
    for suffix in ["-wal", "-journal"] {
        let mut side = path.as_os_str().to_owned();
        side.push(suffix);
        match fs::symlink_metadata(&side) {
            Ok(meta) if meta.len() == 0 => (),
            Ok(_) => found.push(side.into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(found)
}

fn connect(path: &Path, query: &str, flags: c_int) -> Result<Db> {
    let mut uri = Url::from_file_path(path).map_err(|_| anyhow::anyhow!("Invalid SQLite path"))?;
    uri.set_query(Some(query));
    let uri = CString::new(uri.as_str())?;
    let mut db = Db(ptr::null_mut(), None, None);
    // SAFETY: the URI is NUL-terminated and the out pointer is live.
    let rc = unsafe { sqlite3_open_v2(uri.as_ptr(), &mut db.0, flags | 0x40, ptr::null()) };
    ensure!(
        rc == 0 && !db.0.is_null(),
        "Cannot open this snapshot read-only"
    );
    // SAFETY: live connection. Limit 0 is SQLITE_LIMIT_LENGTH.
    unsafe {
        sqlite3_limit(db.0, 0, 16 * 1024 * 1024);
    }
    Ok(db)
}

impl Db {
    /// Read a database its application may have open or did not close
    /// cleanly. The newest changes are applied to a private copy. The caller
    /// checks that the originals did not change meanwhile.
    pub(crate) fn open_busy(path: &Path) -> Result<Self> {
        let sides = pending(path)?;
        if sides.is_empty()
            && let Ok(db) = Self::open(path)
        {
            return Ok(db);
        }
        let temp = tempfile::tempdir()?;
        for file in std::iter::once(path).chain(sides.iter().map(PathBuf::as_path)) {
            let name = file.file_name().context("Invalid SQLite path")?;
            fs::copy(file, temp.path().join(name))
                .context("This library is busy. Close the DJ application and refresh")?;
        }
        let copy = temp
            .path()
            .join(path.file_name().context("Invalid SQLite path")?);
        let mut db = connect(&copy, "mode=rw", 0x02)?;
        db.2 = Some(temp);
        Ok(db)
    }

    pub(crate) fn open(path: &Path) -> Result<Self> {
        let guard = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(path)
            .context("Close the DJ application before refreshing this library")?;
        ensure!(
            pending(path)?.is_empty(),
            "Close the DJ application before refreshing this library"
        );
        let mut db = connect(path, "mode=ro&immutable=1", 0x01)?;
        db.1 = Some(guard);
        Ok(db)
    }

    pub(crate) fn rows(
        &self,
        query: &str,
        visit: impl FnMut(&[String]) -> Result<()>,
    ) -> Result<()> {
        self.rows_with_limit(query, 65536, visit)
    }
    pub(crate) fn rows_with_limit(
        &self,
        query: &str,
        limit: i32,
        mut visit: impl FnMut(&[String]) -> Result<()>,
    ) -> Result<()> {
        let query = CString::new(query)?;
        let mut stmt = Statement(ptr::null_mut());
        // SAFETY: the owned statement stays in scope for the whole loop.
        // Column bytes are copied before any step, conversion or finalize.
        unsafe {
            let rc = sqlite3_prepare_v2(self.0, query.as_ptr(), -1, &mut stmt.0, ptr::null_mut());
            ensure!(
                rc == 0 && !stmt.0.is_null() && sqlite3_stmt_readonly(stmt.0) != 0,
                "Unsupported SQLite layout. Choose another saved snapshot"
            );
            let columns = sqlite3_column_count(stmt.0);
            loop {
                match sqlite3_step(stmt.0) {
                    100 => (),
                    101 => return Ok(()),
                    _ => bail!("Cannot read this saved database"),
                }
                let mut row = Vec::new();
                for i in 0..columns {
                    if sqlite3_column_type(stmt.0, i) == 5 {
                        row.push(String::new());
                        continue;
                    }
                    let p = sqlite3_column_text(stmt.0, i);
                    let n = sqlite3_column_bytes(stmt.0, i);
                    ensure!(!p.is_null() && (0..=limit).contains(&n), "Unreadable field");
                    let value = std::str::from_utf8(std::slice::from_raw_parts(p, n as usize))?;
                    ensure!(!value.contains('\0'), "Malformed field");
                    row.push(value.to_owned());
                }
                visit(&row)?;
            }
        }
    }

    pub(crate) fn has(&self, table: &str) -> Result<bool> {
        let mut found = false;
        self.rows(
            &format!("SELECT 1 FROM sqlite_master WHERE type='table' AND name='{table}'"),
            |_| {
                found = true;
                Ok(())
            },
        )?;
        Ok(found)
    }

    pub(crate) fn columns(
        &self,
        table: &'static str,
        required: &[&str],
    ) -> Result<HashSet<String>> {
        // All callers use literal names. Reject views and virtual tables.
        let mut physical = false;
        self.rows(
            &format!(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name='{table}' COLLATE NOCASE"
            ),
            |row| {
                physical = row[0]
                    .trim_start()
                    .to_ascii_uppercase()
                    .starts_with("CREATE TABLE");
                Ok(())
            },
        )?;
        ensure!(physical, "Missing table {table}");
        let mut cols = HashSet::new();
        self.rows(&format!("PRAGMA table_info({table})"), |row| {
            cols.insert(row.get(1).context("Cannot read table layout")?.to_owned());
            Ok(())
        })?;
        ensure!(
            required.iter().all(|c| cols.contains(*c)),
            "Unsupported {table} layout in snapshot"
        );
        Ok(cols)
    }
}

/// A new, isolated synthetic database. The writer stays open until dropped.
#[cfg(test)]
pub(crate) fn synthetic(path: &Path, schema: &str) -> Db {
    let path = CString::new(path.to_str().unwrap()).unwrap();
    let schema = CString::new(schema).unwrap();
    let mut db = Db(ptr::null_mut(), None, None);
    // SAFETY: both strings are NUL-terminated and the connection is live.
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
    db
}
