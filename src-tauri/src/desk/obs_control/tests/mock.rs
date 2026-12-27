//! Source and scene edits in a local OBS model.
use super::*;
/// The parts of OBS that Selecta may change. One list of names for scenes
/// and sources, as OBS has.
#[derive(Default)]
pub(super) struct Mock {
    pub(super) live: bool,
    pub(super) inputs: Vec<Value>,
    pub(super) scenes: Vec<Value>,
    pub(super) groups: Vec<&'static str>,
    /// Scene or group, and what is in it.
    pub(super) items: Vec<(String, Value)>,
    pub(super) settings: HashMap<String, Value>,
    pub(super) writes: Vec<String>,
}
impl Mock {
    pub(super) fn has(&mut self, name: &str, kind: &str, id: &str, settings: Value) {
        self.inputs
            .push(json!({"inputName":name,"inputKind":kind,"inputUuid":id}));
        self.settings.insert(id.into(), settings);
    }
    pub(super) fn put(&mut self, scene: &str, source: &str) {
        let id = self.items.len() + 1;
        let item = json!({"sourceUuid":source,"sceneItemId":id,"isGroup":source == "group"});
        self.items.push((scene.into(), item));
    }
    pub(super) fn id(&self, name: &str) -> &str {
        let row = self.inputs.iter().find(|r| r["inputName"] == name);
        row.unwrap()["inputUuid"].as_str().unwrap()
    }
    pub(super) fn set(&self, name: &str) -> &Value {
        &self.settings[self.id(name)]
    }
    fn free(&self, name: &Value) {
        let mut names = self.inputs.iter().map(|r| &r["inputName"]);
        let mut scenes = self.scenes.iter().map(|r| &r["sceneName"]);
        assert!(
            !names.any(|n| n == name) && !scenes.any(|n| n == name),
            "{name}"
        );
    }

    fn read(&self, request: &str, d: &Value) -> Value {
        let text = |key: &str| d[key].as_str().unwrap().to_owned();
        match request {
            "GetOutputList" => {
                json!({"outputs":[{"outputActive":false},{"outputActive":self.live}]})
            }
            "GetVideoSettings" => json!({"baseWidth":1280,"baseHeight":720}),
            "GetSceneList" => json!({"scenes":self.scenes}),
            "GetGroupList" => json!({"groups":self.groups}),
            "GetInputList" => json!({"inputs":self.inputs}),
            "GetSceneItemList" | "GetGroupSceneItemList" => {
                let scene = text("sceneUuid");
                let inside = self.items.iter().filter(|(s, _)| *s == scene);
                json!({"sceneItems":inside.map(|(_, i)| i).collect::<Vec<_>>()})
            }
            "GetInputSettings" => json!({"inputSettings":self.settings[&text("inputUuid")]}),
            "GetInputMute" => json!({"inputMuted": d["inputUuid"] == "muted"}),
            _ => panic!("Unexpected OBS command {request}"),
        }
    }
    fn edit(&mut self, request: &str, d: &Value) -> Value {
        let text = |key: &str| d[key].as_str().unwrap().to_owned();
        match request {
            "SetInputSettings" => {
                assert_eq!(d["overlay"], true);
                let saved = self.settings.get_mut(&text("inputUuid")).unwrap();
                let new = d["inputSettings"].as_object().unwrap().clone();
                saved.as_object_mut().unwrap().extend(new);
                json!({})
            }
            "CreateSceneItem" => {
                self.put(&text("sceneUuid"), &text("sourceUuid"));
                json!({"sceneItemId":self.items.len()})
            }
            "CreateScene" => {
                self.free(&d["sceneName"]);
                let id = format!("scene-{}", self.scenes.len());
                self.scenes
                    .push(json!({"sceneName":d["sceneName"],"sceneUuid":id}));
                json!({"sceneUuid":id})
            }
            "CreateInput" => {
                self.free(&d["inputName"]);
                let id = format!("source-{}", self.inputs.len());
                self.has(
                    &text("inputName"),
                    &text("inputKind"),
                    &id,
                    d["inputSettings"].clone(),
                );
                self.put(&text("sceneUuid"), &id);
                json!({"inputUuid":id,"sceneItemId":self.items.len()})
            }
            "SetInputName" | "SetSceneName" => {
                let (list, id, key) = match request {
                    "SetInputName" => (&mut self.inputs, "inputUuid", "inputName"),
                    _ => (&mut self.scenes, "sceneUuid", "sceneName"),
                };
                let at = list.iter().position(|r| r[id] == d[id]).unwrap();
                let new = match request {
                    "SetInputName" => &d["newInputName"],
                    _ => &d["newSceneName"],
                };
                list[at][key] = Value::Null;
                self.free(new);
                match request {
                    "SetInputName" => self.inputs[at][key] = new.clone(),
                    _ => self.scenes[at][key] = new.clone(),
                }
                json!({})
            }
            "SetSceneItemTransform" => {
                assert_eq!(
                    d["sceneItemId"],
                    self.items.len(),
                    "only what was just added"
                );
                let to = &d["sceneItemTransform"];
                assert_eq!(to["boundsType"], "OBS_BOUNDS_SCALE_INNER");
                assert_eq!(
                    (&to["boundsWidth"], &to["boundsHeight"]),
                    (&json!(1280), &json!(720))
                );
                json!({})
            }
            _ => panic!("Unexpected OBS command {request}"),
        }
    }
}
impl Obs for Mock {
    fn call(&mut self, request: &str, d: Value) -> Result<Value> {
        if request.starts_with("Get") {
            return Ok(self.read(request, &d));
        }
        self.writes.push(request.into());
        Ok(self.edit(request, &d))
    }
}

pub(super) const BASE: &str = "http://127.0.0.1:5555/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/";
pub(super) const HEARD: &str = "http://127.0.0.1:5556/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/master.wav";
pub(super) fn add(obs: &mut Mock, venue: &str) -> Result<Value> {
    obs.writes.clear();
    let v = json!({"venue":venue,"width":1280,"fps":0});
    setup(obs, &v, HEARD, BASE)
}
pub(super) fn add_sound(obs: &mut Mock) -> Result<Value> {
    obs.writes.clear();
    let v = json!({"venue":"orbit","soundOnly":true});
    setup(obs, &v, HEARD, "")
}
