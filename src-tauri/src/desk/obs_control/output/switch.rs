//! Move a picture to the other output without losing its placement or filters.
use super::*;

/// One appearance of a source in a scene or group.
struct Place {
    scene: String,
    item: Value,
    /// The scene with the group this is in, and the group there.
    group: Option<(String, Value)>,
}
/// Where `source` is switched on.
fn places(obs: &mut impl Obs, source: &str) -> Result<Vec<Place>> {
    let list = obs.call("GetSceneList", json!({}))?;
    let mut open = vec![];
    for row in list["scenes"].as_array().context(INVALID)? {
        open.push((string(row, "sceneUuid")?.to_owned(), None));
    }
    let mut found = vec![];
    while let Some((scene, group)) = open.pop() {
        let request = if group.is_some() {
            "GetGroupSceneItemList"
        } else {
            "GetSceneItemList"
        };
        let list = obs.call(request, json!({"sceneUuid":scene}))?;
        for item in list["sceneItems"].as_array().context(INVALID)? {
            if item["isGroup"] == true {
                let inside = Some((scene.clone(), item.clone()));
                open.push((string(item, "sourceUuid")?.to_owned(), inside));
            }
            if item["sourceUuid"] == source && item["sceneItemEnabled"] == true {
                found.push(Place {
                    scene: scene.clone(),
                    item: item.clone(),
                    group: group.clone(),
                });
            }
        }
    }
    Ok(found)
}
/// The place right above a group, for something inside it. OBS adds nothing to
/// a group on request.
// ponytail: groups with bounds or a crop of their own keep only their place.
fn above(scene: &str, group: &Value, inside: &Value) -> Place {
    let (g, i) = (&group["sceneItemTransform"], &inside["sceneItemTransform"]);
    let n = |v: &Value, key: &str, or: f64| v[key].as_f64().unwrap_or(or);
    let (sx, sy) = (n(g, "scaleX", 1.), n(g, "scaleY", 1.));
    let (x, y) = (sx * n(i, "positionX", 0.), sy * n(i, "positionY", 0.));
    let (sin, cos) = n(g, "rotation", 0.).to_radians().sin_cos();
    let mut to = i.clone();
    to["positionX"] = json!(n(g, "positionX", 0.) + x * cos - y * sin);
    to["positionY"] = json!(n(g, "positionY", 0.) + x * sin + y * cos);
    to["rotation"] = json!(n(g, "rotation", 0.) + n(i, "rotation", 0.));
    for (key, scale) in [
        ("scaleX", sx),
        ("scaleY", sy),
        ("boundsWidth", sx),
        ("boundsHeight", sy),
    ] {
        to[key] = json!(n(i, key, 1.) * scale);
    }
    Place {
        scene: scene.into(),
        item: json!({"sceneItemId":group["sceneItemId"],"sceneItemTransform":to}),
        group: None,
    }
}
/// The same place for a picture of another size. OBS also reports the size on
/// screen there, which it does not take back, and bounds of 0, which it refuses.
fn same_place(now: &Value, ratio: f64) -> Value {
    let mut to = json!({});
    for key in [
        "alignment",
        "positionX",
        "positionY",
        "rotation",
        "boundsType",
        "boundsAlignment",
        "cropToBounds",
    ] {
        if !now[key].is_null() {
            to[key] = now[key].clone();
        }
    }
    for key in ["boundsWidth", "boundsHeight"] {
        if now[key].as_f64().is_some_and(|n| n >= 1.) {
            to[key] = now[key].clone();
        }
    }
    for key in ["scaleX", "scaleY"] {
        to[key] = json!(now[key].as_f64().unwrap_or(1.) * ratio);
    }
    for key in ["cropLeft", "cropRight", "cropTop", "cropBottom"] {
        to[key] = json!((now[key].as_f64().unwrap_or(0.) / ratio).round() as i64);
    }
    to
}
/// Puts `source` right above what is in `at`, the same size on screen.
fn cover(obs: &mut impl Obs, at: &Place, source: &str, ratio: f64) -> Result<()> {
    let scene = &at.scene;
    let list = obs.call("GetSceneItemList", json!({"sceneUuid":scene}))?;
    let items = list["sceneItems"].as_array().context(INVALID)?;
    let index = |key: &str, id: &Value| {
        let found = items.iter().find(|i| i[key] == *id)?;
        Some((
            found["sceneItemId"].clone(),
            found["sceneItemIndex"].as_u64()?,
        ))
    };
    let below = index("sceneItemId", &at.item["sceneItemId"])
        .context(INVALID)?
        .1;
    let (id, from) = match index("sourceUuid", &json!(source)) {
        Some(there) => there,
        None => {
            let ask = json!({"sceneUuid":scene,"sourceUuid":source,"sceneItemEnabled":false});
            let made = obs.call("CreateSceneItem", ask)?;
            (made["sceneItemId"].clone(), items.len() as u64)
        }
    };
    // Taking it from below moves the other one down.
    let index = if from < below { below } else { below + 1 };
    let place = same_place(&at.item["sceneItemTransform"], ratio);
    for (request, key, value) in [
        ("SetSceneItemTransform", "sceneItemTransform", place),
        ("SetSceneItemIndex", "sceneItemIndex", json!(index)),
        ("SetSceneItemEnabled", "sceneItemEnabled", json!(true)),
    ] {
        obs.call(
            request,
            json!({"sceneUuid":scene,"sceneItemId":id,key:value}),
        )?;
    }
    Ok(())
}
fn copy_filters(obs: &mut impl Obs, from: &str, to: &str) -> Result<()> {
    let list = obs.call("GetSourceFilterList", json!({"sourceUuid":from}))?;
    for f in list["filters"].as_array().context(INVALID)? {
        let name = &f["filterName"];
        obs.call(
            "CreateSourceFilter",
            json!({"sourceUuid":to,"filterName":name,
            "filterKind":f["filterKind"],"filterSettings":f["filterSettings"]}),
        )?;
        if f["filterEnabled"] == false {
            obs.call(
                "SetSourceFilterEnabled",
                json!({"sourceUuid":to,"filterName":name,"filterEnabled":false}),
            )?;
        }
    }
    Ok(())
}
fn soon(mut test: impl FnMut() -> Result<bool>) -> Result<bool> {
    for _ in 0..40 {
        if test()? {
            return Ok(true);
        }
        std::thread::sleep(Duration::from_millis(if cfg!(test) { 1 } else { 100 }));
    }
    Ok(false)
}

