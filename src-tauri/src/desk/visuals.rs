//! Private drafts and published snapshots live outside Stage's HTTP tree.
use super::*;
use std::{
    io::{Read, Seek},
    path::Path,
};
use tempfile::NamedTempFile;

pub(super) struct Store {
    published: Result<Mutex<Arc<Value>>, String>,
    writer: Mutex<()>,
    limit: std::sync::atomic::AtomicBool,
}

fn read(root: &Path, name: &str) -> Result<Value> {
    let bytes = match fs::read(root.join(name)) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(json!({})),
        Err(e) => return Err(e.into()),
    };
    let envelope: Value = serde_json::from_slice(&bytes)?;
    ensure!(
        envelope["version"] == 1 && envelope["data"].is_object(),
        "Unsupported visuals file"
    );
    Ok(envelope["data"].clone())
}

fn save(root: &Path, name: &str, data: &Value) -> Result<()> {
    let mut file = NamedTempFile::new_in(root)?;
    serde_json::to_writer(&mut file, &json!({"version":1,"data":data}))?;
    file.as_file().sync_all()?;
    file.persist(root.join(name))?;
    Ok(())
}

const LIBRARY: &str = "visuals-library.json";
const PROGRAM: &str = "visuals-program.json";
const OUTPUT: &str = "visuals-output.json";

impl Store {
    pub(super) fn open(root: &Path) -> Self {
        Self {
            published: read(root, PROGRAM)
                .map(|mut shows| {
                    // Window sharing lasts only for this app session. Keep
                    // the private draft intact for the next explicit Take.
                    if let Some(zones) = shows.pointer_mut("/orbit/layout/zones").and_then(Value::as_array_mut) {
                        for zone in zones {
                            if zone["id"] == "laptop" && zone["content"] == "window" {
                                zone["content"] = json!("mirror");
                                zone["split"] = json!("dj");
                            }
                        }
                    }
                    Mutex::new(Arc::new(shows))
                })
                .map_err(|e| format!("Cannot read {PROGRAM} ({e}). Restore the file or move it aside in your profile, then restart Selecta.")),
            writer: Mutex::default(),
            // A missing or damaged file must never turn the limit off.
            limit: std::sync::atomic::AtomicBool::new(
                read(root, OUTPUT).map_or(true, |v| v["limitFlashing"] != false),
            ),
        }
    }
    pub(super) fn limit_flashing(&self) -> bool {
        self.limit.load(Ordering::Relaxed)
    }
    pub(super) fn shows(&self) -> Option<Arc<Value>> {
        Some(self.published.as_ref().ok()?.lock().clone())
    }

