//! Make the recordings of older versions smaller, one at a time, with Selecta
//! closed. Nothing else in a Data folder is read or changed.
use super::{Result, Value, ensure, fs, json, playlists, valid_take};
use anyhow::Context;
use selecta_engine::take::pack::{clear, expected, pack, unpacked};
use std::{path::Path, time::Instant};

/// Left for everything else on the drive.
const SPARE: u64 = 1 << 30;

#[cfg(windows)]
fn free_bytes(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    let none = std::ptr::null_mut();
    // SAFETY: a nul-terminated path and one writable u64. The other outputs
    // are optional.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, none, none) };
    (ok != 0).then_some(free)
}
#[cfg(not(windows))]
fn free_bytes(_: &Path) -> Option<u64> {
    None
}

fn bytes(dir: &Path) -> u64 {
    let files = fs::read_dir(dir).into_iter().flatten().flatten();
    files.map(|f| f.metadata().map_or(0, |m| m.len())).sum()
}

/// Where it ends up, and how large.
fn one(dir: &Path, apply: bool, free: Option<u64>) -> Result<u64> {
    let size = expected(dir)?;
    if !apply {
        return Ok(size);
    }
    // The estimate can be a little low.
    let needed = size + size / 10 + SPARE;
    ensure!(
        free.is_none_or(|free| free >= needed),
        "Needs {} MB free",
        needed >> 20
    );
    pack(dir, &|| true)?;
    Ok(bytes(dir))
}

