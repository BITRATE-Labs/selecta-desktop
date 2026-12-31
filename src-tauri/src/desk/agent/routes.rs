//! Check access and parse a request once before dispatching it to the desk.
use super::*;

type Answer = Result<(Value, String)>;
/// Only constructed after the endpoint, method, input and level checks.
struct Route<'a> {
    path: &'a str,
    query: HashMap<String, String>,
    post: bool,
    level: Level,
    need: Level,
    shared: &'a Shared,
}
fn full_window_action(path: &str, input: &Value) -> bool {
    // Room buttons start network sessions or change people, "host." ones
    // leave a room or finish a recording the DJ started, and keys reach
    // library shortcuts: Full only.
    matches!(path, "click" | "act")
        && (input["action"] == "key"
            || input["selector"]
                .as_str()
                .is_some_and(|s| s.starts_with("room.") || s.starts_with("host.")))
}
fn respond(result: Answer) -> (u16, Value, String) {
    match result {
        Ok((v, summary)) => (200, v, summary),
        Err(e) => {
            let text = format!("{e}");
            let status = if text.starts_with("Too many") {
                429
            } else if text.starts_with("Refused") {
                403
            } else {
                400
            };
            (status, json!({"error": format!("{e:#}")}), String::new())
        }
    }
}

impl Desk {
    pub(super) fn agent_route(
        self: &Arc<Self>,
        method: &str,
        rest: &str,
        body: &[u8],
        shared: &Shared,
    ) -> (u16, Value, String) {
        let level = {
            let mut inner = self.agent.inner.lock();
            inner.last = Some(Instant::now());
            inner.level
        };
        let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
        let query: HashMap<String, String> = url::form_urlencoded::parse(query.as_bytes())
            .into_owned()
            .collect();
        let Some((mut need, post)) = route_level(method, path) else {
            return (404, json!({"error": "Not found"}), String::new());
        };
        if (method == "POST") != post {
            return (405, json!({"error": "Wrong method"}), String::new());
        }
        let input = if post {
            match serde_json::from_slice::<Value>(body) {
                Ok(v) => v,
                Err(e) => {
                    return (
                        400,
                        json!({"error": format!("Invalid JSON. {e}")}),
                        String::new(),
                    );
                }
            }
        } else {
            Value::Null
        };
        if full_window_action(path, &input) {
            need = Level::Full;
        }
        if level < need {
            return (
                403,
                json!({
                    "error": format!(
                        "Agent control is set to {}. Choose {} under Settings > Privacy > Agent control to allow this.",
                        level.name(),
                        need.name()
                    ),
                    "need": need,
                }),
                String::new(),
            );
        }
        if shared.stop.load(Ordering::Acquire) {
            return (
                403,
                json!({"error": "Agent access was stopped"}),
                String::new(),
            );
        }
        let route = Route {
            path,
            query,
            post,
            need,
            level,
            shared,
        };
        respond(self.agent_endpoint(&route, input))
    }
    fn agent_endpoint(self: &Arc<Self>, route: &Route, input: Value) -> Answer {
        let Route {
            path,
            post,
            level,
            ref query,
            ..
        } = *route;
        match path {
            "visuals" if post => self.agent_visual(&input),
            "scene" | "click" | "act" | "ui" | "visuals" => self.agent_window(route, input),
            "room" => self
                .room_view(level >= Level::Full)
                .map(|v| (v, String::new())),
            "room/host" => self.agent_host(&input),
            "room/settings" => self.agent_room_settings(&input),
            "room/person" => self.agent_person(&input),
            "room/leave" => self.agent_leave(&input),
            "sharing" if post => self.agent_sharing_save(&input),
            "sharing" => self
                .sharing
                .lock()
                .agent_view(self)
                .map(|v| (v, String::new())),
            "playlists" if post => self.agent_lists_edit(&input),
            "playlists" => self
                .agent_lists(query.get("key").map(String::as_str))
                .map(|v| (v, String::new())),
            _ => self.session_endpoint(route, input),
        }
    }
    fn agent_window(&self, route: &Route, mut input: Value) -> Answer {
        let Route {
            path,
            need,
            level,
            shared,
            ..
        } = *route;
        if matches!(path, "ui" | "act" | "click") {
            // The window offers every control at Full, tagged ones below.
            input = if input.is_object() { input } else { json!({}) };
            input["level"] = json!(level);
        }
        self.agent
            .app_action(shared, need, path, input)
            .map(|(mut v, kind)| {
                if path == "visuals" && v.is_object() {
                    v["status"] = json!(self.visuals_status.lock().status());
                    v["output"] = self.visuals_output.lock().clone();
                    v["actions"] = json!(visuals::actions::listed());
                }
                (v, kind)
            })
    }

    /// The same action as its pad and its button, also with Visuals closed.
    fn agent_visual(&self, input: &Value) -> Answer {
        let name = input["do"]
            .as_str()
            .filter(|name| visuals::actions::listed().iter().any(|n| n == name))
            .and_then(|name| name.strip_prefix("visuals."))
            .context("Send do: one of the actions in GET /visuals")?;
        self.visual_action(name)?;
        Ok((json!({"done": input["do"]}), format!("visuals: {name}")))
    }

    fn session_endpoint(self: &Arc<Self>, route: &Route, input: Value) -> Answer {
        let Route {
            path,
            post,
            level,
            shared,
            ..
        } = *route;
        match path {
            "dialog" if post => self.agent_answer(&input, shared),
            "dialog" => self.agent_dialog(level, shared),
            "record" => self.agent_record(&input),
            "quit" => self.agent_quit(&input),
            "access" => self.agent_access(&input, level),
            "settings" if post => self.agent_set(&input, level, shared),
            "settings" => self.agent_settings(shared),
            "do" => self.agent_do(&input),
            "load" => self.agent_load(&input),
            _ => self.read_endpoint(route, input),
        }
    }

    fn read_endpoint(&self, route: &Route, input: Value) -> Answer {
        let Route {
            path,
            ref query,
            shared,
            ..
        } = *route;
        let num = |k: &str| query.get(k).and_then(|v| v.parse::<u64>().ok());
        match path {
            "state" => self.agent_state().map(|v| (v, String::new())),
            "controls" => Ok((controls(), String::new())),
            "library" => self
                .agent_library(query.get("q").map_or("", String::as_str), num("limit"))
                .map(|v| (v, String::new())),
            "events" => Ok(self.agent_events(num("after").unwrap_or(0), num("wait_ms"), shared)),
            "wait" => self.agent_wait(&input, shared),
            p => self
                .agent_track(&p["track/".len()..], query.contains_key("analysis"))
                .map(|v| (v, String::new())),
        }
    }
}
