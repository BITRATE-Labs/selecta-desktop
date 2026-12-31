//! Private drafts and published snapshots live outside Stage's HTTP tree.
use super::*;
use std::{
    io::{Read, Seek},
    path::Path,
    time::{Duration, Instant},
};
use tempfile::NamedTempFile;

pub(super) mod actions;
mod layouts;
mod lighting;
mod links;

pub(super) struct Store {
    published: Result<Mutex<Arc<Value>>, String>,
    writer: Mutex<()>,
    limit: std::sync::atomic::AtomicBool,
    logo: Mutex<Arc<Value>>,
    director: Mutex<Arc<Value>>,
    /// Whether a pad holds the picture black, and since when.
    black: Mutex<(bool, Option<Instant>)>,
    lighting: lighting::Link,
    // Present only while the desk requests DJ credits. Never save this in a layout.
    solo_dj: Mutex<String>,
    /// Decks the DJ has in view, or 0 until the desk says. Never saved.
    lanes: std::sync::atomic::AtomicU8,
    /// Who is on stage, as the desk last said. Never saved.
    djs: Mutex<Vec<StageDj>>,
    // A single confirmed public listing. Never store the grant in Program.
    listener: Mutex<links::Links>,
}

/// One tile. `logo` is a public VRDex profile, as `handle/id`.
#[derive(Clone, Serialize, Deserialize)]
struct StageDj {
    name: String,
    color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    logo: Option<String>,
}
impl StageDj {
    fn valid(&self) -> bool {
        self.name.chars().count() <= 28
            && !self.name.chars().any(char::is_control)
            && self.color.len() == 7
            && self.logo.as_deref().is_none_or(|s| profile_of(s).is_some())
    }
}
/// `handle/id` as the public profile it names.
pub(super) fn profile_of(logo: &str) -> Option<selecta_room::stage::Profile> {
    let (slug, id) = logo.split_once('/')?;
    let who = selecta_room::stage::Profile {
        slug: slug.into(),
        id: id.into(),
    };
    who.valid().then_some(who)
}

