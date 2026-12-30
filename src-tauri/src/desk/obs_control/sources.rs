//! Identify Stage pages and Spout sources, including older names and groups.
use super::*;
/// Selecta's scene and Browser Source for each of `VENUES`, and its sound.
pub(super) const MADE: [(&str, &str); 2] = [
    ("Selecta", "Selecta Stage"),
    ("Selecta · Orbit", "Selecta Stage - Orbit"),
];
pub(super) const SOUND: &str = "Selecta Sound";
/// What 0.8.0 called them: kind, old name, name. Add to OBS renames these.
pub(super) const BEFORE: [(&str, &str, &str); 3] = [
    ("scene", "Selecta · ESRR", "Selecta"),
    ("browser_source", "Selecta Stage - ESRR", "Selecta Stage"),
    ("ffmpeg_source", "Selecta", "Selecta Sound"),
];
/// Selecta's own scene or source in a list from OBS: this name and this kind.
/// One the DJ renamed is the DJ's. An old name counts while the new is free.
pub(super) fn own<'a>(list: &'a Value, kind: &str, name: &str) -> Option<&'a Value> {
    let rows = match kind {
        "scene" => list["scenes"].as_array()?,
        _ => list["inputs"].as_array()?,
    };
    let called = |name: &str| {
        rows.iter().find(|row| match kind {
            "scene" => row["sceneName"] == name,
            _ => row["inputName"] == name && row["inputKind"] == kind,
        })
    };
    called(name).or_else(|| {
        let old = BEFORE.iter().find(|b| (b.0, b.2) == (kind, name))?;
        called(old.1)
    })
}
/// OBS keeps a Browser Source alive across app upgrades. Reconnecting the
/// event stream alone leaves the old JavaScript rendering the new layout.
pub(super) fn stage_url(base: &str, venue: usize, clear: bool) -> String {
    format!(
        "{base}?live={}{}&build={}",
        VENUES[venue],
        if clear { "&clear=1" } else { "" },
        env!("CARGO_PKG_VERSION")
    )
}
pub(super) fn idle(obs: &mut impl Obs) -> Result<bool> {
    // An unavailable replay buffer errors on GetReplayBufferStatus. The
    // output list includes installed plugin outputs and omits disabled ones.
    let reply = obs.call("GetOutputList", json!({}))?;
    let outputs = reply["outputs"].as_array().context(INVALID)?;
    Ok(!outputs.is_empty() && outputs.iter().all(|o| o["outputActive"] == false))
}
/// Only the port may change. The path includes this profile's output token.
/// Keep the original query intact, including options this build doesn't know.
fn same_output<'a>(now: &'a str, address: &str) -> Option<&'a str> {
    fn path(url: &str) -> Option<&str> {
        let (port, path) = url.strip_prefix("http://127.0.0.1:")?.split_once('/')?;
        let token = path.split_once('/')?.0;
        (port.parse::<u16>().ok()? >= 1024
            && port.bytes().all(|b| b.is_ascii_digit())
            && token.len() == 32
            && token.bytes().all(|b| b.is_ascii_hexdigit()))
        .then_some(path)
    }
    let query = path(now)?.strip_prefix(path(address)?)?;
    (query.is_empty() || query.starts_with('?')).then_some(query)
}

fn update_source(obs: &mut impl Obs, id: &str, fields: Value) -> Result<()> {
    // Changing even just the port briefly interrupts the source.
    ensure!(
        idle(obs)?,
        "OBS has an active output. Choose Repair in Visuals → OBS when you’re ready."
    );
    obs.call(
        "SetInputSettings",
        json!({"inputUuid":id,"overlay":true,"inputSettings":fields}),
    )?;
    Ok(())
}

pub(super) fn refresh_sound(obs: &mut impl Obs, address: &str) -> Result<()> {
    let list = obs.call("GetInputList", json!({"inputKind":"ffmpeg_source"}))?;
    if let Some(row) = own(&list, "ffmpeg_source", SOUND) {
        let id = string(row, "inputUuid")?;
        let reply = obs.call("GetInputSettings", json!({"inputUuid":id}))?;
        let settings = &reply["inputSettings"];
        let now = settings["input"].as_str().unwrap_or("");
        if settings["is_local_file"] != true
            && now != address
            && same_output(now, address) == Some("")
        {
            update_source(obs, id, json!({"input":address}))?;
        }
    }
    Ok(())
}

fn without_build(url: &str) -> &str {
    url.rsplit_once("&build=")
        .filter(|(_, build)| !build.contains(['&', '#']))
        .map_or(url, |(page, _)| page)
}

/// Refresh the port for a matching page. Only upgrade the build on the
/// standard live view. A fixed layout stays on the DJ's chosen layout.
pub(super) fn refresh_stage(obs: &mut impl Obs, base: &str, clear: bool) -> Result<()> {
    let list = obs.call("GetInputList", json!({"inputKind":"browser_source"}))?;
    for (venue, (_, name)) in MADE.iter().enumerate() {
        let Some(row) = own(&list, "browser_source", name) else {
            continue;
        };
        let id = string(row, "inputUuid")?;
        let reply = obs.call("GetInputSettings", json!({"inputUuid":id}))?;
        let settings = &reply["inputSettings"];
        if settings["shutdown"] == true || settings["is_local_file"] == true {
            continue;
        }
        let now = settings["url"].as_str().unwrap_or("");
        let Some(query) = same_output(now, base) else {
            continue;
        };
        let page = format!("{base}{query}");
        let live = stage_url(base, venue, clear);
        let url = if without_build(&page) == without_build(&live) {
            live
        } else {
            page
        };
        if now != url {
            update_source(obs, id, json!({"url":url}))?;
        }
    }
    Ok(())
}

