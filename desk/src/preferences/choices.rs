//! A missing value follows the shipped default. A present value is a
//! choice unless the app or an update put it there. Keep the desk's own
//! keys at the top level so the previous version can still open the file.
use super::*;
use semver::Version;
use serde_json::Map;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::LazyLock,
};

type Values = Map<String, Value>;
const VERSION: &str = env!("CARGO_PKG_VERSION");
mod master;
static REGISTRY: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../src/settings-registry.json")).unwrap()
});
static CHANGES: LazyLock<Vec<Value>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../src/settings-changes.json")).unwrap()
});

#[derive(Default, Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
struct History {
    from: Option<String>,
    shown: String,
    done: BTreeSet<String>,
    by: BTreeMap<String, String>,
    seen: BTreeMap<String, String>,
    touched: BTreeSet<String>,
    told: Vec<Notice>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
struct Notice {
    id: String,
    old: Values,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    changed: bool,
}

#[derive(Default, Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Saved {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    about: Option<History>,
    #[serde(flatten)]
    values: Values,
}

impl Saved {
    pub(super) fn value(&self, key: &str) -> Value {
        self.values.get(key).cloned().unwrap_or_default()
    }
}

fn base(key: &str) -> &str {
    key.split_once('@').map_or(key, |(k, _)| k)
}
fn matches(key: &str, group: &str) -> bool {
    key == group || base(key) == group
}

fn window_key(key: &str) -> Result<&'static Value> {
    let name = base(key);
    let row = &REGISTRY[name];
    ensure!(
        row.get("default").is_some() && row["native"] != true && row["external"] != true,
        "Unknown window setting"
    );
    let at = key.split_once('@').map(|(_, at)| at);
    let valid = match (row["per"].as_str(), at) {
        (None, None) => true,
        (Some("preset"), Some(p)) => preset(p),
        (Some("page"), Some(p)) => p
            .split_once('.')
            .is_some_and(|(p, v)| preset(p) && VIEWS.contains(&v)),
        (Some("venue"), Some("simple" | "orbit"))
        | (Some("model"), Some("FLX2" | "FLX4" | "FLX6" | "FLX10" | "GRV6" | "400" | "1000")) => {
            true
        }
        (Some("deck" | "pane"), Some(index)) => {
            index.len() == 1
                && index
                    .parse::<u8>()
                    .is_ok_and(|v| v < if row["per"] == "deck" { 8 } else { 4 })
        }
        _ => false,
    };
    ensure!(valid, "Choose where to apply the setting");
    Ok(row)
}
const PRESETS: [&str; 4] = ["keyboard", "controller", "practice", "review"];
const VIEWS: [&str; 3] = ["stack", "mix", "browse"];
fn preset(p: &str) -> bool {
    PRESETS.contains(&p)
}

fn can_start_room(v: &Value) -> bool {
    let name = |k: &str| {
        v[k].as_str().is_some_and(|s| {
            !s.trim().is_empty()
                && s.chars().count() <= 28
                && !s.chars().any(|c| {
                    c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
                })
        })
    };
    v.is_null()
        || (v.as_object().is_some_and(|o| {
            let optional = ["askLibrary", "offerTheme", "splitDecks", "allowCursors"];
            o.len() == 8 + optional.iter().filter(|k| o.contains_key(**k)).count()
                && optional
                    .iter()
                    .all(|k| o.get(*k).is_none_or(Value::is_boolean))
        }) && v["version"] == 1
            && name("name")
            && name("dj")
            && [
                "listed",
                "requests",
                "reactions",
                "openControl",
                "autoApprove",
            ]
            .iter()
            .all(|k| v[k].is_boolean())
            && (v["autoApprove"] != true || v["requests"] == true))
}

