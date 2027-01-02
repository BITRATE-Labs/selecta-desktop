//! A local log and crash records in the profile's Logs folder. Every line is
//! scrubbed before it reaches the disk. Call only from control threads, never
//! from an audio or MIDI device callback. Nothing here is uploaded.
//! The room clock is a second program that writes to the same files.
use crossbeam_channel::{Sender, bounded};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

const LIMIT: u64 = 2 << 20;
const OLD: usize = 2;
const UI_PER_MINUTE: u32 = 30;
// Logs folder, then Selecta's own folders whose paths stay readable.
static DIR: OnceLock<(PathBuf, Vec<String>)> = OnceLock::new();
static WRITE: Mutex<()> = Mutex::new(());
static LAST: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
static UI: Mutex<(u64, u32)> = Mutex::new((0, 0));
/// The first window to ask hears about the last crash. The launcher and the
/// tray start this log too and leave the note alone.
static UNTOLD: AtomicBool = AtomicBool::new(true);
static ROOM: OnceLock<Sender<(String, String)>> = OnceLock::new();
/// Selecta's data folder, from the app to the clock it starts.
pub const CLOCK_ROOT: &str = "SELECTA_CLOCK_DATA";

/// Open the log for this profile and record panics from now on.
pub fn start(tray: bool) {
    let args: Vec<_> = std::env::args_os().collect();
    let Some(app) = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(Path::to_path_buf))
    else {
        return;
    };
    let root = if args.len() == 4 && args[1] == "--lab" {
        PathBuf::from(&args[2])
    } else {
        crate::version::data_dir(&app)
    };
    init(
        root.join("Logs"),
        &[&root, crate::version::portable_base(&app)],
    );
    listen();
    line(&format!(
        "Selecta started{} · {} · {} · {} {}{}",
        if tray { " in the tray" } else { "" },
        serde_json::to_string(&crate::version::Build::default()).unwrap_or_default(),
        if crate::version::installed(&app) {
            "installed"
        } else {
            "portable"
        },
        std::env::consts::OS,
        std::env::consts::ARCH,
        if cfg!(debug_assertions) {
            " · debug"
        } else {
            ""
        }
    ));
}

/// The same log for a clock that the app started. It outlives the app.
pub fn start_clock() {
    let Some(root) = std::env::var_os(CLOCK_ROOT).map(PathBuf::from) else {
        return;
    };
    init(root.join("Logs"), &[&root]);
    listen();
}

/// Room events come from the threads that keep time. A slow disk must not
/// hold those up, so another thread writes. Lines beyond the queue are lost.
fn listen() {
    let (tx, rx) = bounded::<(String, String)>(1024);
    let writer = std::thread::Builder::new()
        .name("room-log".into())
        .spawn(move || {
            for (at, text) in rx {
                write(&at, &text)
            }
        });
    if writer.is_ok() && ROOM.set(tx).is_ok() {
        let _ = crate::LOG.set(|text| {
            if let Some(tx) = ROOM.get() {
                let _ = tx.try_send((stamp(), text.to_owned()));
            }
        });
    }
}

fn init(dir: PathBuf, keep: &[&Path]) {
    let _ = fs::create_dir_all(&dir);
    let keep = keep
        .iter()
        .map(|p| p.to_string_lossy().to_ascii_lowercase())
        .collect();
    if DIR.set((dir, keep)).is_ok() {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            if selecta_engine::decoding() {
                return;
            }
            crash(info);
            previous(info);
        }));
    }
}

pub fn line(text: &str) {
    write(&stamp(), text)
}

fn write(at: &str, text: &str) {
    if let Some((dir, _)) = DIR.get() {
        let _write = WRITE.lock();
        append(dir, &format!("{at} {}\n", scrub(text)), LIMIT);
    }
}

/// Log only when the value for this key changes. Empty text resets the key.
pub fn changed(key: &str, text: &str) {
    let mut last = LAST.lock();
    match last.iter_mut().find(|(k, _)| k == key) {
        Some((_, v)) if v == text => return,
        Some((_, v)) => *v = text.to_owned(),
        None => last.push((key.to_owned(), text.to_owned())),
    }
    drop(last);
    if !text.is_empty() {
        line(text)
    }
}

