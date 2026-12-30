//! Duplicate only the settings and assets that describe a setup. The new
//! folder is unpublished until its owner has finished all of the copies.
use super::*;
use std::{
    io::{self, BufReader, Write},
    path::Path,
};

const DECKS: &str = "decks.json";

impl Desk {
    pub(crate) fn save_setup(&self) -> Result<()> {
        self.saved_setup().map(drop)
    }

    pub(crate) fn copy_setup(&self, target: &Path) -> Result<()> {
        let _to = pin_path(target)?;
        ensure!(
            target.read_dir()?.next().is_none(),
            "Choose an empty profile folder."
        );
        let _from = pin_path(&self.root)?;
        let decks = duplicate_decks(self.saved_setup()?)?;
        write_json(target, DECKS, &decks)?;
        self.copy_devices(target)?;
        self.copy_visuals(target)?;
        copy_stage(&self.root, target)
    }

    fn saved_setup(&self) -> Result<Value> {
        let _root = pin_path(&self.root)?;
        let file = self.root.join(DECKS);
        // Never replace a link, even if a pending write would repair it.
        drop(open_plain(&file, false)?);
        let mut state = self.preferences.request(&json!({}))?;
        self.preferences.flush();
        if let Some(error) = self.preferences.error() {
            bail!(error);
        }
        let mut wanted = state["values"].take();
        if !state["about"].is_null() {
            wanted["about"] = state["about"].take();
        }
        // The normal UI can also collect a writer error. Check the document
        // itself before declaring a switch safe, including a concurrent edit.
        let actual = read_json(&file)?.context("Deck settings were not saved.")?;
        // Compare both through the same JSON number parser. Some f32 control
        // positions land either side of a rounding boundary as f64 values.
        let expected: Value = serde_json::from_slice(&serde_json::to_vec(&wanted)?)?;
        ensure!(
            actual == expected,
            "Deck settings changed or could not be saved. Try again."
        );
        Ok(wanted)
    }

    fn copy_devices(&self, target: &Path) -> Result<()> {
        if open_plain(&self.root.join("midi.json"), false)?.is_some() {
            // The mapping excludes the learner, held buttons and port sessions.
            let controls = serde_json::to_value(&self.midi.state.lock().controls)?;
            write_json(target, "midi.json", &controls)?;
        }
        if let Some(mut ports) = read_json(&self.root.join("controller-ports.json"))? {
            clean_ports(&mut ports)?;
            write_json(target, "controller-ports.json", &ports)?;
        }
        if let Some(mic) = read_json(&self.root.join("microphone.json"))? {
            let saved: audio::SavedMic = serde_json::from_value(mic)?;
            // The input remains closed. Only remember the chosen device.
            write_json(target, "microphone.json", &json!({"device":saved.device}))?;
        }
        Ok(())
    }
}

fn clean_ports(ports: &mut Value) -> Result<()> {
    keep(ports, &["model", "input", "output"])?;
    ensure!(
        ports["model"].is_null()
            || matches!(
                ports["model"].as_str(),
                Some("FLX2" | "FLX4" | "FLX6" | "FLX10" | "GRV6" | "400" | "1000" | "XDJ-AZ")
            ),
        "Unknown controller model."
    );
    for end in ["input", "output"] {
        if !ports[end].is_null() {
            let port: crate::midi::Port = serde_json::from_value(ports[end].take())?;
            ports[end] = json!(port);
        }
    }
    Ok(())
}

// The effective sparse values and migration bookkeeping belong together.
// Retired settings, undo payloads and consent history stay with the original.
fn duplicate_decks(mut saved: Value) -> Result<Value> {
    let registry: Value =
        serde_json::from_str(include_str!("../../../src/settings-registry.json"))?;
    let mut about = saved["about"].take();
    let values = saved.as_object_mut().context("Missing deck settings.")?;
    values.retain(|key, _| {
        let name = key.split('@').next().unwrap_or_default();
        let definition = &registry[name];
        let setting =
            (key == name && definition["native"] == true) || definition.get("default").is_some();
        key == "last"
            || setting
                && !matches!(
                    name,
                    "room.startup"
                        | "room.listed"
                        | "room.offerTheme"
                        | "room.askLibrary"
                        | "voice.mode"
                        | "vrdex.pictures"
                        | "labs.enrichment"
                )
    });
    if !about.is_null() {
        keep(&mut about, &["from", "shown", "done", "by"])?;
        if let Some(by) = about["by"].as_object_mut() {
            by.retain(|key, _| values.contains_key(key));
        }
        saved["about"] = about;
    }
    Ok(saved)
}

