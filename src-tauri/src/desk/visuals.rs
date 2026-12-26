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
    logo: Mutex<Arc<Value>>,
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

/// The logo shader scenes wear: the DJ's own picture, if any, and `use`,
/// which is `selecta`, `yours` or `both`. Anything odd is the Selecta mark.
fn logo_of(root: &Path) -> Value {
    let v = read(root, OUTPUT).unwrap_or_default();
    match (v["logo"]["src"].as_str(), v["logo"]["use"].as_str()) {
        (Some(src), Some(r#use @ ("selecta" | "yours" | "both"))) if stage::logo_name(src) => {
            json!({"src":src,"use":r#use})
        }
        _ => json!({"src":null,"use":"selecta"}),
    }
}

impl Store {
    pub(super) fn open(root: &Path) -> Self {
        Self {
            logo: Mutex::new(Arc::new(logo_of(root))),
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
    pub(super) fn logo(&self) -> Arc<Value> {
        self.logo.lock().clone()
    }
    /// One output setting. The others stay as they are.
    fn keep(&self, root: &Path, key: &str, value: Value) -> Result<()> {
        let _writer = self.writer.lock();
        let mut all = read(root, OUTPUT).unwrap_or_else(|_| json!({}));
        all[key] = value;
        save(root, OUTPUT, &all)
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
                    json!({"media":files,"layouts":layouts,"shows":&*shows,"library":read(root,LIBRARY)?,"limitFlashing":self.limit_flashing(),"logo":&*self.logo()}),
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
                    .map(|p| import(&media, p, &["webm", "png", "webp"]))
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
                self.keep(root, "limitFlashing", json!(on))?;
                self.limit.store(on, Ordering::Relaxed);
                Ok(json!(on))
            }
            Some("logo") => {
                let mut logo = (*self.logo()).clone();
                if v["remove"] == true {
                    logo = json!({"src":null,"use":"selecta"});
                } else if v["pick"] == true {
                    let path: Option<PathBuf> = if v.get("path").is_some() {
                        Some(field(v, "path")?)
                    } else {
                        rfd::FileDialog::new()
                            .add_filter("Your logo", &["png", "webp", "svg"])
                            .pick_file()
                    };
                    let Some(path) = path else { return Ok(logo) };
                    check_logo(&path)?;
                    logo["src"] = json!(import(&media, &path, &["png", "webp", "svg"])?);
                    if logo["use"] == "selecta" {
                        logo["use"] = json!("yours");
                    }
                }
                if let Some(which) = v["use"].as_str() {
                    ensure!(
                        matches!(which, "selecta" | "yours" | "both"),
                        "Unknown logo choice"
                    );
                    ensure!(
                        which == "selecta" || logo["src"].is_string(),
                        "Choose your logo first"
                    );
                    logo["use"] = json!(which);
                }
                self.keep(root, "logo", logo.clone())?;
                *self.logo.lock() = Arc::new(logo.clone());
                Ok(logo)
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

/// A logo comes from anywhere, so its size is known before a browser opens it.
fn check_logo(path: &Path) -> Result<()> {
    let size = fs::metadata(path)?.len();
    ensure!(size <= 16 << 20, "Your logo is larger than 16 MB");
    if path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("svg"))
    {
        ensure!(
            size <= 2 << 20,
            "Your logo is larger than 2 MB. Save it as PNG"
        );
        let text = fs::read_to_string(path).context("Your logo is not a readable SVG")?;
        let text = text.to_ascii_lowercase();
        // It is only ever drawn as an image, which runs nothing and loads
        // nothing. Refuse the rest anyway.
        ensure!(
            text.contains("<svg")
                && !["<script", "<foreignobject", "<!entity", "<iframe"]
                    .iter()
                    .any(|bad| text.contains(bad)),
            "Your logo has more in it than a picture. Save it as PNG"
        );
        return Ok(());
    }
    let (w, h) = image::ImageReader::open(path)?
        .with_guessed_format()?
        .into_dimensions()
        .context("Your logo cannot be read. Choose a PNG, WebP or SVG")?;
    ensure!(
        w >= 16
            && h >= 16
            && w <= 12_000
            && h <= 12_000
            && u64::from(w) * u64::from(h) <= 64_000_000,
        "Your logo is {w} × {h}. Choose one between 16 pixels and 64 megapixels"
    );
    Ok(())
}

fn import(media: &Path, path: &Path, kinds: &[&str]) -> Result<String> {
    let mut source = fs::File::open(path)?;
    ensure!(source.metadata()?.is_file(), "Choose a media file");
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    ensure!(
        kinds.contains(&ext.as_str()),
        "Choose a {} file",
        kinds.join(", ")
    );
    let mut header = [0; 12];
    source
        .read_exact(&mut header)
        .context("Incomplete media file")?;
    ensure!(
        match ext.as_str() {
            "png" => header.starts_with(b"\x89PNG\r\n\x1a\n"),
            "webp" => header.starts_with(b"RIFF") && &header[8..] == b"WEBP",
            "webm" => header.starts_with(b"\x1a\x45\xdf\xa3"),
            // check_logo has read it.
            "svg" => true,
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
    fn a_logo_is_checked_kept_and_leaves_the_limit_alone() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        let logo = |v: Value| store.command(root, &v);
        assert_eq!(*store.logo(), json!({"src":null,"use":"selecta"}));
        assert!(logo(json!({"action":"logo","use":"yours"})).is_err());
        store.command(root, &json!({"action":"limit","on":false}))?;
        let png = root.join("My Logo.png");
        image::RgbaImage::new(64, 20).save(&png)?;
        let pick = |path: &Path| logo(json!({"action":"logo","pick":true,"path":path}));
        assert_eq!(pick(&png)?, json!({"src":"my-logo.png","use":"yours"}));
        logo(json!({"action":"logo","use":"both"}))?;
        assert!(logo(json!({"action":"logo","use":"mine"})).is_err());
        let bad = [
            ("tiny.png", None),
            ("fake.png", Some("GIF89a and then some more")),
            ("run.svg", Some("<svg><SCRIPT>alert(1)</SCRIPT></svg>")),
            (
                "bomb.svg",
                Some("<!DOCTYPE s [<!ENTITY a 'a'>]><svg>&a;</svg>"),
            ),
            ("page.html", Some("<html><svg></svg></html>")),
        ];
        for (name, text) in bad {
            let path = root.join(name);
            match text {
                Some(text) => fs::write(&path, text)?,
                None => image::RgbaImage::new(4, 4).save(&path)?,
            }
            assert!(pick(&path).is_err(), "{name}");
        }
        let both = json!({"src":"my-logo.png","use":"both"});
        assert_eq!(*store.logo(), both);
        let again = Store::open(root);
        assert_eq!(*again.logo(), both);
        assert!(!again.limit_flashing());
        let svg = root.join("flat.svg");
        fs::write(&svg, "<svg viewBox='0 0 2 1'><path d='M0 0h2v1z'/></svg>")?;
        assert_eq!(pick(&svg)?, json!({"src":"flat.svg","use":"both"}));
        // Layouts cannot show an SVG, so it stays out of the media list.
        let list = store.command(root, &json!({"action":"list"}))?;
        assert_eq!(list["media"], json!(["my-logo.png"]));
        assert_eq!(list["logo"]["src"], "flat.svg");
        logo(json!({"action":"logo","remove":true}))?;
        assert_eq!(*store.logo(), json!({"src":null,"use":"selecta"}));
        fs::write(
            root.join(OUTPUT),
            r#"{"version":1,"data":{"logo":{"src":"../a.png","use":"yours"}}}"#,
        )?;
        assert_eq!(
            *Store::open(root).logo(),
            json!({"src":null,"use":"selecta"})
        );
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