// Keep the list of allowed non-letter keys and reserved chords in one place
// with the browser and desktop shortcut picker.
fn valid_shortcut(name: &str, s: &str) -> bool {
    static KEYS: LazyLock<Value> = LazyLock::new(|| {
        serde_json::from_str(include_str!("../../../src/voice-keys.json")).unwrap()
    });
    static EXTRA: LazyLock<Value> = LazyLock::new(|| {
        serde_json::from_str(include_str!("../../../src/shortcut-keys.json")).unwrap()
    });
    if s.is_empty() {
        return true;
    }
    let mut code = s;
    for m in ["Ctrl+", "Alt+", "Shift+"] {
        code = code.strip_prefix(m).unwrap_or(code);
    }
    if (name.starts_with("shortcut.deck") && s != code)
        || (code.starts_with("Mouse") && !matches!(name, "voice.key" | "shortcut.audience"))
        || EXTRA["reserved"].as_array().unwrap().iter().any(|v| v == s)
    {
        return false;
    }
    KEYS.get(code).is_some()
        || EXTRA["names"].get(code).is_some()
        || code
            .strip_prefix("Key")
            .is_some_and(|c| matches!(c.as_bytes(), [b'A'..=b'Z']))
        || code
            .strip_prefix("Digit")
            .is_some_and(|c| matches!(c.as_bytes(), [b'0'..=b'9']))
}

fn palette(v: &Value) -> bool {
    v.as_object().is_some_and(|groups| {
        groups.iter().all(|(key, group)| {
            matches!(key.as_str(), "light" | "dark")
                && group.as_object().is_some_and(|colors| {
                    colors.iter().all(|(part, value)| {
                        matches!(part.as_str(), "background" | "text" | "accent")
                            && serde_json::from_value::<crate::Rgb>(value.clone()).is_ok()
                    })
                })
        })
    })
}

fn accepts(key: &str, v: &Value, row: &Value) -> bool {
    match base(key) {
        "display.colors" => return palette(v),
        "decks.padTabs" => {
            return v.as_array().is_some_and(|tabs| {
                let mut seen = BTreeSet::new();
                // Memory cues are a tab on screen, not a mode of the pads.
                tabs.len() <= crate::Bank::MODES.len() + 1
                    && tabs.iter().all(|tab| {
                        tab.as_str().is_some_and(|name| seen.insert(name))
                            && (tab == "memory"
                                || serde_json::from_value::<crate::Bank>(tab.clone()).is_ok())
                    })
            });
        }
        name @ ("view.deckSlots" | "view.channelSlots" | "view.waveSlots") => {
            return v.as_str().is_some_and(|s| {
                if s == "auto" {
                    return name != "view.deckSlots";
                }
                s.len() == 8 && (b'1'..=b'8').all(|d| s.as_bytes().contains(&d))
            });
        }
        "room.startup" => return can_start_room(v),
        name if name == "voice.key" || name.starts_with("shortcut.") => {
            return v.as_str().is_some_and(|s| valid_shortcut(name, s));
        }
        "controller.custom" => {
            return v.as_object().is_some_and(|map| {
                map.iter().all(|(k, mode)| {
                    k.split_once('.').is_some_and(|(channel, name)| {
                        (channel == "mix" || matches!(channel.as_bytes(), [b'a'..=b'h']))
                            && !name.is_empty()
                            && name.bytes().all(|ch| ch.is_ascii_lowercase())
                            && matches!(mode.as_str(), Some("assist" | "manual" | "hardware"))
                    })
                })
            });
        }
        "browse.columns" => {
            return v.as_object().is_some_and(|o| o.len() == 2)
                && v["numbers"].is_boolean()
                && v["fields"].as_array().is_some_and(|fields| {
                    let allowed = row["fields"].as_array().unwrap();
                    let mut seen = BTreeSet::new();
                    fields.iter().all(|field| {
                        allowed.contains(field) && seen.insert(field.as_str().unwrap())
                    })
                });
        }
        "browse.pct" => {
            return v.as_str().is_some_and(|s| {
                let digits = |p: &str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit());
                let decimal = s
                    .split_once('.')
                    .map_or_else(|| digits(s), |(a, b)| digits(a) && digits(b));
                decimal && s.parse::<f64>().is_ok_and(|n| (0.0..=100.0).contains(&n))
            });
        }
        "headset.pair" if !v.is_u64() => return false,
        _ => {}
    }
    scalar(key, v, row)
}