fn keep(data: &mut Value, keys: &[&str]) -> Result<()> {
    let object = data.as_object_mut().context("Invalid setup document.")?;
    object.retain(|k, _| keys.contains(&k.as_str()));
    Ok(())
}

const LIBRARY: &str = "visuals-library.json";
const LAYOUTS: &str = "visuals-layouts.json";
const PROGRAM: &str = "visuals-program.json";
const OUTPUT: &str = "visuals-output.json";

impl Desk {
    fn copy_visuals(&self, target: &Path) -> Result<()> {
        for name in [LIBRARY, LAYOUTS, PROGRAM, OUTPUT] {
            let Some(mut doc) = read_json(&self.root.join(name))? else {
                continue;
            };
            ensure!(
                doc["version"] == 1 && doc["data"].is_object(),
                "Unsupported visuals file."
            );
            let mut data = doc["data"].take();
            match name {
                LIBRARY => copy_scenes(&mut data, false)?,
                PROGRAM => copy_scenes(&mut data, true)?,
                LAYOUTS => copy_layouts(&mut data)?,
                _ => data = self.output_settings(&data),
            }
            write_json(target, name, &json!({"version":1, "data":data}))?;
        }
        Ok(())
    }

    fn output_settings(&self, data: &Value) -> Value {
        let mut output: visuals::Choice =
            serde_json::from_value(data["output"].clone()).unwrap_or_default();
        output.always = [false; 2];
        let mut director = (*self.visuals.director()).clone();
        director["asked"] = json!(0);
        json!({
            "output":output,"limitFlashes":self.visuals.limit_flashing(),
            "director":director, "logo": &*self.visuals.logo()
        })
    }
}

fn copy_scenes(data: &mut Value, program: bool) -> Result<()> {
    keep(data, &["simple", "orbit"])?;
    for scene in data.as_object_mut().unwrap().values_mut() {
        let key = if program {
            keep(scene, &["revision", "fadeMs", "layout"])?;
            "layout"
        } else {
            keep(scene, &["draft", "banks", "bank", "tags", "selected"])?;
            clean_bank_media(scene)?;
            "draft"
        };
        if let Some(layout) = scene.get_mut(key) {
            clean_layout(layout, program)?;
        }
    }
    Ok(())
}

fn clean_bank_media(scene: &mut Value) -> Result<()> {
    if let Some(banks) = scene.get_mut("banks").and_then(Value::as_array_mut) {
        for bank in banks {
            keep(bank, &["name", "clips"])?;
            if let Some(clips) = bank.get_mut("clips").and_then(Value::as_array_mut) {
                clips.retain(|v| v.as_str().is_some_and(is_media));
            }
        }
    }
    if let Some(tags) = scene.get_mut("tags").and_then(Value::as_object_mut) {
        tags.retain(|name, tag| {
            is_media(name)
                && matches!(
                    tag.as_str(),
                    Some("build" | "breakdown" | "drop" | "steady")
                )
        });
    }
    Ok(())
}

fn copy_layouts(data: &mut Value) -> Result<()> {
    keep(data, &["revision", "items"])?;
    let items = data["items"]
        .as_array_mut()
        .context("Missing saved layouts.")?;
    for item in items {
        keep(item, &["id", "venue", "name", "layout"])?;
        clean_layout(&mut item["layout"], false)?;
    }
    Ok(())
}