pub fn run(rest: &[String]) -> Result<Value> {
    run_with(rest, free_bytes)
}
fn run_with(rest: &[String], free: fn(&Path) -> Option<u64>) -> Result<Value> {
    let (apply, data) = match rest {
        [flag, data] if flag == "--apply" => (true, Path::new(data)),
        [data] if data != "--apply" => (false, Path::new(data)),
        _ => anyhow::bail!("Use pack DATA or pack --apply DATA"),
    };
    let takes = data.join("Takes");
    ensure!(takes.is_dir(), "No Takes folder in {}", data.display());
    // Selecta holds this for as long as it runs, and can't start meanwhile.
    let _lock = apply
        .then(|| playlists::writer(data).context("Quit Selecta first. It uses this folder"))
        .transpose()?;
    let mut found = vec![];
    let (mut rows, mut skipped, mut done) = (vec![], vec![], 0);
    for entry in fs::read_dir(&takes)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let dir = entry.path();
        if !entry.file_type()?.is_dir() || !valid_take(&name) {
            skipped.push(json!({"take":name,"why":"Not a recording"}));
        } else if !dir.join("take.json").is_file() {
            skipped.push(json!({"take":name,"why":"Not finished"}));
        } else if let Some(size) = unpacked(&dir) {
            found.push((size, name, dir));
        } else {
            done += 1;
        }
    }
    // The small ones make room for the large ones.
    found.sort();
    let (mut before, mut after) = (0, 0);
    for (_, name, dir) in found {
        if apply {
            clear(&dir);
        }
        let (old, start) = (bytes(&dir), Instant::now());
        let row = match one(&dir, apply, free(&takes)) {
            Ok(new) => {
                before += old;
                after += new;
                let mut row = json!({"take":name,"before":old,"after":new});
                if apply {
                    row["seconds"] = json!(start.elapsed().as_secs());
                }
                rows.push(row.clone());
                row
            }
            Err(e) => {
                let row = json!({"take":name,"why":format!("{e:#}")});
                skipped.push(row.clone());
                row
            }
        };
        if apply {
            eprintln!("{row}");
        }
    }
    Ok(
        json!({"applied":apply,"takes":rows,"skipped":skipped,"already_packed":done,
        "before":before,"after":after}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use selecta_engine::{take::*, *};
    use std::{collections::BTreeMap, path::PathBuf, sync::Arc};

    /// As 0.8.8 left it.
    fn old(data: &Path, name: &str, sound: bool) -> Result<()> {
        let dir = data.join("Takes").join(name);
        let mut live = Live::default();
        let audio = (0..RATE).map(|i| [(i as f32 * 0.02).sin() * 0.4; 2]);
        live.mix.clips[0] = Some(Arc::new(Clip::new(Id([5; 32]), audio.collect())));
        live.mix.board.decks[0] = Deck {
            id: Id([5; 32]),
            length: RATE as usize,
            playing: true,
            fader: 1.,
            rev: 1,
            ..Default::default()
        };
        let rec = Recorder::start(dir.clone(), true, sound, Actor::Solo, &live.mix)?;
        live.recorder = Some(rec);
        for _ in 0..90 {
            live.render(&mut [Output::default(); BLOCK]);
        }
        let mut info = live.recorder.take().unwrap().close()?;
        info.version = 10;
        fs::write(dir.join("take.json"), serde_json::to_vec(&info)?)?;
        for log in [
            "moves.jsonl",
            "levels.jsonl",
            "display.jsonl",
            "readers.jsonl",
        ] {
            let text = std::io::read_to_string(open_log(&dir, log, u64::MAX)?)?;
            fs::write(dir.join(log), text)?;
            fs::remove_file(dir.join(format!("{log}.gz")))?;
        }
        Ok(())
    }
    fn all(dir: &Path, found: &mut BTreeMap<PathBuf, Vec<u8>>) -> Result<()> {
        for f in fs::read_dir(dir)? {
            let path = f?.path();
            if path.is_dir() {
                all(&path, found)?;
            } else if path.file_name().is_some_and(|n| n != "collection.lock") {
                found.insert(path.clone(), fs::read(path)?);
            }
        }
        Ok(())
    }
    #[test]
    fn older_recordings_shrink_and_nothing_else_in_the_folder_changes() -> Result<()> {
        let base = tempfile::tempdir()?;
        let data = base.path();
        fs::create_dir_all(data.join("Clips"))?;
        fs::create_dir(data.join("Takes"))?;
        fs::write(data.join("Clips/Clip.wav"), "a saved clip")?;
        fs::write(
            data.join("collection.json"),
            r#"{"favorites":{"take-1-aaaa":7},"moments":{"take-1-aaaa":[{"at":7,"note":"here"}]}}"#,
        )?;
        for (name, sound) in [
            ("take-1-aaaa", true),
            ("take-2-aaaa", false),
            ("take-3-aaaa", true),
        ] {
            old(data, name, sound)?;
        }
        fs::write(data.join("Takes/take-3-aaaa/mine.txt"), "?")?;
        fs::create_dir(data.join("Takes/take-4-aaaa"))?;
        let files = || {
            let mut found = BTreeMap::new();
            all(data, &mut found).map(|()| found)
        };
        let call = |apply: bool, free| {
            let mut args = vec![data.display().to_string()];
            if apply {
                args.insert(0, "--apply".into());
            }
            run_with(&args, free)
        };
        let before = files()?;
        let plan = call(false, |_| Some(0))?;
        assert_eq!(plan["takes"].as_array().unwrap().len(), 2, "{plan}");
        assert_eq!(
            plan["skipped"].to_string().matches("take-").count(),
            2,
            "{plan}"
        );
        assert!(
            plan["skipped"]
                .to_string()
                .contains("Unknown file mine.txt")
        );
        assert!(files()? == before);
        // No space, and with Selecta open.
        let full = call(true, |_| Some(SPARE))?;
        assert!(full["takes"].as_array().unwrap().is_empty() && files()? == before);
        assert!(full["skipped"].to_string().contains("MB free"));
        let open = playlists::writer(data)?;
        let error = format!("{:#}", call(true, |_| None).unwrap_err());
        assert!(error.starts_with("Quit Selecta first"), "{error}");
        assert!(files()? == before);
        drop(open);

        let result = call(true, |_| None)?;
        assert_eq!(result["takes"].as_array().unwrap().len(), 2, "{result}");
        assert!(result["after"].as_u64() < result["before"].as_u64());
        let now = files()?;
        for (path, bytes) in &before {
            let packed = ["take-1-aaaa", "take-2-aaaa"]
                .iter()
                .any(|t| path.starts_with(data.join("Takes").join(t)));
            let name = path.file_name().unwrap().to_string_lossy();
            if packed && (name.ends_with(".jsonl") || name.ends_with(".wav")) {
                assert!(!now.contains_key(path), "{name}");
            } else {
                assert!(now.get(path) == Some(bytes), "{name}");
            }
        }
        let again = call(true, |_| None)?;
        assert_eq!(again["already_packed"], 2);
        assert!(files()? == now);
        Ok(())
    }
}