/// Apply the registry's ordinary field type, range and choices.
fn scalar(key: &str, v: &Value, row: &Value) -> bool {
    if row["hex"] == true && serde_json::from_value::<crate::Rgb>(v.clone()).is_ok() {
        return true;
    }
    let valid = match &row["default"] {
        Value::Bool(_) => v.is_boolean(),
        Value::Number(_) => v.as_f64().is_some_and(|n| {
            (key == "display.textSize" && n == 0.)
                || (row["min"].as_f64().is_none_or(|m| n >= m)
                    && row["max"].as_f64().is_none_or(|m| n <= m))
        }),
        Value::String(_) => v.is_string(),
        _ => false,
    };
    valid
        && row["values"]
            .as_array()
            .is_none_or(|allowed| allowed.contains(v))
}

fn check_window(values: &Values) -> Result<()> {
    for (key, v) in values {
        ensure!(accepts(key, v, window_key(key)?), "Invalid value for {key}");
    }
    Ok(())
}

impl Saved {
    pub fn parse(bytes: &[u8]) -> Result<Self> {
        let mut file: Self = serde_json::from_slice(bytes)?;
        file.values.remove("seek_timeout_ms");
        // The old switch applied to both directions. Migrate the saved choice
        // once so a later change to one direction never affects the other.
        if let Some(value) = file.values.remove("room.cursors").filter(Value::is_boolean) {
            for key in ["room.shareCursor", "room.showCursors"] {
                file.values.entry(key).or_insert_with(|| value.clone());
            }
        }
        if let Some(last) = file.values.get_mut("last").and_then(Value::as_array_mut)
            && last.len() == 4
        {
            last.resize(DECKS, json!({}));
        }
        // Keep keys from later releases intact. Repair only the known
        // controls, one at a time, before computing choices or change notes.
        file.values.retain(|key, v| {
            REGISTRY[base(key)].get("default").is_none()
                || window_key(key).is_ok_and(|row| accepts(key, v, row))
        });
        file.drop_invalid::<Settings>("");
        let settings = file.section::<Settings>("").repaired();
        file.normalise("", &settings, &Settings::default());
        // The desk can save native preferences before a new window opens.
        // Only an existing history or the window import identifies an upgrade.
        if !file.first() {
            file.preserve_master();
        }
        Ok(file)
    }

    pub fn first(&self) -> bool {
        self.about.is_none()
    }

    /// Import a standalone 0.8.0 file only before the first window opens.
    /// A bad field affects that field alone, also for controller overrides.
    pub fn import<T: Serialize + DeserializeOwned + Default>(
        &mut self,
        prefix: &str,
        bytes: Option<&[u8]>,
    ) {
        if self.first()
            && let Some(raw) = bytes.and_then(|v| serde_json::from_slice::<Values>(v).ok())
        {
            for (name, value) in raw {
                let key = format!("{prefix}{name}");
                if REGISTRY[&key]["native"] == true {
                    self.values.entry(key).or_insert(value);
                }
            }
        }
        self.drop_invalid::<T>(prefix);
        self.normalise(prefix, &self.section::<T>(prefix), &T::default());
    }

    // Some defaults change between versions. A broken value mustn't look
    // like a deliberate choice of the new default on first reading.
    fn drop_invalid<T: Serialize + Default + DeserializeOwned>(&mut self, prefix: &str) {
        for name in json!(T::default()).as_object().unwrap().keys() {
            let key = format!("{prefix}{name}");
            if let Some(v) = self.values.get(&key)
                && serde_json::from_value::<T>(json!({(name):v})).is_err()
            {
                self.values.remove(&key);
                if let Some(a) = &mut self.about {
                    a.by.remove(&key);
                }
            }
        }
    }