// The draft can still describe how a webcam would look. A published layout
// must not request the old camera or window when the new profile first opens.
fn clean_layout(layout: &mut Value, program: bool) -> Result<()> {
    keep(
        layout,
        &["name", "note", "size", "background", "deck_colors", "zones"],
    )?;
    for zone in layout["zones"]
        .as_array_mut()
        .context("Missing layout layers.")?
    {
        keep(
            zone,
            &[
                "id",
                "rect",
                "uv",
                "content",
                "inset",
                "rotate",
                "flip",
                "deck",
                "beats",
                "scroll",
                "part",
                "parts",
                "titles",
                "display",
                "text",
                "src",
                "effects",
                "intensity",
                "flashes",
                "color",
                "style",
                "variant",
                "scene",
                "bands",
                "band",
                "split",
                "shape",
                "zoom",
                "panX",
                "panY",
                "mirror",
                "border",
                "borderColor",
                "glow",
                "key",
                "keyStrength",
                "blend",
                "stack",
                "mask",
                "invertMask",
                "maskFeather",
                "maskBias",
                "opacity",
                "opacityBand",
                "opacityDepth",
                "overlay",
            ],
        )?;
        for field in ["src", "mask"] {
            if zone
                .get(field)
                .is_some_and(|v| !v.as_str().is_some_and(is_media))
            {
                zone.as_object_mut().unwrap().remove(field);
            }
        }
        if program
            && matches!(
                zone["content"].as_str(),
                Some("webcam" | "window" | "spout")
            )
        {
            keep(
                zone,
                &["id", "rect", "uv", "inset", "rotate", "flip", "overlay"],
            )?;
            zone["content"] = json!("blank");
            zone["color"] = json!("#000000");
        }
    }
    Ok(())
}

fn copy_stage(root: &Path, target: &Path) -> Result<()> {
    let source = root.join("Stage");
    let Some(_stage) = open_plain(&source, true)? else {
        return Ok(());
    };
    let stage = target.join("Stage");
    copy_assets(&source, &stage, false)?;
    let media = source.join("media");
    if let Some(_media) = open_plain(&media, true)? {
        copy_assets(&media, &stage.join("media"), true)?;
    }
    Ok(())
}

// The Stage server accepts only these two levels. Files elsewhere, including
// exports, diagnostic dumps and settings in the profile, are not media.
fn copy_assets(source: &Path, target: &Path, media: bool) -> Result<()> {
    fs::create_dir(target)?;
    let _folder = pin_path(target)?;
    for entry in source.read_dir()? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !media && name.strip_suffix(".json").is_some_and(stage::layout_name) {
            copy_layout_asset(&entry.path(), target, &name)?;
        } else if allowed_media(&name, media) {
            copy_media_file(&entry.path(), &target.join(name))?;
        }
    }
    Ok(())
}

fn copy_media_file(source: &Path, target: &Path) -> Result<()> {
    let mut input = open_plain(source, false)?.context("Missing Stage media.")?;
    let bytes = input.metadata()?.len();
    let mut out = fs::File::create_new(target)?;
    ensure!(
        io::copy(&mut input, &mut out)? == bytes,
        "Stage media changed during the copy."
    );
    out.sync_all()?;
    Ok(())
}

fn copy_layout_asset(path: &Path, target: &Path, name: &str) -> Result<()> {
    let input = open_plain(path, false)?.context("Missing Stage layout.")?;
    let raw = io::read_to_string(input)?;
    let original: Value = serde_json::from_str(&raw)?;
    if !original["zones"].is_array() {
        return Ok(());
    }
    let mut layout = original.clone();
    clean_layout(&mut layout, false)?;
    // Stage recognizes untouched shipped layouts by their original bytes.
    if layout == original {
        write_bytes(target, name, raw.as_bytes())
    } else {
        write_json(target, name, &layout)
    }
}

fn allowed_media(name: &str, media: bool) -> bool {
    if media {
        is_media(name) || stage::logo_name(name)
    } else {
        stage::logo_name(name) || name == "chrome-logo.bin"
    }
}

fn is_media(name: &str) -> bool {
    stage::image_name(name)
        || (name.len() <= 80 && name.ends_with(".webm") && stage::asset_name(name))
}

fn read_json(path: &Path) -> Result<Option<Value>> {
    let Some(file) = open_plain(path, false)? else {
        return Ok(None);
    };
    let value =
        serde_json::from_reader(BufReader::new(file)).context("Cannot read a setup file.")?;
    Ok(Some(value))
}

fn write_json(target: &Path, name: &str, data: &Value) -> Result<()> {
    write_bytes(target, name, &serde_json::to_vec_pretty(data)?)
}

fn write_bytes(target: &Path, name: &str, bytes: &[u8]) -> Result<()> {
    let mut file = fs::File::create_new(target.join(name))?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

pub(super) fn pin_path(path: &Path) -> Result<Vec<fs::File>> {
    let full = std::path::absolute(path)?;
    let mut pinned = Vec::new();
    for dir in full.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let file = open_plain(dir, true)?.context("Missing profile folder.")?;
        pinned.push(file);
    }
    Ok(pinned)
}

