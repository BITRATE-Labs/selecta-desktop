//! The names and copies here stay outside Stage. Saving the current draft or
//! sending it live cannot put a deleted layout back.
use super::*;
use std::collections::HashSet;

const FILE: &str = "visuals-layouts.json";
const MAX_REVISION: u64 = (1 << 53) - 1;

#[derive(Default, Serialize, Deserialize)]
struct Layouts {
    revision: u64,
    items: Vec<Entry>,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    id: String,
    venue: String,
    name: String,
    layout: Value,
}

fn load(root: &Path) -> Result<Layouts> {
    if !root.join(FILE).try_exists()? {
        return Ok(Layouts::default());
    }
    let saved: Layouts = serde_json::from_value(read(root, FILE)?)?;
    let mut ids = HashSet::new();
    ensure!(saved.revision <= MAX_REVISION, "Invalid layout revision");
    for item in &saved.items {
        let serial = item
            .id
            .strip_prefix("layout-")
            .and_then(|s| s.parse::<u64>().ok());
        ensure!(
            serial.is_some_and(|n| (1..=saved.revision).contains(&n))
                && ids.insert(&item.id)
                && !item.name.trim().is_empty(),
            "Invalid saved layout"
        );
        check_scene(&item.venue, &item.layout)?;
    }
    Ok(saved)
}

/// A damaged list must not stop the operator editing a draft or running a show.
pub(super) fn attach(root: &Path, list: &mut Value) {
    match load(root) {
        Ok(saved) => list["savedLayouts"] = json!(saved),
        Err(_) => list["savedLayoutsError"] = json!("Cannot read saved layouts."),
    }
}

fn name(stage: &Path, request: &Value, items: &[Entry], except: Option<usize>) -> Result<String> {
    let name = request["name"]
        .as_str()
        .unwrap_or_default()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    ensure!(
        (1..=64).contains(&name.chars().count()) && !name.chars().any(char::is_control),
        "Use a layout name of 1 to 64 characters."
    );
    let key = name.to_lowercase();
    let reserved = matches!(key.as_str(), "full frame" | "simple" | "orbit")
        || (stage::layout_name(&key) && stage.join(format!("{key}.json")).try_exists()?);
    ensure!(
        !reserved
            && !items.iter().enumerate().any(|(index, item)| {
                Some(index) != except
                    && request["venue"] == item.venue
                    && item.name.to_lowercase() == key
            }),
        "A layout already uses that name."
    );
    Ok(name)
}

fn rectangle(zone: &Value, width: f64, height: f64) -> Result<[f64; 4]> {
    let rect = match (zone.get("rect"), zone.get("uv")) {
        (Some(rect), None) => serde_json::from_value::<[f64; 4]>(rect.clone())?,
        (None, Some(uv)) => {
            let [u, v, right, top] = serde_json::from_value::<[f64; 4]>(uv.clone())?;
            [
                u * width,
                (1. - top) * height,
                (right - u) * width,
                (top - v) * height,
            ]
        }
        _ => bail!("Choose a rectangle or UV coordinates for each layer."),
    };
    let [x, y, w, h] = rect;
    ensure!(
        x >= 0. && y >= 0. && w > 0. && h > 0. && x + w <= width + 0.01 && y + h <= height + 0.01,
        "Layer lies outside the frame."
    );
    Ok(rect)
}

// Missing media can be replaced in the draft. Take checks the actual files.
fn check_scene(venue: &str, scene: &Value) -> Result<()> {
    let zones = layout_zones(venue, scene)?;
    ensure!(zones.len() <= 64, "Too many layout layers");
    let mut ids = HashSet::new();
    let (width, height) = if venue == "orbit" {
        (1920., 1080.)
    } else {
        (1280., 720.)
    };
    for (index, zone) in zones.iter().enumerate() {
        let id = zone["id"].as_str().context("Missing layer ID")?;
        ensure!(
            (1..=32).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                && ids.insert(id)
                && zone["content"].is_string(),
            "Invalid layout layer"
        );
        let rect = rectangle(zone, width, height)?;
        if venue == "orbit" {
            let safe = if index + 1 == zones.len() {
                id == "dmx"
                    && zone["content"] == "blank"
                    && zone["color"].as_str().unwrap_or("#000000") == "#000000"
                    && rect == [1712., 0., 208., 1080.]
            } else {
                rect[0] + rect[2] <= 1712.000001
            };
            ensure!(safe, "Keep the Orbit DMX strip reserved.");
        }
    }
    Ok(())
}