/// Notices and uncaught errors from the window. Bounded so an error loop
/// cannot push everything else out of the log.
fn from_ui(text: &str) {
    let minute = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() / 60);
    let (allowed, dropped) = {
        let mut w = UI.lock();
        let mut dropped = 0;
        if w.0 != minute {
            dropped = w.1.saturating_sub(UI_PER_MINUTE);
            *w = (minute, 0);
        }
        w.1 += 1;
        (w.1 <= UI_PER_MINUTE, dropped)
    };
    if dropped > 0 {
        line(&format!("ui: {dropped} more messages skipped"));
    }
    if allowed {
        line(&format!(
            "ui: {}",
            text.chars().take(2000).collect::<String>()
        ));
    }
}

pub fn command(v: &Value) -> Result<Value, String> {
    match v["action"].as_str() {
        Some("ui") => from_ui(v["text"].as_str().unwrap_or_default()),
        Some("crashed") => {
            let told = !UNTOLD.swap(false, Ordering::Relaxed);
            let note = DIR.get().map(|(dir, _)| dir.join("crash-pending"));
            return Ok(json!(
                !told && note.is_some_and(|note| fs::remove_file(note).is_ok())
            ));
        }
        Some("open") => {
            let (dir, _) = DIR.get().ok_or("No logs folder")?;
            std::process::Command::new("explorer.exe")
                .arg(dir)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        _ => return Err("Unknown log option".into()),
    }
    Ok(Value::Null)
}

/// Recent lines and the last crash records for a reviewed diagnostics report.
pub fn report() -> Value {
    let Some((dir, _)) = DIR.get() else {
        return Value::Null;
    };
    let read = |p: &Path| -> Vec<String> {
        fs::read_to_string(p)
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    };
    let mut lines: Vec<String> = (1..=OLD)
        .rev()
        .map(|i| dir.join(format!("selecta.{i}.log")))
        .chain([dir.join("selecta.log")])
        .flat_map(|p| read(&p))
        .collect();
    lines.drain(..lines.len().saturating_sub(400));
    let mut crashes: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("crash-") && n.ends_with(".txt"))
        })
        .collect();
    crashes.sort();
    crashes.drain(..crashes.len().saturating_sub(3));
    json!({
        "recent_log": lines,
        "crash_reports": crashes.iter().map(|p| json!({
            "file": p.file_name().map(|n| n.to_string_lossy()),
            "text": read(p),
        })).collect::<Vec<_>>(),
    })
}

fn crash(info: &std::panic::PanicHookInfo) {
    let Some((dir, _)) = DIR.get() else { return };
    let thread = std::thread::current();
    let summary = scrub(&format!(
        "Selecta {} stopped on thread {}. {info}",
        crate::version::APP,
        thread.name().unwrap_or("unnamed")
    ));
    let name = format!("crash-{}.txt", stamp().replace([' ', ':', '-', 'Z'], ""));
    let text = format!(
        "{summary}\n\n{}",
        scrub(&std::backtrace::Backtrace::force_capture().to_string())
    );
    if let Ok(mut f) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(&name))
    {
        let _ = f.write_all(text.as_bytes());
    }
    let _ = fs::write(dir.join("crash-pending"), &name);
    // A panic inside the logger itself must not wait on its own lock.
    if let Some(_write) = WRITE.try_lock() {
        append(
            dir,
            &format!("{} crash: {summary} Saved {name}\n", stamp()),
            LIMIT,
        );
    }
}

// ponytail: the app and the clock don't lock against each other. Appends are
// whole, but if both rotate at once the oldest file is lost. Use a lock file
// if that ever matters.
fn append(dir: &Path, text: &str, limit: u64) {
    let path = dir.join("selecta.log");
    if fs::metadata(&path).is_ok_and(|m| m.len() + text.len() as u64 > limit) {
        for i in (1..OLD).rev() {
            let _ = fs::rename(
                dir.join(format!("selecta.{i}.log")),
                dir.join(format!("selecta.{}.log", i + 1)),
            );
        }
        let _ = fs::rename(&path, dir.join("selecta.1.log"));
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = f.write_all(text.as_bytes());
    }
}