fn source_id(list: &Value, (kind, name): (&str, &str)) -> Option<String> {
    own(list, kind, name).and_then(|row| Some(row["inputUuid"].as_str()?.to_owned()))
}

struct Previous {
    inputs: Vec<String>,
    places: Vec<Place>,
}

impl Previous {
    fn find(
        obs: &mut impl Obs,
        list: &Value,
        old: (&str, &str),
        when: When,
        failed: &[String],
    ) -> Result<Self> {
        let mut was = failed.to_vec();
        was.extend(source_id(list, old).filter(|id| !failed.contains(id)));
        let mut from = vec![];
        for id in &was {
            from.extend(places(obs, id)?);
        }
        if when == When::Failed {
            // A group that is off shows nothing, and stays as it is.
            from.retain(|p| {
                let group = p.group.as_ref();
                group.is_none_or(|(_, g)| g["sceneItemEnabled"] == true)
            });
            ensure!(!from.is_empty(), "OBS shows it in no scene.");
        }
        ensure!(
            when == When::Failed || from.iter().all(|p| p.group.is_none()),
            "Take “{}” out of its group in OBS first.",
            old.1
        );
        ensure!(from.is_empty() || when != When::Idle || idle(obs)?, LIVE);
        Ok(Self {
            inputs: was,
            places: from,
        })
    }