    pub(super) fn command(&self, root: &Path, v: &Value) -> Result<Value> {
        let published = || {
            self.published
                .as_ref()
                .map_err(|message| anyhow!("{message}"))
        };
        let stage = root.join("Stage");
        let media = stage.join("media");
        fs::create_dir_all(&media)?;
        match v["action"].as_str() {
            Some("list") => {
                let shows = published()?.lock().clone();
                let mut files = Vec::new();
                let mut layouts = json!({});
                for dir in [&stage, &media] {
                    for entry in fs::read_dir(dir)? {
                        let entry = entry?;
                        if !entry.file_type()?.is_file() {
                            continue;
                        }
                        let Ok(name) = entry.file_name().into_string() else {
                            continue;
                        };
                        if stage::image_name(&name) || (dir == &media && webm(&name)) {
                            files.push(name);
                        } else if dir == &stage
                            && let Some(key) = name.strip_suffix(".json")
                            && stage::layout_name(key)
                            && let Ok(bytes) = fs::read(entry.path())
                            && let Ok(layout) = serde_json::from_slice::<Value>(&bytes)
                        {
                            layouts[key] = layout;
                        }
                    }
                }
                files.sort();
                files.dedup();
                Ok(
                    json!({"media":files,"layouts":layouts,"shows":&*shows,"library":read(root,LIBRARY)?,"limitFlashing":self.limit_flashing()}),
                )
            }
            Some("import") => {
                let paths: Vec<PathBuf> = if v.get("paths").is_some() {
                    field(v, "paths")?
                } else {
                    rfd::FileDialog::new()
                        .add_filter("Stage media", &["webm", "png", "webp"])
                        .pick_files()
                        .unwrap_or_default()
                };
                let names = paths
                    .iter()
                    .map(|p| import(&media, p))
                    .collect::<Result<Vec<_>>>()?;
                Ok(json!(names))
            }
            Some("export_layout") => {
                let data = &v["data"];
                ensure!(
                    data["format"] == "selecta-layout"
                        && data["version"] == 1
                        && data["layout"]["zones"].is_array(),
                    "Invalid layout"
                );
                let bytes = serde_json::to_vec_pretty(data)?;
                ensure!(bytes.len() <= 262144, "Layout exceeds 256 KiB");
                let Some(path) = rfd::FileDialog::new()
                    .add_filter("Selecta layout", &["json"])
                    .set_file_name("Selecta-layout.json")
                    .save_file()
                else {
                    return Ok(Value::Null);
                };
                ensure!(
                    path.extension()
                        .is_some_and(|e| e.eq_ignore_ascii_case(std::ffi::OsStr::new("json"))),
                    "Save layouts as JSON."
                );
                let file =
                    NamedTempFile::new_in(path.parent().context("Missing layout directory")?)?;
                std::io::Write::write_all(&mut file.as_file(), &bytes)?;
                file.as_file().sync_all()?;
                file.persist(path)?;
                Ok(Value::Null)
            }
            Some("save") => {
                ensure!(v["library"].is_object(), "Missing visuals library");
                let _writer = self.writer.lock();
                save(root, LIBRARY, &v["library"])?;
                Ok(Value::Null)
            }
            Some("limit") => {
                let on = v["on"].as_bool().context("Missing on")?;
                let _writer = self.writer.lock();
                save(root, OUTPUT, &json!({"limitFlashing":on}))?;
                self.limit.store(on, Ordering::Relaxed);
                Ok(json!(on))
            }
            Some("take") => {
                let published = published()?;
                let venue = v["venue"].as_str().context("Missing venue")?;
                let layout = &v["layout"];
                let size = match venue {
                    "simple" => json!([1280, 720]),
                    "orbit" => json!([1920, 1080]),
                    _ => bail!("Unknown venue"),
                };
                ensure!(layout["size"] == size, "Wrong venue resolution");
                let zones = layout["zones"]
                    .as_array()
                    .filter(|a| !a.is_empty())
                    .context("Missing zones")?;
                for zone in zones {
                    let name = zone["src"].as_str().unwrap_or_default();
                    if let Some(mask) = zone["mask"].as_str().filter(|s| !s.is_empty()) {
                        ensure!(
                            (stage::image_name(mask)
                                && (stage.join(mask).is_file() || media.join(mask).is_file()))
                                || (webm(mask) && media.join(mask).is_file()),
                            "Missing Stage mask"
                        );
                    }
                    match zone["content"].as_str() {
                        Some("chrome") => ensure!(
                            stage.join("chrome-logo.bin").is_file()
                                && stage.join("chrome-logo.png").is_file(),
                            "Missing 3D logo mesh or artwork"
                        ),
                        Some("image") => ensure!(
                            stage::image_name(name)
                                && (stage.join(name).is_file() || media.join(name).is_file()),
                            "Missing Stage image"
                        ),
                        Some("clip") => ensure!(
                            webm(name) && media.join(name).is_file(),
                            "Missing Stage clip"
                        ),
                        _ => {}
                    }
                }
                let fade: u32 = field(v, "fadeMs")?;
                let _writer = self.writer.lock();
                let mut shows = (**published.lock()).clone();
                if let Some(expected) = v.get("expectedRevision") {
                    ensure!(
                        expected.as_u64() == Some(shows[venue]["revision"].as_u64().unwrap_or(0)),
                        "Program changed. Read visuals again"
                    );
                }
                let revision = shows[venue]["revision"]
                    .as_u64()
                    .unwrap_or(0)
                    .checked_add(1)
                    .context("Invalid revision")?;
                let snapshot = json!({"revision":revision,"layout":layout,"fadeMs":fade});
                shows[venue] = snapshot.clone();
                save(root, PROGRAM, &shows)?;
                *published.lock() = Arc::new(shows);
                Ok(snapshot)
            }
            _ => bail!("Unknown visuals action"),
        }
    }
}