/// Called under the Store writer lock. Compare against the version on disk,
/// including after the last entry has been removed.
pub(super) fn change(root: &Path, stage: &Path, request: &Value) -> Result<Value> {
    let mut saved = load(root).context("Cannot read saved layouts.")?;
    ensure!(
        request["expectedRevision"].as_u64() == Some(saved.revision),
        "Saved layouts changed. Review the latest list."
    );
    ensure!(saved.revision < MAX_REVISION, "Invalid layout revision");
    let venue = request["venue"].as_str().unwrap_or_default();
    ensure!(matches!(venue, "simple" | "orbit"), "Choose a destination.");
    let items = &mut saved.items;
    let op = request["operation"].as_str();
    saved.revision += 1;
    if op == Some("create") {
        let name = name(stage, request, items, None)?;
        check_scene(venue, &request["layout"])?;
        items.push(Entry {
            id: format!("layout-{}", saved.revision),
            name,
            venue: venue.into(),
            layout: request["layout"].clone(),
        });
    } else {
        let index = items
            .iter()
            .position(|item| item.venue == venue && request["id"] == item.id)
            .context("Choose a saved layout for this destination.")?;
        match op {
            Some("rename") => items[index].name = name(stage, request, items, Some(index))?,
            Some("update") => {
                check_scene(venue, &request["layout"])?;
                items[index].layout = request["layout"].clone();
            }
            Some("delete") => {
                items.remove(index);
            }
            _ => bail!("Unknown layout operation."),
        }
    }
    let result = serde_json::to_value(saved)?;
    save(root, FILE, &result)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scene() -> Value {
        json!({"name":"simple","size":[1280,720],"zones":[
            {"id":"screen","content":"blank","rect":[0,0,1280,720]}
        ]})
    }

    fn create(name: &str, revision: u64) -> Value {
        json!({"action":"layout","operation":"create","venue":"simple",
            "name":name,"layout":scene(),"expectedRevision":revision})
    }

    #[test]
    fn edits_survive_restart_without_changing_program_drafts_or_stage_files() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        let live = store.command(
            root,
            &json!({"action":"take","venue":"simple","layout":scene(),"fadeMs":0}),
        )?;
        let drafts = json!({"simple":{"draft":scene()},"orbit":{"bank":2}});
        store.command(root, &json!({"action":"save","library":drafts}))?;
        fs::write(
            root.join("Stage/standard.json"),
            serde_json::to_vec(&scene())?,
        )?;
        let first = store.command(root, &create("  Soft   light  ", 0))?;
        assert_eq!(first["revision"], 1);
        assert_eq!(first["items"][0]["name"], "Soft light");
        assert_eq!(first["items"][0]["layout"], scene());
        let id = &first["items"][0]["id"];
        let second = store.command(
            root,
            &json!({"action":"layout","operation":"rename",
            "venue":"simple","id":id,"name":"Dusk","expectedRevision":1}),
        )?;
        assert_eq!(second["items"][0]["name"], "Dusk");
        assert_eq!(second["items"][0]["layout"], scene());
        let mut change = scene();
        change["zones"][0]["content"] = json!("image");
        change["zones"][0]["src"] = json!("missing.png");
        let third = store.command(
            root,
            &json!({"action":"layout","operation":"update",
            "venue":"simple","id":id,"layout":change,"expectedRevision":2}),
        )?;
        let reopened = Store::open(root);
        let list = reopened.command(root, &json!({"action":"list"}))?;
        assert_eq!(list["savedLayouts"], third);
        assert_eq!(
            third["items"][0],
            json!({"name":"Dusk","venue":"simple","id":id,"layout":change})
        );
        assert!(
            reopened
                .command(
                    root,
                    &json!({"action":"take","venue":"simple","layout":change,"fadeMs":0})
                )
                .is_err()
        );
        let empty = reopened.command(
            root,
            &json!({"action":"layout","operation":"delete",
            "venue":"simple","id":id,"expectedRevision":3}),
        )?;
        assert_eq!(empty, json!({"revision":4,"items":[]}));
        let list = Store::open(root).command(root, &json!({"action":"list"}))?;
        assert_eq!(list["savedLayouts"], empty);
        assert_eq!(list["shows"]["simple"], live);
        assert_eq!(list["library"], drafts);
        assert_eq!(list["layouts"], json!({"standard":scene()}));
        assert!(store.command(root, &create("Dusk", 0)).is_err());
        let replacement = store.command(root, &create("Dusk", 4))?;
        assert_ne!(replacement["items"][0]["id"], *id);
        Ok(())
    }

    #[test]
    fn stale_or_ambiguous_writes_leave_the_saved_list_intact() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        store.command(root, &create("First", 0))?;
        let initial = store.command(root, &create("Second", 1))?;
        fs::write(
            root.join("Stage/custom.json"),
            serde_json::to_vec(&scene())?,
        )?;
        let change = json!({"action":"layout","operation":"rename","name":"  SECOND ",
            "venue":"simple","id":initial["items"][0]["id"],"expectedRevision":2});
        for request in [
            create("first", 2),
            create("Full frame", 2),
            create("custom", 2),
            create(" ", 2),
            create("Third", 1),
            change.clone(),
        ] {
            assert!(store.command(root, &request).is_err());
        }
        for (field, value) in [
            ("venue", json!("orbit")),
            ("id", json!("simple")),
            ("id", json!("custom")),
            ("expectedRevision", Value::Null),
            ("expectedRevision", json!(0)),
        ] {
            let mut request = change.clone();
            request["operation"] = json!("delete");
            request[field] = value;
            assert!(store.command(root, &request).is_err());
        }
        let mut invalid = create("Third", 2);
        invalid["layout"]["zones"][0]["rect"] = json!([-1, 0, 1200, 700]);
        assert!(store.command(root, &invalid).is_err());
        invalid["venue"] = json!("orbit");
        invalid["layout"]["size"] = json!([1920, 1080]);
        invalid["layout"]["zones"][0]["rect"] = json!([0, 0, 1920, 1080]);
        assert!(store.command(root, &invalid).is_err());
        assert_eq!(
            store.command(root, &json!({"action":"list"}))?["savedLayouts"],
            initial
        );
        Ok(())
    }

    #[test]
    fn unreadable_saved_layouts_do_not_disable_the_desk_or_get_overwritten() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let store = Store::open(root);
        fs::write(root.join(FILE), b"damaged")?;
        let list = store.command(root, &json!({"action":"list"}))?;
        assert!(list["savedLayoutsError"].is_string());
        assert!(store.command(root, &create("New", 0)).is_err());
        assert_eq!(fs::read(root.join(FILE))?, b"damaged");
        Ok(())
    }
}