    fn cover(
        &self,
        obs: &mut impl Obs,
        id: &str,
        sent: bool,
        first: bool,
        ratio: f64,
    ) -> Result<()> {
        // Before it has filters, which can hide a picture, and before it covers one.
        ensure!(!sent || soon(|| visible(obs, id))?, CARD);
        if first && let Some(was) = self.inputs.first() {
            copy_filters(obs, was, id)?;
        }
        for place in &self.places {
            match &place.group {
                Some((scene, group)) => {
                    cover(obs, &above(scene, group, &place.item), id, ratio)?;
                }
                None => cover(obs, place, id, ratio)?,
            }
        }
        Ok(())
    }

    fn retire(self, obs: &mut impl Obs, sent: bool, drawn: impl Fn() -> bool) -> Result<()> {
        if !sent && !self.places.is_empty() {
            // The old picture covers for the page while it loads.
            soon(|| Ok(drawn()))?;
        }
        for Place { scene, item, .. } in self.places {
            obs.call(
                "SetSceneItemEnabled",
                json!({"sceneUuid":scene,"sceneItemId":item["sceneItemId"],"sceneItemEnabled":false}),
            )?;
        }
        if sent && let Some(was) = self.inputs.first() {
            // Off alone would leave OBS drawing the page.
            obs.call(
                "SetInputSettings",
                json!({"inputUuid":was,"overlay":true,"inputSettings":{"shutdown":true}}),
            )?;
        }
        Ok(())
    }
}

/// Keep the page's custom rate and compensate for the change in resolution.
fn dimensions(
    obs: &mut impl Obs,
    ask: &Value,
    venue: usize,
    sent: bool,
    page: Option<String>,
) -> Result<(Value, f64)> {
    let mut ask = ask.clone();
    let mut width = SIZES[venue].0 as u64;
    if let Some(id) = page {
        let now = obs.call("GetInputSettings", json!({"inputUuid":id}))?;
        let now = &now["inputSettings"];
        width = now["width"].as_u64().unwrap_or(width);
        if ask["fps"].is_null() && now["fps_custom"] == true {
            ask["fps"] = now["fps"].clone();
        }
    }
    if ask["fps"].is_null() {
        ask["fps"] = json!(0);
    }
    let own_size = SIZES[venue].0 as f64;
    let ratio = if sent {
        width as f64 / own_size
    } else {
        width = ask["width"].as_u64().unwrap_or(width);
        own_size / width as f64
    };
    ask["width"] = json!(width);
    Ok((ask, ratio))
}

/// `setup`, and the picture goes wherever the other one was on. That one goes
/// off once this one is there, and stays in OBS for the way back.
/// `failed` are the Spout sources to replace besides Selecta's own, and
/// `drawn` says whether the web page is on in OBS.
pub(super) fn change(
    obs: &mut impl Obs,
    ask: &Value,
    (sound, base): (&str, &str),
    when: When,
    failed: &[String],
    drawn: impl Fn() -> bool,
) -> Result<Value> {
    let venue = VENUES
        .iter()
        .position(|key| ask["venue"] == *key)
        .context("Choose simple or orbit.")?;
    let sent = ask["way"] == json!(Way::Spout);
    let (page, spout) = ((PAGE, MADE[venue].1), (SPOUT, SENT[venue]));
    let (new, old) = if sent { (spout, page) } else { (page, spout) };
    let list = obs.call("GetInputList", json!({}))?;
    let previous = Previous::find(obs, &list, old, when, failed)?;
    let (ask, ratio) = dimensions(obs, ask, venue, sent, source_id(&list, page))?;
    let first = source_id(&list, new).is_none();
    let report = setup(obs, &ask, sound, base)?;
    let list = obs.call("GetInputList", json!({}))?;
    let id = source_id(&list, new).context(INVALID)?;
    previous.cover(obs, &id, sent, first, ratio)?;
    previous.retire(obs, sent, drawn)?;
    Ok(report)
}