    fn normalise<T: Serialize>(&mut self, prefix: &str, now: &T, defaults: &T) {
        let defaults = json!(defaults);
        for (name, value) in json!(now).as_object().unwrap() {
            let key = format!("{prefix}{name}");
            if !self.values.contains_key(&key) {
                continue;
            }
            let was = CHANGES
                .iter()
                .find(|r| r["key"] == key && r.get("was").is_some())
                .and_then(|r| r.get("was"))
                .unwrap_or(&defaults[name]);
            if self.first() && !matches!(name.as_str(), "last" | "output") && value == was {
                self.values.remove(&key);
            } else {
                self.values.insert(key, value.clone());
            }
        }
    }

    pub(super) fn section<T: Serialize + Default + DeserializeOwned>(&self, prefix: &str) -> T {
        let defaults = json!(T::default());
        let mut input = Values::new();
        for name in defaults.as_object().unwrap().keys() {
            if let Some(v) = self.values.get(&format!("{prefix}{name}")) {
                input.insert(name.clone(), v.clone());
            }
        }
        serde_json::from_value(Value::Object(input)).unwrap_or_default()
    }

    fn chosen(&self, key: &str) -> bool {
        self.values.contains_key(key) && self.about.as_ref().is_none_or(|a| !a.by.contains_key(key))
    }

    fn modified(&mut self, key: &str) {
        let Some(about) = &mut self.about else { return };
        about.by.remove(key);
        for note in &mut about.told {
            if CHANGES.iter().any(|r| {
                r["id"] == note.id && r["key"].as_str().is_some_and(|name| matches(key, name))
            }) {
                note.changed = true;
            }
        }
    }

    fn set(&mut self, key: &str, value: &Value, app: bool) {
        if app {
            if !self.chosen(key)
                && let Some(a) = &mut self.about
            {
                a.by.insert(key.into(), "app".into());
            }
        } else if key != "last" {
            self.modified(key);
        }
        self.values.insert(key.into(), value.clone());
    }

    pub(super) fn record<T: Serialize>(&mut self, prefix: &str, before: &T, after: &T) {
        let old = json!(before);
        for (key, value) in json!(after).as_object().unwrap() {
            if old[key] != *value {
                self.set(&format!("{prefix}{key}"), value, false);
            }
        }
    }

    fn unseen(&self, row: &Value) -> bool {
        let Some(page) = row["unseen"].as_str() else {
            return true;
        };
        let Some(a) = &self.about else { return false };
        let prior = a.seen.get(page).or(a.from.as_ref());
        let Some(prior) = prior else { return true };
        let since = row["since"].as_str().and_then(|v| Version::parse(v).ok());
        since.is_some_and(|v| Version::parse(prior).is_ok_and(|seen| seen < v))
    }

    /// Called once per new id. The history and the values are written as a unit.
    fn settle(&mut self, changes: &[Value]) {
        for row in changes {
            let id = row["id"].as_str().unwrap();
            let group = row["key"].as_str().unwrap();
            if !self.about.as_mut().unwrap().done.insert(id.into()) || !self.unseen(row) {
                continue;
            }
            let rule = &REGISTRY[base(group)];
            if rule["hold"] == true || rule["external"] == true {
                continue;
            }
            let mut hit = false;
            let mut old = Values::new();
            for key in self.matching_keys(group, row) {
                hit |= self.change_key(key, id, row, &mut old);
            }
            if hit && row["tell"] == true {
                self.about.as_mut().unwrap().told.push(Notice {
                    id: id.into(),
                    old,
                    changed: false,
                });
            }
        }
    }

    fn matching_keys(&self, group: &str, row: &Value) -> Vec<String> {
        // A value for every page also reaches the pages without a choice.
        if row.get("value").is_some() && REGISTRY[group]["per"] == "page" {
            return PRESETS
                .iter()
                .flat_map(|p| VIEWS.map(|v| format!("{group}@{p}.{v}")))
                .collect();
        }
        let mut keys: Vec<_> = self
            .values
            .keys()
            .filter(|key| matches(key, group))
            .cloned()
            .collect();
        if keys.is_empty() {
            keys.push(group.to_owned());
        }
        keys
    }