/// The UTC date of a Unix time.
pub fn day(s: u64) -> String {
    // Civil date from days since 1970 (Howard Hinnant's algorithm), UTC.
    let z = (s / 86400) as i64 + 719468;
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + z.div_euclid(146097) * 400 + (month <= 2) as i64;
    format!("{year:04}-{month:02}-{day:02}")
}

fn stamp() -> String {
    let s = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let t = s % 86400;
    format!(
        "{} {:02}:{:02}:{:02}Z",
        day(s),
        t / 3600,
        t / 60 % 60,
        t % 60
    )
}

pub fn scrub(text: &str) -> String {
    let keep = DIR.get().map_or(&[][..], |(_, k)| k.as_slice());
    scrub_with(text, std::env::var("USERPROFILE").ok().as_deref(), keep)
}

/// Absolute paths become `<path>`, or `<selecta>\Folder\…` inside Selecta's
/// own folders (which also hold downloads and imports, so no file names).
/// The profile folder becomes `%USERPROFILE%`, and anything shaped like a
/// room code, key or token becomes `<redacted>`. Source locations stay.
fn scrub_with(text: &str, profile: Option<&str>, keep: &[String]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = path_start(rest) {
        out.push_str(&rest[..i]);
        let tail = &rest[i..];
        // Windows file names never contain ':', so a colon ends the path.
        let stop = tail[2..]
            .find([':', '"', '\'', '<', '>', '|', '\n', '\r', '\t'])
            .map_or(tail.len(), |n| n + 2);
        let next = tail
            .get(3..)
            .and_then(path_start)
            .map_or(tail.len(), |n| n + 3);
        let end = stop.min(next);
        let path = &tail[..end];
        let lower = path.to_ascii_lowercase();
        if path.ends_with(".rs") {
            out.push_str(path)
        } else if let Some(k) = keep.iter().find(|k| lower.starts_with(k.as_str())) {
            let inner = path[k.len()..].trim_start_matches(['\\', '/']);
            let folder = inner.split(['\\', '/']).next().unwrap_or_default();
            out.push_str(r"<selecta>\");
            out.push_str(folder);
            if folder.len() < inner.trim_end().len() {
                out.push_str(r"\…")
            }
        } else {
            out.push_str("<path>")
        }
        rest = &tail[end..];
    }
    out.push_str(rest);
    if let Some(p) = profile.filter(|p| p.len() > 3) {
        out = replace_ci(&out, p, "%USERPROFILE%");
    }
    for sep in ['\\', '/'] {
        let marker = format!("{sep}users{sep}");
        let mut from = 0;
        while let Some(i) = out[from..].to_ascii_lowercase().find(&marker) {
            let start = from + i + marker.len();
            let end = out[start..]
                .find(['\\', '/', ' ', '\n'])
                .map_or(out.len(), |n| start + n);
            out.replace_range(start..end, "<user>");
            from = start + 6;
        }
    }
    let token = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '+' | '=' | '-');
    let mut clean = String::with_capacity(out.len());
    let mut rest = out.as_str();
    while !rest.is_empty() {
        let n = rest.find(|c| !token(c)).unwrap_or(rest.len());
        let word = &rest[..n];
        let groups: Vec<_> = word.split('-').collect();
        let code = groups.len() == 5 && groups.iter().all(|g| g.len() == 4);
        if code || (word.len() >= 16 && word.bytes().any(|b| b.is_ascii_digit())) {
            clean.push_str("<redacted>")
        } else {
            clean.push_str(word)
        }
        let skip = rest[n..].chars().next().map_or(0, char::len_utf8);
        clean.push_str(&rest[n..n + skip]);
        rest = &rest[n + skip..];
    }
    clean
}

fn path_start(s: &str) -> Option<usize> {
    let b = s.as_bytes();
    (0..b.len()).find(|&i| {
        let fresh = i == 0 || !b[i - 1].is_ascii_alphanumeric();
        (fresh
            && b[i].is_ascii_alphabetic()
            && b.get(i + 1) == Some(&b':')
            && matches!(b.get(i + 2), Some(b'\\' | b'/')))
            || (fresh && b[i] == b'\\' && b.get(i + 1) == Some(&b'\\'))
    })
}

