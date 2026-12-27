//! The loopback OBS that accepts output changes, placements and filters.
use super::*;
pub(super) struct Studio {
    pub(super) plugin: bool,
    /// Runs on the graphics card that Selecta draws on.
    pub(super) same_card: bool,
    pub(super) live: bool,
    /// The scene is black, and a filter that is on takes that out.
    pub(super) dark: bool,
    /// On program, and in no scene.
    pub(super) hidden_way: Option<String>,
    pub(super) collection: &'static str,
    pub(super) inputs: Vec<Value>,
    /// Scenes and groups from the bottom up, by id.
    pub(super) scenes: Vec<(String, Vec<Value>)>,
    pub(super) settings: HashMap<String, Value>,
    pub(super) filters: HashMap<String, Vec<Value>>,
    pub(super) writes: usize,
}
impl Studio {
    pub(super) fn new() -> Self {
        Self {
            plugin: true,
            same_card: true,
            live: false,
            dark: false,
            hidden_way: None,
            collection: "Rehearsal",
            inputs: vec![],
            scenes: vec![],
            settings: HashMap::new(),
            filters: HashMap::new(),
            writes: 0,
        }
    }
    pub(super) fn id(&self, name: &str) -> Option<String> {
        let row = self.inputs.iter().find(|r| r["inputName"] == name)?;
        Some(row["inputUuid"].as_str()?.to_owned())
    }
    pub(super) fn set(&self, name: &str) -> &Value {
        &self.settings[&self.id(name).unwrap()]
    }
    pub(super) fn input(&mut self, name: &str, kind: &str, settings: Value) -> String {
        let id = format!("in-{}", self.inputs.len());
        self.inputs
            .push(json!({"inputName":name,"inputKind":kind,"inputUuid":id}));
        self.settings.insert(id.clone(), settings);
        id
    }
    pub(super) fn put(&mut self, scene: &str, source: &str, on: bool, place: Value) -> usize {
        let id = self.scenes.iter().map(|s| s.1.len()).sum::<usize>() + 1;
        let place = match place {
            Value::Null => {
                json!({"positionX":0.,"scaleX":1.,"scaleY":1.,"boundsType":"OBS_BOUNDS_NONE","boundsWidth":0.})
            }
            p => p,
        };
        let item = json!({"sourceUuid":source,"sceneItemId":id,"sceneItemEnabled":on,
            "sceneItemTransform":place,"isGroup":source.starts_with("group")});
        if self.scenes.iter().all(|s| s.0 != scene) {
            self.scenes.push((scene.into(), vec![]));
        }
        self.items(scene).push(item);
        id
    }
    pub(super) fn items(&mut self, scene: &str) -> &mut Vec<Value> {
        &mut self.scenes.iter_mut().find(|s| s.0 == scene).unwrap().1
    }
    /// The names of what is on in a scene, from the bottom up.
    pub(super) fn on(&self, scene: &str) -> Vec<&str> {
        let items = &self.scenes.iter().find(|s| s.0 == scene).unwrap().1;
        let on = items.iter().filter(|i| i["sceneItemEnabled"] == true);
        on.filter_map(|i| {
            let row = self
                .inputs
                .iter()
                .find(|r| r["inputUuid"] == i["sourceUuid"])?;
            row["inputName"].as_str()
        })
        .collect()
    }
    pub(super) fn program(&self, id: &str) -> bool {
        self.on_in(&self.scenes[0].0, id) || self.hidden_way.as_deref() == Some(id)
    }
    fn on_in(&self, scene: &str, id: &str) -> bool {
        let Some((_, items)) = self.scenes.iter().find(|s| s.0 == scene) else {
            return false;
        };
        items.iter().any(|i| {
            let inside = i["sourceUuid"].as_str().unwrap();
            i["sceneItemEnabled"] == true && (inside == id || self.on_in(inside, id))
        })
    }
    pub(super) fn rename(&mut self, from: &str, to: &str) {
        let row = self.inputs.iter_mut().find(|r| r["inputName"] == from);
        row.unwrap()["inputName"] = json!(to);
    }
    pub(super) fn answer(&mut self, request: &str, d: &Value) -> Option<Value> {
        let text = |key: &str| d[key].as_str().unwrap_or_default().to_owned();
        let (scene, source) = (text("sceneUuid"), text("sourceUuid"));
        self.writes += usize::from(!request.starts_with("Get"));
        Some(match request {
            "GetStreamStatus" => json!({"outputActive":false}),
            "GetRecordStatus" => json!({"outputActive":self.live}),
            "GetOutputList" => json!({"outputs":[{"outputActive":self.live}]}),
            "GetSceneCollectionList" => json!({"currentSceneCollectionName":self.collection}),
            "GetVideoSettings" => json!({"baseWidth":1920,"baseHeight":1080}),
            "GetInputKindList" => {
                json!({"inputKinds":if self.plugin { vec!["browser_source","spout_capture"] } else { vec!["browser_source"] }})
            }
            "GetInputMute" => json!({"inputMuted":false}),
            "GetInputList"
            | "GetInputSettings"
            | "GetSourceActive"
            | "GetSourceFilterList"
            | "GetSourceScreenshot" => return self.get_source(request, d, &source),
            "GetGroupList"
            | "GetCurrentProgramScene"
            | "GetSceneList"
            | "GetSceneItemList"
            | "GetGroupSceneItemList" => self.get_scene(request, &scene),
            _ => return self.write(request, d, scene, source),
        })
    }