pub(super) fn read(root: &Path, name: &str) -> Result<Value> {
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

pub(super) fn save(root: &Path, name: &str, data: &Value) -> Result<()> {
    let mut file = NamedTempFile::new_in(root)?;
    serde_json::to_writer(&mut file, &json!({"version":1,"data":data}))?;
    file.as_file().sync_all()?;
    file.persist(root.join(name))?;
    Ok(())
}

const LIBRARY: &str = "visuals-library.json";
const PROGRAM: &str = "visuals-program.json";
const OUTPUT: &str = "visuals-output.json";
const LIMIT: &str = "limitFlashes";

/// The DJ's logo over shader scenes: the picture, if any, whether it is there
/// and its size. Until 0.8.1 it could also come and go: that is on. `mark` is
/// Selecta's own in the corner.
fn logo_of(root: &Path) -> Value {
    let logo = &read(root, OUTPUT).unwrap_or_default()["logo"];
    json!({
        "src": logo["src"].as_str().filter(|s| stage::logo_name(s)),
        "on": logo["on"].as_bool().unwrap_or(logo["use"] != "off"),
        "size": logo["size"].as_f64().map_or(1., logo_size),
        "mark": logo["mark"] != false,
    })
}
fn logo_size(size: f64) -> f64 {
    size.clamp(0.5, 1.3)
}

/// Bars from one scene to the next. 0 is Off.
const PACES: [u64; 5] = [0, 8, 16, 32, 64];
fn division_of(value: &Value) -> Option<Value> {
    let mode = value["mode"]
        .as_str()
        .filter(|m| matches!(*m, "fixed" | "rotate" | "drift" | "off"))?;
    let bars = value["bars"]
        .as_u64()
        .filter(|n| *n > 0 && PACES.contains(n))?;
    let edge = value["edge"]
        .as_u64()
        .filter(|n| [0, 35, 100].contains(n))?;
    let tint = value["tint"]
        .as_u64()
        .filter(|n| [25, 50, 75, 100].contains(n))?;
    Some(json!({"mode":mode,"bars":bars,"edge":edge,"tint":tint}))
}
/// What the Director does: how often it changes the scene, which ones a person
/// switched on or off, and the one asked for last.
fn director_of(root: &Path) -> Value {
    let saved = &read(root, OUTPUT).unwrap_or_default()["director"];
    let uses: serde_json::Map<_, _> = saved["uses"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(id, on)| stage::layout_name(id) && on.is_boolean())
        .map(|(id, on)| (id.clone(), on.clone()))
        .collect();
    let mut direction = json!({
        "every": saved["every"].as_u64().filter(|n| PACES.contains(n)).unwrap_or(8),
        "uses": uses,
        "scene": saved["scene"].as_str().filter(|s| stage::layout_name(s)),
        "asked": 0,
    });
    if let Some(division) = division_of(&saved["division"]) {
        direction["division"] = division;
    }
    direction
}

fn ask(direction: &mut Value, scene: &str) {
    direction["scene"] = json!(scene);
    // Asking for the same one again counts too.
    direction["asked"] = json!(direction["asked"].as_u64().unwrap_or(0) + 1);
}

/// Who draws the picture that OBS and others show.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Way {
    /// Selecta, once, and sends it through Spout.
    Spout,
    /// OBS's own browser, from the web page.
    Page,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Choice {
    /// None until the DJ chooses. Then Selecta goes by what OBS has.
    pub way: Option<Way>,
    pub rate: u32,
    pub clear: bool,
    /// Sent also while OBS has no source for it, by venue.
    pub always: [bool; 2],
}
impl Default for Choice {
    fn default() -> Self {
        Self {
            way: None,
            rate: 30,
            clear: false,
            always: [false; 2],
        }
    }
}

impl Store {
    pub(super) fn output(&self, root: &Path) -> Choice {
        let saved = read(root, OUTPUT).unwrap_or_default()["output"].take();
        serde_json::from_value(saved)
            .ok()
            .filter(|c: &Choice| matches!(c.rate, 30 | 60))
            .unwrap_or_default()
    }
    pub(super) fn set_output(&self, root: &Path, choice: &Choice) -> Result<()> {
        self.keep(root, "output", json!(choice))
    }
    pub(super) fn open(root: &Path) -> Self {
        Self {
            logo: Mutex::new(Arc::new(logo_of(root))),
            director: Mutex::new(Arc::new(director_of(root))),
            black: Mutex::default(),
            lighting: lighting::Link::default(),
            solo_dj: Mutex::default(),
            lanes: std::sync::atomic::AtomicU8::new(0),
            djs: Mutex::default(),
            listener: Mutex::default(),
            published: read(root, PROGRAM)
                .map(|mut shows| {
                    // A fresh session needs an explicit Take for each venue.
                    // Leave private drafts untouched.
                    for venue in visuals_status::VENUES {
                        let Some(zones) = shows
                            .get_mut(venue)
                            .and_then(|show| show.pointer_mut("/layout/zones"))
                            .and_then(Value::as_array_mut)
                        else {
                            continue;
                        };
                        for zone in zones {
                            if zone["content"] == "spout" {
                                zone["bypassed"] = json!(true);
                            }
                            if venue == "orbit" && zone["id"] == "laptop" && zone["content"] == "window" {
                                zone["content"] = json!("mirror");
                                zone["split"] = json!("dj");
                            }
                        }
                    }
                    Mutex::new(Arc::new(shows))
                })
                .map_err(|e| format!("Cannot read {PROGRAM} ({e}). Restore the file or move it aside in your profile, then restart Selecta.")),
            writer: Mutex::default(),
            // Off until asked for. A damaged file must not turn it off. 0.8.0
            // saved it as `limitFlashing`, which was on for everyone.
            limit: std::sync::atomic::AtomicBool::new(
                read(root, OUTPUT).map_or(true, |v| v[LIMIT] == true),
            ),
        }
    }
    pub(super) fn limit_flashing(&self) -> bool {
        self.limit.load(Ordering::Relaxed)
    }
    pub(super) fn logo(&self) -> Arc<Value> {
        self.logo.lock().clone()
    }
    pub(super) fn director(&self) -> Arc<Value> {
        self.director.lock().clone()
    }
    pub(super) fn dmx(&self) -> Option<Arc<Value>> {
        self.lighting.current()
    }
    pub(super) fn solo_dj(&self) -> String {
        self.solo_dj
            .try_lock()
            .map(|name| name.clone())
            .unwrap_or_default()
    }
    pub(super) fn write_lanes(&self, state: &mut Value) {
        let lanes = self.lanes.load(Ordering::Relaxed);
        if lanes > 0 {
            state["lanes"] = json!(lanes);
        }
    }
    /// A replay shows nobody. A busy lock keeps the last frame's tiles.
    pub(super) fn write_djs(&self, state: &mut Value) {
        if !state["review"].is_null() {
            state["djs"] = json!([]);
        } else if let Some(djs) = self.djs.try_lock() {
            state["djs"] = json!(*djs);
        }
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
        if v["action"] == "dmx" {
            ensure!(
                v.get("agentRequest").is_none(),
                "Use the lighting desk to send DMX."
            );
            return self.lighting.update(&v["state"]);
        }
        if v["action"] == "listener_link" {
            return self.grant_link(v);
        }
        if v["action"] == "solo_dj" {
            let name = v["name"].as_str().unwrap_or_default().trim();
            ensure!(
                name.chars().count() <= 28 && !name.chars().any(char::is_control),
                "Invalid DJ name"
            );
            *self.solo_dj.lock() = name.to_owned();
            return Ok(Value::Null);
        }
        if v["action"] == "lanes" {
            let count: u8 = field(v, "count")?;
            ensure!((1..=16).contains(&count), "Invalid deck count");
            self.lanes.store(count, Ordering::Relaxed);
            return Ok(Value::Null);
        }
        if v["action"] == "djs" {
            let djs: Vec<StageDj> = serde_json::from_value(v["djs"].clone())?;
            ensure!(
                djs.len() <= 8 && djs.iter().all(StageDj::valid),
                "Invalid DJs"
            );
            *self.djs.lock() = djs;
            return Ok(Value::Null);
        }
        let stage = root.join("Stage");
        let media = stage.join("media");
        fs::create_dir_all(&media)?;
        match v["action"].as_str() {
            Some("list") => self.list(root, &stage, &media),
            Some("import") => import_media(v, &media),
            Some("export_layout") => export_layout(v),
            Some("layout") => {
                let _writer = self.writer.lock();
                layouts::change(root, &stage, v)
            }
            Some("save") => {
                ensure!(v["library"].is_object(), "Missing visuals library");
                let _writer = self.writer.lock();
                save(root, LIBRARY, &v["library"])?;
                Ok(Value::Null)
            }
            Some("limit") => {
                if let Some(on) = v["on"].as_bool() {
                    self.keep(root, LIMIT, json!(on))?;
                    self.limit.store(on, Ordering::Relaxed);
                }
                Ok(json!(self.limit_flashing()))
            }
            Some("logo") => self.change_logo(root, &media, v),
            Some("director") => self.change_director(root, v),
            Some("take") => self.take(root, &stage, &media, v),
            _ => bail!("Unknown visuals action"),
        }
    }

    fn published(&self) -> Result<&Mutex<Arc<Value>>> {
        self.published
            .as_ref()
            .map_err(|message| anyhow!("{message}"))
    }

    fn list(&self, root: &Path, stage: &Path, media: &Path) -> Result<Value> {
        let shows = self.published()?.lock().clone();
        let mut files = Vec::new();
        let mut layouts = json!({});
        list_media(stage, false, &mut files, &mut layouts)?;
        list_media(media, true, &mut files, &mut layouts)?;
        files.sort();
        files.dedup();
        let mut list = json!({
            "media": files, "layouts": layouts, "shows": &*shows,
            "library": read(root, LIBRARY)?, "logo": &*self.logo(), "director": &*self.director(),
        });
        layouts::attach(root, &mut list);
        Ok(list)
    }

    fn change_logo(&self, root: &Path, media: &Path, v: &Value) -> Result<Value> {
        let mut logo = (*self.logo()).clone();
        if v["remove"] == true {
            logo["src"] = Value::Null;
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
            logo["src"] = json!(import(media, &path, &["png", "webp", "svg"])?);
        }
        for key in ["on", "mark"] {
            if let Some(on) = v[key].as_bool() {
                logo[key] = json!(on);
            }
        }
        if let Some(size) = v["size"].as_f64() {
            logo["size"] = json!(logo_size(size));
        }
        self.keep(root, "logo", logo.clone())?;
        *self.logo.lock() = Arc::new(logo.clone());
        Ok(logo)
    }
    fn change_director(&self, root: &Path, v: &Value) -> Result<Value> {
        let mut held = self.director.lock();
        let mut next = (**held).clone();
        if let Some(every) = v.get("every") {
            ensure!(
                every.as_u64().is_some_and(|n| PACES.contains(&n)),
                "Unknown pace"
            );
            next["every"] = every.clone();
        }
        if let Some(division) = v.get("division") {
            next["division"] = division_of(division).context("Unknown deck split")?;
        }
        if let Some(uses) = v["uses"].as_object() {
            for (id, on) in uses {
                ensure!(stage::layout_name(id) && on.is_boolean(), "Unknown visual");
                next["uses"][id] = on.clone();
            }
        }
        if let Some(scene) = v["scene"].as_str() {
            ensure!(stage::layout_name(scene), "Unknown visual");
            ask(&mut next, scene);
        }
        *held = Arc::new(next.clone());
        // A pad may ask for a look while this waits for the disk.
        drop(held);
        self.keep(root, "director", (*self.director()).clone())?;
        Ok(next)
    }

    fn take(&self, root: &Path, stage: &Path, media: &Path, v: &Value) -> Result<Value> {
        let published = self.published()?;
        let venue = v["venue"].as_str().context("Missing venue")?;
        let layout = &v["layout"];
        check_layout(stage, media, venue, layout)?;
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
        let previous = std::mem::replace(&mut shows[venue], snapshot.clone());
        save(root, PROGRAM, &shows)?;
        self.listener.lock().taken(venue, &previous, &snapshot);
        *published.lock() = Arc::new(shows);
        Ok(snapshot)
    }
}

fn list_media(dir: &Path, media: bool, files: &mut Vec<String>, layouts: &mut Value) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if stage::image_name(&name) || (media && webm(&name)) {
            files.push(name);
        } else if !media
            && let Some(key) = name.strip_suffix(".json")
            && stage::layout_name(key)
            && let Ok(bytes) = fs::read(entry.path())
            && let Ok(layout) = serde_json::from_slice::<Value>(&bytes)
        {
            layouts[key] = layout;
        }
    }
    Ok(())
}