fn replace_ci(text: &str, find: &str, with: &str) -> String {
    let (lower, find) = (text.to_ascii_lowercase(), find.to_ascii_lowercase());
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(i) = lower[at..].find(&find) {
        out.push_str(&text[at..at + i]);
        out.push_str(with);
        at += i + find.len();
    }
    out.push_str(&text[at..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotation_keeps_the_current_file_and_two_older_ones() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..40 {
            append(
                dir.path(),
                &format!("line {i:03} {}\n", "x".repeat(40)),
                200,
            );
        }
        let names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names.len(), 3, "{names:?}");
        for name in ["selecta.log", "selecta.1.log", "selecta.2.log"] {
            let len = fs::metadata(dir.path().join(name)).unwrap().len();
            assert!(len > 0 && len <= 200, "{name} {len}");
        }
        let current = fs::read_to_string(dir.path().join("selecta.log")).unwrap();
        let older = fs::read_to_string(dir.path().join("selecta.1.log")).unwrap();
        assert!(current.contains("line 039") && !older.contains("line 039"));
    }

    #[test]
    fn scrubber_removes_people_music_and_secrets() {
        let keep = vec![r"c:\users\alice\appdata\local\selecta\data".to_owned()];
        let text = "Could not load C:\\Users\\alice\\Music\\Daft Punk - One More Time.mp3\n\
            Saved C:\\Users\\alice\\AppData\\Local\\Selecta\\Data\\Purchases\\Moby - Porcelain.mp3: denied\n\
            Joined room abcd-efgh-jkmn-pqrs-tvwx with key 3f9a1c0b7d2e4f6a8b9c0d1e2f3a4b5c\n\
            Imported \"D:/Crates/Underworld/Born Slippy.flac\" from \\\\nas\\music\\x.wav\n\
            Opened \\\\?\\C:\\Users\\alice\\Desktop\\Secret Mix.wav and C:/Users/ALICE/Desktop\n\
            panicked at C:\\Users\\alice\\.cargo\\registry\\cpal\\stream.rs:12:3";
        let clean = scrub_with(text, Some(r"C:\Users\alice"), &keep);
        for secret in [
            "alice",
            "ALICE",
            "Daft",
            "One More",
            "Moby",
            "Porcelain",
            "abcd",
            "3f9a1c",
            "Underworld",
            "Slippy",
            "nas",
            "Secret",
        ] {
            assert!(!clean.contains(secret), "{secret} in {clean}");
        }
        assert!(clean.contains("Could not load <path>\n"), "{clean}");
        assert!(
            clean.contains(r"Saved <selecta>\Purchases\…: denied"),
            "{clean}"
        );
        assert!(clean.contains(r"%USERPROFILE%\.cargo\registry\cpal\stream.rs:12:3"));
    }

    #[test]
    fn panic_hook_writes_a_crash_file() {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("Logs");
        init(logs.clone(), &[]);
        let worker = std::thread::Builder::new()
            .name("crash-test".into())
            .spawn(|| panic!("boom near C:\\Users\\alice\\Music\\Song.mp3"))
            .unwrap();
        assert!(worker.join().is_err());
        let crash = fs::read_dir(&logs)
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| p.extension().is_some_and(|x| x == "txt"))
            .map(|p| fs::read_to_string(p).unwrap())
            .find(|t| t.contains("boom"))
            .expect("crash file");
        assert!(crash.contains("crash-test") && crash.contains("logs.rs"));
        assert!(!crash.contains("alice") && !crash.contains("Song"));
        assert!(logs.join("crash-pending").is_file());
        let log = fs::read_to_string(logs.join("selecta.log")).unwrap();
        assert!(log.contains("crash: ") && log.contains("boom"));
        assert!(report()["crash_reports"][0]["text"].is_array());
        // Whoever starts the log leaves the note for the window that asks.
        let told = || command(&json!({"action": "crashed"})).unwrap();
        assert_eq!((told(), told()), (json!(true), json!(false)));
        assert!(!logs.join("crash-pending").exists());
    }
}
