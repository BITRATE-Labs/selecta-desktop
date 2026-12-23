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

pub(crate) struct Db(Handle, Option<fs::File>);
struct Statement(Handle);

impl Drop for Db {
    fn drop(&mut self) {
        // SAFETY: this type owns the connection, including partial opens.
        unsafe {
            sqlite3_close(self.0);
            self.1.take();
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
    pub(crate) fn open(path: &Path) -> Result<Self> {
        let mut uri =
            Url::from_file_path(path).map_err(|_| anyhow::anyhow!("Invalid SQLite path"))?;
        uri.set_query(Some("mode=ro&immutable=1"));
        let uri = CString::new(uri.as_str())?;
        let guard = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(path)
            .context("Close the DJ application before refreshing this library")?;
        for suffix in ["-journal", "-wal"] {
            let mut side = path.as_os_str().to_owned();
            side.push(suffix);
            ensure!(
                !Path::new(&side).try_exists()?,
                "Close the DJ application before refreshing this library"
            );
        }
        let mut db = Self(ptr::null_mut(), Some(guard));
        const READONLY_URI: i32 = 0x01 | 0x40;
        // SAFETY: the URI is NUL-terminated and the out pointer is live.
        let rc = unsafe { sqlite3_open_v2(uri.as_ptr(), &mut db.0, READONLY_URI, ptr::null()) };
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

#[cfg(test)]
pub(crate) fn synthetic(path: &Path, schema: &str) {
    let path = CString::new(path.to_str().unwrap()).unwrap();
    let schema = CString::new(schema).unwrap();
    let mut db = Db(ptr::null_mut(), None);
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