fn webm(name: &str) -> bool {
    name.len() <= 80 && name.ends_with(".webm") && stage::asset_name(name)
}

fn import(media: &Path, path: &Path) -> Result<String> {
    let mut source = fs::File::open(path)?;
    ensure!(source.metadata()?.is_file(), "Choose a media file");
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mut header = [0; 12];
    source
        .read_exact(&mut header)
        .context("Incomplete media file")?;
    ensure!(
        match ext.as_str() {
            "png" => header.starts_with(b"\x89PNG\r\n\x1a\n"),
            "webp" => header.starts_with(b"RIFF") && &header[8..] == b"WEBP",
            "webm" => header.starts_with(b"\x1a\x45\xdf\xa3"),
            _ => false,
        },
        "Choose a WebM, PNG or WebP file"
    );
    let stem = path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let stem = stem
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    let stem = if stem.is_empty() { "media" } else { &stem };
    source.rewind()?;
    let mut file = NamedTempFile::new_in(media)?;
    std::io::copy(&mut source, &mut file)?;
    for n in 1u32.. {
        let suffix = if n == 1 {
            String::new()
        } else {
            format!("-{n}")
        };
        let name = format!(
            "{}{suffix}.{ext}",
            &stem[..stem.len().min(40 - suffix.len())]
        );
        if media.parent().unwrap().join(&name).try_exists()? {
            continue;
        }
        match file.persist_noclobber(media.join(&name)) {
            Ok(_) => return Ok(name),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => file = e.file,
            Err(e) => return Err(e.into()),
        }
    }
    bail!("No free media filename")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_edits_never_replace_either_program() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        let mut take = json!({"action":"take","venue":"simple","layout":{"size":[1280,720],"zones":[{"content":"blank","rect":[0,0,1280,720]}]},"fadeMs":500});
        let first = store.command(root, &take)?;
        assert_eq!(first["revision"], 1);
        let mut stale = take.clone();
        stale["expectedRevision"] = json!(0);
        assert!(store.command(root, &stale).is_err());
        assert_eq!(store.shows().unwrap()["simple"]["revision"], 1);
        assert_eq!(first["fadeMs"], 500);
        assert_eq!(first["layout"], take["layout"]);
        take["venue"] = json!("orbit");
        assert!(store.command(root, &take).is_err());
        take["layout"]["size"] = json!([1920, 1080]);
        let orbit = store.command(root, &take)?;
        store.command(
            root,
            &json!({"action":"save","library":{"draft":"private"}}),
        )?;
        let restored = Store::open(root);
        let list = restored.command(root, &json!({"action":"list"}))?;
        assert_eq!(list["shows"], json!({"simple":first,"orbit":orbit}));
        assert_eq!(list["library"]["draft"], "private");
        assert_eq!(restored.command(root, &take)?["revision"], 2);
        Ok(())
    }

    #[test]
    fn flashing_is_limited_until_turned_off_and_that_is_remembered() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        assert!(store.limit_flashing());
        store.command(root, &json!({"action":"limit","on":false}))?;
        assert!(!store.limit_flashing() && !Store::open(root).limit_flashing());
        assert!(store.command(root, &json!({"action":"limit"})).is_err());
        fs::write(root.join(OUTPUT), "{")?;
        assert!(Store::open(root).limit_flashing());
        Ok(())
    }

    #[test]
    fn restarting_requires_a_fresh_take_to_share_the_window() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        let layout = json!({"size":[1920,1080],"zones":[
            {"id":"laptop","content":"window","split":"vj","rect":[0,780,512,300]},
            {"id":"booth","content":"show"}
        ]});
        let take = json!({"action":"take","venue":"orbit","layout":layout,"fadeMs":0});
        store.command(root, &json!({"action":"save","library":{"draft":layout}}))?;
        store.command(root, &take)?;
        assert_eq!(store.shows().unwrap()["orbit"]["layout"], layout);
        let restored = Store::open(root);
        let list = restored.command(root, &json!({"action":"list"}))?;
        let mut expected = layout.clone();
        expected["zones"][0]["content"] = json!("mirror");
        expected["zones"][0]["split"] = json!("dj");
        assert_eq!(list["shows"]["orbit"]["layout"], expected);
        assert_eq!(list["library"]["draft"], layout);
        assert_eq!(restored.command(root, &take)?["revision"], 2);
        assert_eq!(restored.shows().unwrap()["orbit"]["layout"], layout);
        Ok(())
    }

    #[test]
    fn unreadable_program_does_not_block_startup_or_allow_overwrite() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let file = root.join(PROGRAM);
        let take = json!({"action":"take","venue":"simple","layout":{"size":[1280,720],"zones":[{"content":"blank","rect":[0,0,1280,720]}]},"fadeMs":0});
        for bytes in [
            "{",
            r#"{"version":2,"data":{"orbit":{}}}"#,
            r#"{"version":1,"data":null}"#,
        ] {
            fs::write(&file, bytes)?;
            let store = Store::open(root);
            let err = store.command(root, &json!({"action":"list"})).unwrap_err();
            assert!(err.to_string().contains(PROGRAM));
            assert!(store.command(root, &take).is_err());
            assert_eq!(fs::read_to_string(&file)?, bytes);
        }
        fs::rename(&file, root.join("backup"))?;
        fs::create_dir(&file)?;
        let store = Store::open(root);
        assert!(store.command(root, &json!({"action":"list"})).is_err());
        assert!(store.command(root, &take).is_err());
        Ok(())
    }

    #[test]
    fn failed_take_keeps_previous_snapshot() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        let mut take = json!({"action":"take","venue":"simple","layout":{"size":[1280,720],"zones":[{"content":"blank","rect":[0,0,1280,720]}]},"fadeMs":0});
        let first = store.command(root, &take)?;
        take["layout"]["zones"][0]["content"] = json!("clip");
        take["layout"]["zones"][0]["src"] = json!("../missing.webm");
        assert!(store.command(root, &take).is_err());
        assert_eq!(Store::open(root).shows().unwrap()["simple"], first);
        fs::rename(root.join(PROGRAM), root.join("saved"))?;
        fs::create_dir(root.join(PROGRAM))?;
        take["layout"]["zones"][0]["content"] = json!("blank");
        assert!(store.command(root, &take).is_err());
        assert_eq!(store.shows().unwrap()["simple"], first);
        Ok(())
    }

    #[test]
    fn import_preserves_originals_and_existing_media() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        let path = root.join("My Art.WEBP");
        let import = json!({"action":"import","paths":[path]});
        fs::write(&path, b"wrong")?;
        assert!(store.command(root, &import).is_err());
        fs::write(&path, b"RIFF0000WEBP")?;
        assert_eq!(store.command(root, &import)?, json!(["my-art.webp"]));
        fs::write(&path, b"RIFF1111WEBP")?;
        assert_eq!(store.command(root, &import)?, json!(["my-art-2.webp"]));
        assert_eq!(
            fs::read(root.join("Stage/media/my-art.webp"))?,
            b"RIFF0000WEBP"
        );
        assert_eq!(fs::read(path)?, b"RIFF1111WEBP");
        fs::write(root.join("Stage/eclipse.json"), r#"{"name":"Eclipse"}"#)?;
        let list = store.command(root, &json!({"action":"list"}))?;
        assert_eq!(list["layouts"]["eclipse"]["name"], "Eclipse");
        assert_eq!(list["media"], json!(["my-art-2.webp", "my-art.webp"]));
        fs::write(root.join("Stage/my-art-3.webp"), b"RIFF3333WEBP")?;
        assert_eq!(store.command(root, &import)?, json!(["my-art-4.webp"]));
        assert_eq!(fs::read(root.join("Stage/my-art-3.webp"))?, b"RIFF3333WEBP");
        Ok(())
    }
}