    fn get_source(&self, request: &str, d: &Value, source: &str) -> Option<Value> {
        let text = |key: &str| d[key].as_str().unwrap_or_default().to_owned();
        Some(match request {
            "GetInputList" => json!({"inputs":self.inputs}),
            "GetInputSettings" => {
                json!({"inputSettings":self.settings.get(&text("inputUuid"))?})
            }
            "GetSourceActive" => {
                let on = self.program(source);
                json!({"videoActive":on,"videoShowing":on})
            }
            "GetSourceFilterList" => {
                json!({"filters":self.filters.get(source).cloned().unwrap_or_default()})
            }
            "GetSourceScreenshot" => {
                let mut shot = image::RgbaImage::new(16, 9);
                let on = |f: &Value| f["filterEnabled"] == true;
                let keyed = self.filters.get(source).is_some_and(|f| f.iter().any(on));
                if self.same_card && !(self.dark && keyed) {
                    shot.pixels_mut().for_each(|p| p[3] = 255);
                }
                let mut png = std::io::Cursor::new(vec![]);
                shot.write_to(&mut png, image::ImageFormat::Png).unwrap();
                json!({"imageData":format!("data:image/png;base64,{}", STANDARD.encode(png.get_ref()))})
            }
            _ => panic!("Unexpected OBS command {request}"),
        })
    }
    fn get_scene(&mut self, request: &str, scene: &str) -> Value {
        match request {
            "GetGroupList" => json!({"groups":[]}),
            "GetCurrentProgramScene" => json!({"sceneUuid":self.scenes[0].0}),
            "GetSceneList" => {
                let scenes = self.scenes.iter().filter(|s| !s.0.starts_with("group"));
                json!({"scenes":scenes.map(|s| json!({"sceneUuid":s.0,"sceneName":s.0})).collect::<Vec<_>>()})
            }
            "GetSceneItemList" | "GetGroupSceneItemList" => {
                assert_eq!(
                    request == "GetGroupSceneItemList",
                    scene.starts_with("group")
                );
                let mut items = self.items(scene).clone();
                for (i, item) in items.iter_mut().enumerate() {
                    item["sceneItemIndex"] = json!(i);
                }
                json!({"sceneItems":items})
            }
            _ => panic!("Unexpected OBS command {request}"),
        }
    }

    fn write(&mut self, request: &str, d: &Value, scene: String, source: String) -> Option<Value> {
        let text = |key: &str| d[key].as_str().unwrap_or_default().to_owned();
        Some(match request {
            "SetInputSettings" => {
                let new = d["inputSettings"].as_object().unwrap().clone();
                let now = self.settings.get_mut(&text("inputUuid"))?;
                now.as_object_mut().unwrap().extend(new);
                json!({})
            }
            "CreateScene" => {
                self.scenes.push((text("sceneName"), vec![]));
                json!({"sceneUuid":text("sceneName")})
            }
            "CreateInput" => {
                let kind = text("inputKind");
                assert!(self.plugin || kind != "spout_capture");
                let id = self.input(&text("inputName"), &kind, d["inputSettings"].clone());
                let item = self.put(&scene, &id, true, Value::Null);
                json!({"inputUuid":id,"sceneItemId":item})
            }
            "CreateSceneItem" => {
                assert!(!scene.starts_with("group"), "OBS refuses this");
                let on = d["sceneItemEnabled"] == true;
                json!({"sceneItemId":self.put(&scene, &source, on, Value::Null)})
            }
            "CreateSourceFilter" => {
                self.filters.entry(source).or_default().push(
                    json!({"filterName":d["filterName"],"filterKind":d["filterKind"],
                    "filterSettings":d["filterSettings"],"filterEnabled":true}),
                );
                json!({})
            }
            "SetSourceFilterEnabled" => {
                let all = self.filters.get_mut(&source)?;
                let one = all
                    .iter_mut()
                    .find(|f| f["filterName"] == d["filterName"])?;
                one["filterEnabled"] = d["filterEnabled"].clone();
                json!({})
            }
            "SetSceneItemTransform" | "SetSceneItemEnabled" | "SetSceneItemIndex" => {
                return self.change_item(request, &scene, d);
            }
            _ => panic!("Unexpected OBS command {request}"),
        })
    }

    fn change_item(&mut self, request: &str, scene: &str, d: &Value) -> Option<Value> {
        let items = self.items(scene);
        let at = items
            .iter()
            .position(|i| i["sceneItemId"] == d["sceneItemId"])?;
        match request {
            "SetSceneItemEnabled" => {
                items[at]["sceneItemEnabled"] = d["sceneItemEnabled"].clone();
            }
            "SetSceneItemIndex" => {
                let item = items.remove(at);
                items.insert(d["sceneItemIndex"].as_u64()? as usize, item);
            }
            _ => {
                let to = d["sceneItemTransform"].as_object()?.clone();
                // As OBS checks it.
                let low = |k: &str| to.get(k).is_some_and(|n| n.as_f64() < Some(1.));
                if low("boundsWidth") || low("boundsHeight") {
                    return None;
                }
                let now = items[at]["sceneItemTransform"].as_object_mut()?;
                now.extend(to);
            }
        }
        Some(json!({}))
    }
}