    fn change_key(&mut self, key: String, id: &str, row: &Value, old: &mut Values) -> bool {
        let chosen = self.chosen(&key);
        if chosen && row["for"] != "everyone" {
            return false;
        }
        let keep = match row["after"].as_str() {
            Some("default") => false,
            Some("chosen") => true,
            _ => chosen,
        };
        if keep && row.get("value").is_none() {
            return false;
        }
        if let Some(previous) = self.values.remove(&key) {
            old.insert(key.clone(), previous);
        }
        let about = self.about.as_mut().unwrap();
        about.by.remove(&key);
        if let Some(value) = row.get("value") {
            self.values.insert(key.clone(), value.clone());
            if !keep {
                about.by.insert(key.clone(), id.into());
            }
        }
        self.clear_deck_choice(&key);
        true
    }

    fn clear_deck_choice(&mut self, key: &str) {
        if matches!(key, "sync" | "lock")
            && let Some(decks) = self.values.get_mut("last").and_then(Value::as_array_mut)
        {
            for d in decks {
                if let Some(obj) = d.as_object_mut() {
                    obj.remove(key);
                }
            }
        }
    }

    fn first_reading(&mut self, v: &Value) -> Result<()> {
        let Some(first) = v["first"].as_object() else {
            return Ok(());
        };
        if !self.first() {
            return Ok(());
        }
        check_window(first)?;
        let retained = v["retained"].as_object();
        if let Some(retained) = retained {
            ensure!(
                retained.keys().all(|k| base(k) == "browse.columns"),
                "Unexpected setting from preview"
            );
            check_window(retained)?;
        }
        let from = v["from"].as_str().map(str::to_string);
        ensure!(
            from.as_deref().is_none_or(|v| v == "0.8.0"),
            "Unknown profile version"
        );
        self.values.extend(first.clone());
        let mut history = History {
            shown: from.clone().unwrap_or_else(|| VERSION.into()),
            from,
            ..Default::default()
        };
        if history.from.is_none() {
            history
                .done
                .extend(CHANGES.iter().map(|r| r["id"].as_str().unwrap().into()));
            if !self.values.contains_key("output") {
                history.done.insert(master::CHOICE.into());
            }
        } else {
            self.preserve_master();
        }
        self.about = Some(history);
        self.settle(&CHANGES);
        if let Some(retained) = retained {
            for (k, value) in retained {
                self.set(k, value, false);
            }
        }
        Ok(())
    }

    fn clear_settings(&mut self, keys: &[Value], defaults: &Values) -> Result<()> {
        for k in keys {
            let key = k.as_str().context("Missing setting")?;
            let row = &REGISTRY[base(key)];
            ensure!(
                row["hold"] != true && row["external"] != true,
                "This setting needs its own control"
            );
            if row["native"] == true {
                ensure!(
                    defaults.contains_key(key)
                        && self.values.get(key).is_none_or(|s| s == &defaults[key]),
                    "Reset this control first"
                );
            } else {
                window_key(key)?;
            }
        }
        for key in keys.iter().filter_map(Value::as_str) {
            self.modified(key);
            self.values.remove(key);
        }
        Ok(())
    }

    fn apply(&mut self, v: &Value, defaults: &Values) -> Result<()> {
        if v.get("first").is_some() {
            return self.first_reading(v);
        }
        if let Some(set) = v["set"].as_object() {
            check_window(set)?;
            for (key, value) in set {
                self.set(key, value, v["app"] == true);
            }
        } else if let Some(keys) = v["clear"].as_array() {
            self.clear_settings(keys, defaults)?;
        } else if let Some(a) = &mut self.about {
            if let Some(page) = v["seen"].as_str() {
                ensure!(!page.is_empty() && page.len() <= 80, "Unknown page");
                a.seen.insert(page.to_owned(), VERSION.to_owned());
            } else if let Some(key) = v["touch"].as_str() {
                ensure!(
                    REGISTRY[key]["external"] == true,
                    "Unknown external setting"
                );
                a.touched.insert(key.into());
            } else if v["shown"] == true {
                a.shown = VERSION.into();
            }
        }
        Ok(())
    }
}