fn page_source(settings: &Value, base: &str, mine: Option<usize>) -> Option<Source> {
    let query = settings["url"]
        .as_str()
        .filter(|url| {
            !base.is_empty() && url.starts_with(base) && settings["is_local_file"] != true
        })
        .map(|url| url.split_once('?').map_or("", |(_, q)| q));
    let source = match (query, mine) {
        (Some(query), mine) => {
            let venue = visuals_status::venue(query);
            let alone = visuals_status::field_of(query, "demo") == Some("1");
            let fixed = mine.is_some() && (alone || venue != mine);
            // A rehearsal draws by itself and never asks Selecta.
            if alone && !fixed {
                return None;
            }
            Source {
                venue: mine.or(venue),
                current: true,
                fixed,
                mine: mine.is_some(),
                ..Source::default()
            }
        }
        (None, Some(_)) => Source {
            venue: mine,
            mine: true,
            ..Source::default()
        },
        _ => return None,
    };
    Some(source)
}

/// The sources that show the visuals: Browser Sources at the Stage address
/// `base`, and Spout sources.
pub(super) fn list_sources(obs: &mut impl Obs, base: &str) -> Result<Vec<(String, Source)>> {
    let list = obs.call("GetInputList", json!({}))?;
    let mut sources = vec![];
    // Which venues have a Browser Source of Selecta's, and whether it is off.
    let mut off = [None; 2];
    for row in list["inputs"].as_array().context(INVALID)? {
        let id = string(row, "inputUuid")?;
        if row["inputKind"] == output::SPOUT {
            let source = output::spout_source(obs, &list, row)?;
            sources.extend(source.map(|s| (id.to_owned(), s)));
        }
        if row["inputKind"] != "browser_source" {
            continue;
        }
        let mine = MADE
            .iter()
            .position(|(_, name)| own(&list, "browser_source", name) == Some(row));
        let settings = obs.call("GetInputSettings", json!({"inputUuid":id}))?;
        let settings = &settings["inputSettings"];
        if let Some(venue) = mine {
            off[venue] = Some(settings["shutdown"] == true);
        }
        if let Some(source) = page_source(settings, base, mine) {
            sources.push((id.into(), source));
        }
    }
    output::park(&mut sources, off);
    Ok(sources)
}

fn active_source(obs: &mut impl Obs, id: &str, source: Source, found: &mut Placed) -> Result<()> {
    let reply = obs.call("GetSourceActive", json!({"sourceUuid":id}))?;
    let active = reply["videoActive"].as_bool().context(INVALID)?;
    if active && source.spout {
        let venue = source.venue.context(INVALID)?;
        found.sent[venue].push(id.to_owned());
    }
    found.sources.push(Source {
        active,
        showing: reply["videoShowing"].as_bool().context(INVALID)?,
        ..source
    });
    Ok(())
}

pub(super) fn place(
    obs: &mut impl Obs,
    sources: &[(String, Source)],
    recording: bool,
) -> Result<Placed> {
    let mut found = Placed::default();
    for (id, source) in sources {
        active_source(obs, id, *source, &mut found)?;
    }
    if found.sources.iter().any(|s| s.active) {
        if recording {
            found.recording = obs.call("GetRecordStatus", json!({}))?["outputActive"] == true;
        }
    } else if !sources.is_empty() {
        let scene = obs.call("GetCurrentProgramScene", json!({}))?;
        let inside = scene_sources(obs, string(&scene, "sceneUuid")?)?;
        for ((id, _), source) in sources.iter().zip(&mut found.sources) {
            source.hidden = inside.contains(id);
        }
    }
    found.sources.retain(|s| s.active || !s.parked);
    Ok(found)
}
/// Everything in a scene, in its groups and in the scenes inside it.
pub(super) fn scene_sources(obs: &mut impl Obs, scene: &str) -> Result<Vec<String>> {
    let mut found = vec![];
    let mut open = vec![(scene.to_owned(), false)];
    let mut next = 0;
    // ponytail: 20 scenes and groups at most. More loses a hint, or lets
    // Add to OBS add a source that is there already.
    while next < open.len().min(20) {
        let (id, group) = open[next].clone();
        next += 1;
        let request = if group {
            "GetGroupSceneItemList"
        } else {
            "GetSceneItemList"
        };
        let list = obs.call(request, json!({"sceneUuid":id}))?;
        for item in list["sceneItems"].as_array().context(INVALID)? {
            let id = string(item, "sourceUuid")?.to_owned();
            let group = item["isGroup"] == true;
            if (group || item["sourceType"] == "OBS_SOURCE_TYPE_SCENE")
                && open.iter().all(|(seen, _)| *seen != id)
            {
                open.push((id.clone(), group));
            }
            found.push(id);
        }
    }
    Ok(found)
}