#[cfg(windows)]
fn check_attributes(attributes: u32) -> Result<()> {
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
    ensure!(
        attributes & FILE_ATTRIBUTE_REPARSE_POINT == 0,
        "A setup item is a link."
    );
    Ok(())
}

fn plain(meta: &fs::Metadata, directory: bool) -> Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        check_attributes(meta.file_attributes())?;
    }
    ensure!(
        if directory {
            meta.is_dir()
        } else {
            meta.is_file()
        },
        "Expected a regular setup item."
    );
    Ok(())
}

// Only missing optional files are skipped. On Windows open the reparse point
// itself and keep directories open without delete sharing throughout the copy.
pub(super) fn open_plain(path: &Path, directory: bool) -> Result<Option<fs::File>> {
    let meta = match path.symlink_metadata() {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    plain(&meta, directory)?;
    let mut options = fs::File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ, FILE_SHARE_WRITE,
        };
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
        if directory {
            options
                .access_mode(FILE_READ_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
        }
    }
    let file = options.open(path)?;
    plain(&file.metadata()?, directory)?;
    Ok(Some(file))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn folders(base: &Path) -> Result<(PathBuf, PathBuf)> {
        let root = base.join("Data");
        let target = root.join("Profiles").join("new");
        fs::create_dir_all(&target)?;
        Ok((root, target))
    }

    fn open(root: &Path) -> Result<Arc<Desk>> {
        Desk::open(
            root.into(),
            root.parent().unwrap().into(),
            "setup-copy".into(),
            true,
        )
    }

    #[test]
    fn duplicate_flushes_pending_edits_and_keeps_migrations_without_consent() -> Result<()> {
        let base = tempdir()?;
        let (root, target) = folders(base.path())?;
        write_json(&root, "controller.json", &json!({"feedback":false}))?;
        write_json(&root, "midi-pickup.json", &json!({"mode":"catch"}))?;
        write_json(
            &root,
            DECKS,
            &json!({"account":23,"speakers@retired":"other"}),
        )?;
        let desk = open(&root)?;
        desk.preferences.request(&json!({"first":{
            "display.theme":"light", "decks.padTabs":["hot","jump"], "room.listed":true,
            "voice.mode":"voice", "vrdex.pictures":true, "labs.enrichment":true, "room.startup":{"version":1,"name":"Studio","dj":"Host",
                "listed":false,"requests":true,"reactions":true,"openControl":false,"autoApprove":false}
        },"from":"0.8.0"}))?;
        desk.preferences.speakers(0.61);
        desk.copy_setup(&target)?;
        let original = read_json(&root.join(DECKS))?.unwrap();
        assert!(original["room.startup"].is_object());
        assert_eq!(original["voice.mode"], "voice");
        let copied = read_json(&target.join(DECKS))?.unwrap();
        assert!(copied["about"].is_object());
        assert!(copied["about"].get("told").is_none());
        for name in [
            "room.listed",
            "room.startup",
            "voice.mode",
            "vrdex.pictures",
            "labs.enrichment",
            "account",
            "speakers@retired",
        ] {
            assert!(copied.get(name).is_none());
            assert!(copied["about"]["by"].get(name).is_none());
        }
        assert!(!target.join("controller.json").exists());
        let reopened = preferences::open(&target)?.request(&json!({}))?;
        let values = &reopened["values"];
        assert_eq!(values["midi.feedback"], false);
        assert_eq!(values["pickup.mode"], "catch");
        assert_eq!(values["speakers"], original["speakers"]);
        assert_eq!(values["display.theme"], "light");
        assert_eq!(values["decks.padTabs"], json!(["hot", "jump"]));
        Ok(())
    }

    #[test]
    fn duplicate_preserves_eq_dynamics_and_pad_banks_without_starting_audio() -> Result<()> {
        let base = tempdir()?;
        let (root, target) = folders(base.path())?;
        let desk = open(&root)?;
        let mut output = desk.preferences.get().output;
        output.threshold = -22.;
        output.compressor = true;
        output.eq.points[2].gain = 3.;
        let mut monitor = desk.preferences.get().monitor;
        monitor.low = 4.;
        desk.preferences.monitor(monitor);
        desk.preferences.output(output);
        desk.preferences.bank(1, Bank::Loop, 1);
        desk.copy_setup(&target)?;
        let saved = preferences::open(&target)?.get();
        let mix = saved.offline().mix;
        assert_eq!(mix.board.output, output);
        assert_eq!(mix.phones.eq, monitor);
        assert_eq!(saved.pads().banks[1], Bank::Loop);
        assert_eq!(saved.pads().pages[1], 1);
        assert!(mix.board.decks.iter().all(|deck| !deck.playing));
        assert!(!mix.phones.master && !mix.phones.cue.iter().any(|on| *on));
        Ok(())
    }

    #[test]
    fn copy_keeps_mappings_and_device_choices_without_activation_or_session_files() -> Result<()> {
        let base = tempdir()?;
        let (root, target) = folders(base.path())?;
        let mapping = json!({"a.low":{"port":"Deck","status":176,"number":4,"reverse":true}});
        write_json(&root, "midi.json", &mapping)?;
        write_json(
            &root,
            "controller-ports.json",
            &json!({"model":"FLX4","output":null,
            "input":{"id":"pad","label":"Controller","session":"private"},"session":"private"}),
        )?;
        write_json(
            &root,
            "microphone.json",
            &json!({"device":"Input","mode":1,"active":true}),
        )?;
        for name in [
            "agent-access.json",
            "obs-local.json",
            "usage.json",
            "visuals-camera.json",
            "vrcdn.dat",
            "unrelated.bin",
        ] {
            write_json(&root, name, &json!({}))?;
        }
        open(&root)?.copy_setup(&target)?;
        assert_eq!(read_json(&target.join("midi.json"))?.unwrap(), mapping);
        assert_eq!(
            read_json(&target.join("microphone.json"))?.unwrap(),
            json!({"device":"Input"})
        );
        assert_eq!(
            read_json(&target.join("controller-ports.json"))?.unwrap(),
            json!({
                "model":"FLX4","output":null,"input":{"id":"pad","label":"Controller"}
            })
        );
        assert_eq!(target.read_dir()?.count(), 4);
        Ok(())
    }

    const SIMPLE: &[u8] = include_bytes!("../../../src/stage-simple.json");

    fn seed_stage(root: &Path, stage: &Path) -> Result<()> {
        fs::create_dir_all(stage.join("media"))?;
        fs::write(stage.join("logo.svg"), b"logo")?;
        fs::write(stage.join("media/loop.webm"), b"video")?;
        fs::write(stage.join("media/private.txt"), b"other")?;
        write_json(stage, "unrelated.json", &json!({"ignore":true}))?;
        fs::write(stage.join("simple.json"), SIMPLE)?;
        let layout = json!({"name":"Test","size":[1280,720],"zones":[
            {"id":"a","rect":[0,0,640,720],"content":"window","handle":42,"src":"private"},
            {"id":"b","rect":[640,0,320,720],"content":"webcam","device":"Input"},
            {"id":"c","rect":[960,0,320,720],"content":"text","text":"Test"}
        ]});
        write_json(stage, "saved.json", &layout)?;
        visuals::save(
            root,
            LIBRARY,
            &json!({"simple":{"draft":layout,"bank":0, "banks":[{"name":"Show","clips":["loop.webm","unrelated"],"session":"other"}],"tags":{"loop.webm":"build","extra":"other"}},"session":"other"}),
        )?;
        visuals::save(
            root,
            LAYOUTS,
            &json!({"revision":1,"items":[{"name":"One","id":"layout-1","venue":"simple","layout":layout}]}),
        )?;
        visuals::save(
            root,
            PROGRAM,
            &json!({"simple":{"revision":2,"fadeMs":200,"layout":layout}}),
        )?;
        visuals::save(
            root,
            OUTPUT,
            &json!({"logo":{"src":"logo.svg","on":true},
            "output":{"way":"spout","rate":60,"clear":true,"always":[true,true]}}),
        )?;
        Ok(())
    }

    #[test]
    fn stage_keeps_media_and_design_without_live_capture_or_background_feed() -> Result<()> {
        let base = tempdir()?;
        let (root, target) = folders(base.path())?;
        let stage = root.join("Stage");
        seed_stage(&root, &stage)?;
        open(&root)?.copy_setup(&target)?;
        let inventory =
            visuals::Store::open(&target).command(&target, &json!({"action":"list"}))?;
        let zones = &inventory["shows"]["simple"]["layout"]["zones"];
        assert_eq!(
            zones[0],
            json!({"id":"a","rect":[0,0,640,720],"content":"blank","color":"#000000"})
        );
        assert_eq!(zones[1]["content"], "blank");
        assert_eq!(zones[2]["text"], "Test");
        let named = &inventory["savedLayouts"];
        assert_eq!(
            named["items"][0]["layout"]["zones"][0],
            json!({"id":"a","rect":[0,0,640,720],"content":"window"})
        );
        let library = &inventory["library"];
        assert_eq!(
            library["simple"]["draft"]["zones"][1],
            json!({"id":"b","rect":[640,0,320,720],"content":"webcam"})
        );
        assert!(library.get("session").is_none());
        assert_eq!(
            library["simple"]["banks"],
            json!([{"name":"Show","clips":["loop.webm"]}])
        );
        assert_eq!(library["simple"]["tags"], json!({"loop.webm":"build"}));
        let output = visuals::read(&target, OUTPUT)?;
        assert_eq!(output["output"]["always"], json!([false, false]));
        assert_eq!(output["output"]["rate"], 60);
        assert_eq!(output["logo"]["src"], "logo.svg");
        let copy = target.join("Stage");
        assert_eq!(fs::read(copy.join("simple.json"))?, SIMPLE);
        assert!(copy.join("saved.json").is_file());
        assert!(!copy.join("unrelated.json").exists());
        assert!(!copy.join("media/private.txt").exists());
        fs::write(stage.join("media/loop.webm"), b"changed")?;
        assert_eq!(fs::read(copy.join("media/loop.webm"))?, b"video");
        assert_eq!(fs::read(copy.join("logo.svg"))?, b"logo");
        Ok(())
    }

    #[test]
    fn save_reports_a_failed_write_and_retries_it() -> Result<()> {
        let base = tempdir()?;
        let (root, _) = folders(base.path())?;
        let desk = open(&root)?;
        let path = root.join(DECKS);
        fs::create_dir(&path)?;
        desk.preferences.speakers(0.69);
        desk.preferences.flush();
        fs::remove_dir(&path)?;
        assert!(desk.save_setup().is_err());
        desk.save_setup()?;
        assert!(read_json(&path)?.unwrap()["speakers"].is_number());
        Ok(())
    }

    #[test]
    fn never_overwrites_an_existing_destination() -> Result<()> {
        let base = tempdir()?;
        let (root, target) = folders(base.path())?;
        fs::write(target.join("existing"), b"keep")?;
        assert!(open(&root)?.copy_setup(&target).is_err());
        assert_eq!(fs::read(target.join("existing"))?, b"keep");
        assert_eq!(target.read_dir()?.count(), 1);
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn reparse_attributes_reject_files_and_directories() -> Result<()> {
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_ARCHIVE, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
        };
        for kind in [FILE_ATTRIBUTE_ARCHIVE, FILE_ATTRIBUTE_DIRECTORY] {
            check_attributes(kind)?;
            assert!(check_attributes(kind | FILE_ATTRIBUTE_REPARSE_POINT).is_err());
        }
        Ok(())
    }

    #[cfg(any(windows, unix))]
    #[test]
    fn links_in_a_source_folder_or_destination_parent_are_rejected() -> Result<()> {
        #[cfg(unix)]
        use std::os::unix::fs::symlink as link_dir;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_dir as link_dir;
        let base = tempdir()?;
        let (root, target) = folders(base.path())?;
        let other = base.path().join("other");
        fs::create_dir_all(other.join("empty"))?;
        fs::write(other.join("logo.png"), b"outside")?;
        if let Err(e) = link_dir(&other, root.join("Stage")) {
            if cfg!(windows) && e.raw_os_error() == Some(1314) {
                eprintln!("Windows did not allow a directory link in this test.");
                return Ok(());
            }
            return Err(e.into());
        }
        let desk = open(&root)?;
        assert!(desk.copy_setup(&target).is_err());
        assert!(!target.join("Stage/logo.png").exists());
        assert!(desk.copy_setup(&root.join("Stage/empty")).is_err());
        assert_eq!(other.join("empty").read_dir()?.count(), 0);
        Ok(())
    }
}