pub(super) struct State {
    pub(super) settings: Settings,
    pub(super) saved: Saved,
    defaults: Values,
}

impl State {
    pub(super) fn open(mut saved: Saved, store: &dyn Store) -> Self {
        if !saved.first()
            && CHANGES.iter().any(|r| {
                !saved
                    .about
                    .as_ref()
                    .unwrap()
                    .done
                    .contains(r["id"].as_str().unwrap())
            })
        {
            // Older Selecta presets paired Smart Snap with live loading. Ask
            // before the change list writes the old defaults as values.
            // Leave a custom CUE mapping alone and honor an explicit opt-out.
            if !saved.values.contains_key("phrase_call")
                && ["snap_cue", "load.mode"]
                    .iter()
                    .all(|k| saved.values.get(*k) == Some(&Value::Bool(true)))
            {
                saved.set("phrase_call", &Value::Bool(true), true);
            }
            saved.settle(&CHANGES);
            store.changed(&saved);
        }
        if saved.steady_master() {
            store.changed(&saved);
        }
        let settings = saved.section::<Settings>("").repaired();
        let mut defaults = json!(Settings::default()).as_object().unwrap().clone();
        defaults.remove("last");
        Self {
            settings,
            saved,
            defaults,
        }
    }
}

impl Profile {
    /// Performance mode is on in the recording menu.
    pub fn performing(&self) -> bool {
        let state = self.current.lock();
        state.saved.values.get("record.performance") == Some(&Value::Bool(true))
    }
    pub(crate) fn practice_start(&self) -> bool {
        let state = self.current.lock();
        let values = &state.saved.values;
        state.settings.smart_load
            && values.get("record.performance") != Some(&Value::Bool(true))
            && values.get("load.practicePlay") == Some(&Value::Bool(true))
    }
    pub fn section<T: Serialize + Default + DeserializeOwned>(&self, prefix: &str) -> T {
        let mut now = self.current.lock();
        for (k, v) in json!(T::default()).as_object().unwrap() {
            now.defaults.insert(format!("{prefix}{k}"), v.clone());
        }
        now.saved.section(prefix)
    }
    pub fn record_options<T: Serialize>(&self, prefix: &str, before: &T, after: &T) {
        let mut now = self.current.lock();
        now.saved.record(prefix, before, after);
        self.store.changed(&now.saved);
    }
    pub fn touched(&self, key: &str) {
        let mut s = self.current.lock();
        if REGISTRY[key]["external"] == true
            && let Some(a) = &mut s.saved.about
            && a.touched.insert(key.into())
        {
            self.store.changed(&s.saved);
        }
    }
    pub fn request(&self, v: &Value) -> Result<Value> {
        self.request_in(v, None)
    }

    fn request_in(&self, v: &Value, mode: Option<&Mode>) -> Result<Value> {
        let mut s = self.current.lock();
        if ["set", "clear", "seen", "touch", "shown", "first", "master"]
            .iter()
            .any(|k| v.get(k).is_some())
        {
            let mut next = s.saved.clone();
            if let Some(choice) = v.get("master") {
                s.settings.output = next.choose_master(
                    choice,
                    s.settings.output,
                    mode.context("Open the decks first")?,
                )?;
            } else {
                next.apply(v, &s.defaults)?;
                if v.get("first").is_some() && s.saved.first() {
                    let settings = next.section::<Settings>("").repaired();
                    if let Some(mode) = mode
                        && settings.output != s.settings.output
                    {
                        master::install(mode, s.settings.output, settings.output)?;
                    }
                    s.settings = settings;
                }
            }
            if s.saved != next {
                s.saved = next;
                self.store.changed(&s.saved);
            }
        }
        Ok(
            json!({"version":VERSION,"values":s.saved.values,"defaults":s.defaults,"about":s.saved.about}),
        )
    }
}

#[cfg(test)]
mod tests;