fn import_media(v: &Value, media: &Path) -> Result<Value> {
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
        .map(|p| import(media, p, &["webm", "png", "webp"]))
        .collect::<Result<Vec<_>>>()?;
    Ok(json!(names))
}

fn export_layout(v: &Value) -> Result<Value> {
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
    let file = NamedTempFile::new_in(path.parent().context("Missing layout directory")?)?;
    std::io::Write::write_all(&mut file.as_file(), &bytes)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(Value::Null)
}

fn layout_zones<'a>(venue: &str, layout: &'a Value) -> Result<&'a [Value]> {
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
    Ok(zones)
}

fn check_layout(stage: &Path, media: &Path, venue: &str, layout: &Value) -> Result<()> {
    for zone in layout_zones(venue, layout)? {
        check_zone(stage, media, zone)?;
    }
    Ok(())
}

fn check_zone(stage: &Path, media: &Path, zone: &Value) -> Result<()> {
    let image = |name: &str| {
        stage::image_name(name) && (stage.join(name).is_file() || media.join(name).is_file())
    };
    let clip = |name: &str| webm(name) && media.join(name).is_file();
    let name = zone["src"].as_str().unwrap_or_default();
    if let Some(mask) = zone["mask"].as_str().filter(|s| !s.is_empty()) {
        ensure!(image(mask) || clip(mask), "Missing Stage mask");
    }
    match zone["content"].as_str() {
        Some("chrome") => ensure!(
            stage.join("chrome-logo.bin").is_file() && stage.join("chrome-logo.png").is_file(),
            "Missing 3D logo mesh or artwork"
        ),
        Some("image") => ensure!(image(name), "Missing Stage image"),
        Some("webcam") => ensure!(
            zone["shape"] != "logo" || image(name),
            "Missing webcam logo"
        ),
        Some("clip") => ensure!(clip(name), "Missing Stage clip"),
        _ => {}
    }
    Ok(())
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

fn check_media(source: &mut fs::File, ext: &str) -> Result<()> {
    let mut header = [0; 12];
    source
        .read_exact(&mut header)
        .context("Incomplete media file")?;
    ensure!(
        match ext {
            "png" => header.starts_with(b"\x89PNG\r\n\x1a\n"),
            "webp" => header.starts_with(b"RIFF") && &header[8..] == b"WEBP",
            "webm" => header.starts_with(b"\x1a\x45\xdf\xa3"),
            // check_logo has read it.
            "svg" => true,
            _ => false,
        },
        "Choose a WebM, PNG or WebP file"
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
    check_media(&mut source, &ext)?;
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
    fn room_layers_require_the_same_public_room_and_a_manual_take() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        let room = "0".repeat(64);
        let code = "0".repeat(6);
        let mut take = json!({"action":"take","venue":"simple","fadeMs":0,
        "layout":{"size":[1280,720],"zones":[
            {"id":"base","content":"blank","rect":[0,0,1280,720]},
            {"id":"link","content":"room-code","rect":[10,20,270,86]}
        ]}});
        let mut enable =
            json!({"action":"listener_link","venue":"simple","room":room,"code":code,"revision":1});
        assert!(store.command(root, &enable).is_err());
        store.command(root, &take)?;
        store.command(root, &enable)?;
        let mut packet = json!({"at":1});
        let listed = || Some(Some(room.clone()));
        store.write_links(&mut packet, listed);
        assert_eq!(packet["roomLayers"]["simple"]["code"], code);
        assert!(packet["roomLayers"]["orbit"].is_null() && packet["listenerCode"].is_null());
        // Repeated mixer samples still recheck the directory, even if a read was busy.
        store.write_links(&mut packet, || None);
        assert!(packet["roomLayers"].is_null());
        store.write_links(&mut packet, listed);
        assert_eq!(packet["roomLayers"]["simple"]["code"], code);
        take["layout"]["zones"][0]["color"] = json!("#111111");
        store.command(root, &take)?;
        store.write_links(&mut packet, listed);
        assert_eq!(
            packet["roomLayers"]["simple"],
            json!({"code":code,"first":1,"last":2})
        );
        take["layout"]["zones"][1]["join"] = json!(true);
        store.command(root, &take)?;
        store.write_links(&mut packet, listed);
        assert!(packet["roomLayers"].is_null());
        assert!(store.command(root, &enable).is_err());
        enable["revision"] = json!(3);
        store.command(root, &enable)?;
        store.write_links(&mut packet, listed);
        assert_eq!(packet["roomLayers"]["simple"]["first"], 3);
        store.write_links(&mut packet, || Some(None));
        assert!(packet["roomLayers"].is_null());
        store.write_links(&mut packet, listed);
        assert!(packet["roomLayers"].is_null());
        store.command(root, &enable)?;
        let reopened = Store::open(root);
        reopened.write_links(&mut packet, listed);
        assert!(packet["roomLayers"].is_null());
        assert!(!super::read(root, PROGRAM)?.to_string().contains(&room));
        take["venue"] = json!("orbit");
        take["layout"]["size"] = json!([1920, 1080]);
        store.command(root, &take)?;
        enable["venue"] = json!("orbit");
        enable["revision"] = json!(1);
        store.command(root, &enable)?;
        store.write_links(&mut packet, listed);
        assert_eq!(packet["roomLayers"]["orbit"]["code"], code);
        assert_eq!(packet["roomLayers"]["simple"]["code"], code);
        store.write_links(&mut packet, || Some(Some("1".repeat(64))));
        store.write_links(&mut packet, listed);
        assert!(packet["roomLayers"].is_null());
        Ok(())
    }

    #[test]
    fn only_the_chosen_public_room_can_keep_the_listener_link() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        let room = "0".repeat(64);
        let code = "0".repeat(6);
        let enable = json!({"action":"listener_link","room":room,"code":code});
        assert!(store.command(root, &enable).is_err());
        let mut take = json!({
            "action":"take","venue":"simple","fadeMs":0,
            "layout":{"size":[1280,720],"streamPreset":true,
                "zones":[{"id":"field","content":"blank","rect":[0,0,1280,720]}]}
        });
        store.command(root, &take)?;
        let link = |store: &Store, listed: Option<String>| {
            let mut state = json!({});
            store.write_links(&mut state, || Some(listed));
            state["listenerCode"]
                .as_str()
                .map(|c| (c.to_owned(), state["listenerJoin"] == true))
        };
        let read = || link(&store, Some(room.clone()));
        assert_eq!(read(), None);
        store.command(root, &enable)?;
        assert_eq!(read(), Some((code.clone(), false)));
        let mut open = enable.clone();
        open["join"] = json!(true);
        store.command(root, &open)?;
        assert_eq!(read(), Some((code.clone(), true)));
        assert_eq!(link(&Store::open(root), Some(room.clone())), None);
        assert!(!super::read(root, PROGRAM)?.to_string().contains(&room));
        for changed in [None, Some("1".repeat(64))] {
            store.command(root, &enable)?;
            assert_eq!(link(&store, changed), None);
            assert_eq!(read(), None);
        }
        store.command(root, &enable)?;
        let mut invalid = enable.clone();
        invalid["code"] = json!("x".repeat(6));
        assert!(store.command(root, &invalid).is_err());
        assert_eq!(read(), None);
        store.command(root, &enable)?;
        take["layout"]["streamPreset"] = json!(false);
        store.command(root, &take)?;
        assert_eq!(read(), None);
        Ok(())
    }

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
    fn flashing_is_limited_once_turned_on_and_that_is_remembered() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        // 0.8.0 had it on for everyone. That choice was not the DJ's.
        save(root, OUTPUT, &json!({"limitFlashing":true}))?;
        let store = Store::open(root);
        assert!(!store.limit_flashing());
        store.command(root, &json!({"action":"limit","on":true}))?;
        assert!(store.limit_flashing() && Store::open(root).limit_flashing());
        let asked = store.command(root, &json!({"action":"limit"}))?;
        assert_eq!(asked, true);
        store.command(root, &json!({"action":"limit","on":false}))?;
        assert!(!store.limit_flashing() && !Store::open(root).limit_flashing());
        fs::write(root.join(OUTPUT), "{")?;
        assert!(Store::open(root).limit_flashing());
        Ok(())
    }

    fn reject_invalid_logos(root: &Path, pick: impl Fn(&Path) -> Result<Value>) -> Result<()> {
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
        Ok(())
    }

    #[test]
    fn a_logo_is_checked_kept_and_leaves_the_limit_alone() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        let logo = |v: Value| store.command(root, &v);
        let none = json!({"src":null,"on":true,"size":1.,"mark":true});
        assert_eq!(*store.logo(), none);
        store.command(root, &json!({"action":"limit","on":true}))?;
        let png = root.join("My Logo.png");
        image::RgbaImage::new(64, 20).save(&png)?;
        let pick = |path: &Path| logo(json!({"action":"logo","pick":true,"path":path}));
        assert_eq!(
            pick(&png)?,
            json!({"src":"my-logo.png","on":true,"size":1.,"mark":true})
        );
        logo(json!({"action":"logo","on":false,"size":9}))?;
        logo(json!({"action":"logo","mark":false}))?;
        reject_invalid_logos(root, pick)?;
        let kept = json!({"src":"my-logo.png","on":false,"size":1.3,"mark":false});
        assert_eq!(*store.logo(), kept);
        let again = Store::open(root);
        assert_eq!(*again.logo(), kept);
        assert!(again.limit_flashing());
        let svg = root.join("flat.svg");
        fs::write(&svg, "<svg viewBox='0 0 2 1'><path d='M0 0h2v1z'/></svg>")?;
        assert_eq!(
            pick(&svg)?,
            json!({"src":"flat.svg","on":false,"size":1.3,"mark":false})
        );
        // Layouts cannot show an SVG, so it stays out of the media list.
        let list = store.command(root, &json!({"action":"list"}))?;
        assert_eq!(list["media"], json!(["my-logo.png"]));
        assert_eq!(list["logo"]["src"], "flat.svg");
        logo(json!({"action":"logo","remove":true}))?;
        assert_eq!(
            *store.logo(),
            json!({"src":null,"on":false,"size":1.3,"mark":false})
        );
        // From before it was on or off.
        for (was, on) in [("now", true), ("always", true), ("off", false)] {
            let data = json!({"version":1,"data":{"logo":{"src":"../a.png","use":was}}});
            fs::write(root.join(OUTPUT), data.to_string())?;
            assert_eq!(
                *Store::open(root).logo(),
                json!({"src":null,"on":on,"size":1.,"mark":true})
            );
        }
        Ok(())
    }

    #[test]
    fn the_director_remembers_its_pace_and_its_scenes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        let ask = |mut v: Value| {
            v["action"] = json!("director");
            store.command(root, &v)
        };
        let new = json!({"every":8,"uses":{},"scene":null,"asked":0});
        assert_eq!(*store.director(), new);
        store.command(root, &json!({"action":"logo","size":0.7}))?;
        ask(json!({"every":0,"scene":"lens"}))?;
        let division = json!({"mode":"rotate","edge":0,"tint":50,"bars":8});
        ask(json!({"division":division}))?;
        ask(json!({"uses":{"ink":false}}))?;
        ask(json!({"uses":{"logo":true}, "scene":"lens"}))?;
        for bad in [
            json!({"every":7}),
            json!({"division":{"mode":"rotate","edge":0,"tint":50,"bars":0}}),
            json!({"division":{"mode":"blink","edge":100,"tint":200,"bars":8}}),
            json!({"scene":"../x"}),
            json!({"uses":{"ink":3}}),
        ] {
            assert!(ask(bad).is_err());
        }
        let mut kept = json!({"every":0,"uses":{"ink":false,"logo":true},"scene":"lens","asked":2});
        kept["division"] = division;
        assert_eq!(*store.director(), kept);
        let again = Store::open(root);
        kept["asked"] = json!(0);
        assert_eq!(*again.director(), kept);
        assert_eq!(again.logo()["size"], 0.7);
        fs::write(root.join(OUTPUT), r#"{"version":1,"data":{"director":3}}"#)?;
        assert_eq!(*Store::open(root).director(), new);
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
