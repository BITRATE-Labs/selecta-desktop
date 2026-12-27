//! Which picture OBS gets: the one Selecta draws itself and sends through
//! Spout, or the web page that OBS draws in a Browser Source. Both can be in
//! OBS, in the same places, and only one is ever on.
use super::*;
use stage::{Need, SENDERS, SIZES, TAKEN};
use visuals::{Choice, Way};
mod switch;
use switch::change;

/// The source of the win-spout plugin. Its names and numbers are the same from
/// 1.9.0, which is from 2025, to 1.15.0.
pub(super) const SPOUT: &str = "spout_capture";
const PAGE: &str = "browser_source";
/// Selecta's Spout source for each of `VENUES`.
pub(super) const SENT: [&str; 2] = ["Selecta Spout", "Selecta Spout - Orbit"];
const NO_PLUGIN: &str = "OBS has no Spout plugin.";
const LIVE: &str = "OBS is live. Switch when it is off.";
const CARD: &str = "OBS uses another graphics card.";
/// A picture that stopped comes back within a second, or ten if the page
/// hangs. After this long the web page takes over.
const GIVE_UP: Duration = Duration::from_secs(15);
/// The first picture needs a new browser, on a computer that may be busy.
const FIRST: Duration = Duration::from_secs(40);
/// How often to look whether OBS still has the picture that is on program.
const LOOK: Duration = Duration::from_secs(10);

pub(super) fn settings(venue: usize, clear: bool) -> Value {
    const OPAQUE: u32 = 1;
    const PREMULTIPLIED: u32 = 4;
    let mode = if clear { PREMULTIPLIED } else { OPAQUE };
    json!({"spoutsenders":SENDERS[venue],"compositemode":mode})
}

#[derive(Default)]
pub(super) struct State {
    /// Whether this OBS has the plugin, once it was asked.
    plugin: Option<bool>,
    /// The last look at what OBS shows of each venue.
    pub(super) looks: [Option<Look>; 2],
    /// Since when a picture on program has stopped.
    pub(super) silent: [Option<Instant>; 2],
    /// Why Selecta itself went to the web page.
    note: Option<&'static str>,
}
pub(super) struct Look {
    pub(super) at: Instant,
    /// Which sender it was. A new one may be on another graphics card.
    sender: Value,
    blank: bool,
}
impl State {
    /// Another OBS, or the same one opened again.
    pub(super) fn met(&mut self) {
        self.plugin = None;
        self.looks = [None, None];
    }
    pub(super) fn blank(&self) -> [bool; 2] {
        self.looks
            .each_ref()
            .map(|l| l.as_ref().is_some_and(|l| l.blank))
    }
}
/// When a source may be switched for another.
#[derive(Clone, Copy, PartialEq)]
enum When {
    /// Not while OBS is live.
    Idle,
    Now,
    /// What is on program has failed. Whoever named it and wherever it is.
    Failed,
}

/// A Spout source that shows one of Selecta's pictures, or is meant to.
pub(super) fn spout_source(
    obs: &mut impl Obs,
    list: &Value,
    row: &Value,
) -> Result<Option<Source>> {
    let now = obs.call("GetInputSettings", json!({"inputUuid":row["inputUuid"]}))?;
    let sender = &now["inputSettings"]["spoutsenders"];
    let venue = SENDERS.iter().position(|name| sender == name);
    let mine = SENT
        .iter()
        .position(|name| own(list, SPOUT, name) == Some(row));
    Ok(mine.or(venue).map(|v| Source {
        venue: Some(v),
        current: true,
        mine: mine.is_some(),
        fixed: mine.is_some() && venue != mine,
        spout: true,
        ..Source::default()
    }))
}
/// Of the two sources for one venue, the one a switch left behind. `off` says
/// whether OBS unloads Selecta's Browser Source, if it has one.
pub(super) fn park(sources: &mut [(String, Source)], off: [Option<bool>; 2]) {
    for (v, off) in off.into_iter().enumerate() {
        let here = |s: &Source| s.venue == Some(v);
        if let Some(off) = off
            && sources.iter().any(|(_, s)| here(s) && s.spout)
        {
            for (_, s) in sources.iter_mut().filter(|(_, s)| here(s)) {
                s.parked = s.spout != off;
            }
        }
    }
}

/// Whether OBS has anything of the picture. On another graphics card than
/// Selecta's it can't open it and draws nothing, even where it knows the size.
/// A clear page still has its first corner. Behind a filter that takes out
/// black or a colour, nothing to see means nothing.
fn visible(obs: &mut impl Obs, source: &str) -> Result<bool> {
    let shot = obs.call(
        "GetSourceScreenshot",
        json!({"sourceUuid":source,"imageFormat":"png","imageWidth":160,"imageHeight":90}),
    )?;
    let data = string(&shot, "imageData")?;
    let data = data.split_once("base64,").context(INVALID)?.1;
    let picture = image::load_from_memory(&STANDARD.decode(data)?).context(INVALID)?;
    if picture.to_rgba8().pixels().any(|p| p[3] > 0) {
        return Ok(true);
    }
    let list = obs.call("GetSourceFilterList", json!({"sourceUuid":source}))?;
    let filters = list["filters"].as_array().context(INVALID)?;
    Ok(filters.iter().any(|f| f["filterEnabled"] == true))
}

fn updated_choice(old: &Choice, venue: Option<usize>, v: &Value) -> Result<(Choice, Option<Way>)> {
    let mut new = old.clone();
    let asked: Option<Way> = v
        .get("way")
        .map(|way| serde_json::from_value(way.clone()).context("Choose spout or page."))
        .transpose()?;
    if asked.is_some() {
        new.way = asked;
    }
    if let Some(rate) = v.get("rate") {
        let rate = rate.as_u64().filter(|r| matches!(r, 30 | 60));
        new.rate = rate.context("Choose 30 or 60.")? as u32;
    }
    if let Some(clear) = v.get("transparent") {
        new.clear = clear.as_bool().context("Choose true or false.")?;
    }
    if let Some(always) = v.get("always") {
        let venue = venue.context("Choose simple or orbit.")?;
        new.always[venue] = always.as_bool().context("Choose true or false.")?;
    }
    Ok((new, asked))
}

/// Only Selecta's unparked sources follow an ordinary change of output.
fn changed_venues(state: &Control, way: Way, clear: bool, rate: bool) -> Vec<usize> {
    let mut changes: Vec<usize> = vec![];
    for (_, s) in state.sources.iter().filter(|(_, s)| s.mine && !s.parked) {
        let other = s.spout != (way == Way::Spout);
        if (other || clear || s.spout && rate)
            && let Some(v) = s.venue.filter(|v| !changes.contains(v))
        {
            changes.push(v);
        }
    }
    changes
}

struct Changes {
    venues: Vec<usize>,
    broken: [bool; 2],
}

impl Changes {
    fn protect(&mut self, state: &mut Control, way: Way, halts: bool) -> Result<()> {
        if (halts || !self.venues.is_empty())
            && let Some(obs) = state.socket.as_mut()
        {
            if !idle(obs)? {
                self.venues.retain(|v| self.broken[*v]);
                ensure!(!self.venues.is_empty(), LIVE);
            }
            ensure!(
                way == Way::Page || state.out.plugin != Some(false),
                NO_PLUGIN
            );
        } else {
            self.venues.clear();
        }
        Ok(())
    }
}

impl Control {
    /// What the DJ chose. Before that Spout, unless OBS can't take it or is
    /// already showing the web page: nothing changes there without a yes.
    fn way(&mut self, choice: &Choice, base: &str) -> Way {
        if self.listed.is_none() {
            self.placed(0, false, base);
        }
        if self.out.plugin.is_none()
            && let Some(obs) = self.socket.as_mut()
            && let Ok(all) = obs.call("GetInputKindList", json!({"unversioned":true}))
        {
            let kinds = all["inputKinds"].as_array();
            self.out.plugin = kinds.map(|k| k.iter().any(|k| k == SPOUT));
        }
        let ready = self.socket.is_some() && self.listed.is_some() && self.out.plugin == Some(true);
        choice.way.unwrap_or(if ready && !self.has_page() {
            Way::Spout
        } else {
            Way::Page
        })
    }
    fn has_page(&self) -> bool {
        self.sources.iter().any(|(_, s)| !s.spout && !s.parked)
    }
    /// The venues that a Spout source in OBS waits for. Kept while OBS is away.
    fn awaited(&self) -> [bool; 2] {
        [0, 1].map(|v| {
            let waits = |s: &Source| s.spout && s.venue == Some(v);
            let on = self.found.iter().flat_map(|(_, f)| &f.sources);
            self.sources.iter().any(|(_, s)| waits(s) && !s.parked)
                || on.clone().any(|s| waits(s) && s.active)
        })
    }
    /// The Spout sources that OBS has on program for each venue.
    fn on_program(&self) -> [Vec<String>; 2] {
        let found = self.found.as_ref();
        found.map(|(_, f)| f.sent.clone()).unwrap_or_default()
    }
    /// Whether OBS shows nothing of a picture that Selecta sends. Looks now
    /// and then, as what OBS could open once it can lose.
    fn missing(&mut self, venue: usize, on: &[String], sender: &Value) -> bool {
        let last = &self.out.looks[venue];
        let fresh = |l: &Look| !l.blank && l.sender == *sender && l.at.elapsed() < LOOK;
        if !last.as_ref().is_some_and(fresh)
            && let Some(obs) = self.socket.as_mut()
        {
            let seen: Result<Vec<_>> = on.iter().map(|id| visible(obs, id)).collect();
            // A busy OBS says nothing either way.
            if let Ok(seen) = seen {
                self.out.looks[venue] = Some(Look {
                    at: Instant::now(),
                    sender: sender.clone(),
                    blank: seen.contains(&false),
                });
            }
        }
        self.out.blank()[venue]
    }
}
impl Desk {
    fn sent(&self) -> [Option<Value>; 2] {
        let stage = self.stage.lock();
        stage.as_ref().map(stage::Link::sent).unwrap_or_default()
    }
    pub(super) fn sending(&self) -> [Option<bool>; 2] {
        self.sent().map(|s| s.map(|s| s["sending"] == true))
    }
    /// Sends what OBS shows or waits for, what the DJ always wants, and `now`.
    fn send_visuals(&self, state: &Control, choice: &Choice, now: Option<usize>) {
        let (awaited, on) = (state.awaited(), state.on_program());
        let needs = [0, 1].map(|v| {
            if now == Some(v) || choice.always[v] || !on[v].is_empty() {
                Need::Used
            } else if awaited[v] {
                Need::Waits
            } else {
                Need::Nobody
            }
        });
        if let Some(stage) = self.stage.lock().as_mut() {
            stage.send(&self.root, needs, choice.rate, choice.clear);
        }
    }
    /// Sends what is wanted, looks after what is on, and says how it stands.
    pub(super) fn tend(&self, state: &mut Control) -> Value {
        let base = self.obs_address("stage-local.json").unwrap_or_default();
        let mut choice = self.visuals.output(&self.root);
        let mut way = state.way(&choice, &base);
        self.send_visuals(state, &choice, None);
        if self.rescue(state, &choice) {
            choice = self.visuals.output(&self.root);
            way = state.way(&choice, &base);
        }
        let always = VENUES.iter().zip(choice.always).filter(|(_, on)| *on);
        let seen = json!({"way":way,"plugin":state.out.plugin,"rate":choice.rate,"transparent":choice.clear,
            "always":always.map(|(venue, _)| venue).collect::<Vec<_>>(),
            "note":state.out.note,"senders":self.sent().into_iter().flatten().collect::<Vec<_>>()});
        *self.visuals_output.lock() = seen.clone();
        seen
    }
    /// The web page takes over from a picture on program that stays away.
    fn rescue(&self, state: &mut Control, choice: &Choice) -> bool {
        // Without Stage there is no web page either.
        if self.stage.lock().is_none() {
            state.out.silent = [None; 2];
            return false;
        }
        let on = state.on_program();
        let mut moved = false;
        for (v, sent) in self.sent().into_iter().enumerate() {
            let sent = sent.unwrap_or_default();
            // OBS may well show what the other Selecta sends.
            let well = on[v].is_empty()
                || sent["fault"] == TAKEN
                || sent["sending"] == true && !state.missing(v, &on[v], &sent["senders"]);
            if well {
                state.out.silent[v] = None;
                continue;
            }
            let since = *state.out.silent[v].get_or_insert_with(Instant::now);
            let ever = !sent["still"].is_null();
            if since.elapsed() < if ever { GIVE_UP } else { FIRST } {
                continue;
            }
            state.out.silent[v] = None;
            let page = Choice {
                way: Some(Way::Page),
                ..choice.clone()
            };
            match self.put(state, v, &page, &Value::Null, None, When::Failed) {
                Ok(_) => {
                    selecta_room::logs::line("spout: the web page took over in OBS");
                    state.out.note = Some("stopped");
                    moved |= self.visuals.set_output(&self.root, &page).is_ok();
                }
                Err(e) => {
                    selecta_room::logs::line(&format!("spout: the web page could not: {e:#}"));
                }
            }
        }
        moved
    }
    /// Puts the chosen picture in OBS. `sound` is None to leave that alone.
    fn put(
        &self,
        state: &mut Control,
        venue: usize,
        choice: &Choice,
        ask: &Value,
        sound: Option<&str>,
        when: When,
    ) -> Result<Value> {
        let base = self.obs_address("stage-local.json")?;
        let mut ask = json!({"venue":VENUES[venue],"way":choice.way,"clear":choice.clear,
            "width":ask["width"],"fps":ask["fps"],"pictureOnly":sound.is_none()});
        if choice.way == Some(Way::Spout) {
            ensure!(state.out.plugin != Some(false), NO_PLUGIN);
            self.send_visuals(state, choice, Some(venue));
            self.wait_for_picture(venue)?;
        }
        let drawn = || {
            use visuals_status::Picture::{Nothing, Scene};
            let stage = self.stage.lock();
            stage.as_ref().is_some_and(|link| {
                link.pages().0.iter().any(|p| {
                    p.obs && p.venue == Some(venue) && matches!(p.picture, Scene | Nothing)
                })
            })
        };
        let failed = match when {
            When::Failed => state.on_program()[venue].clone(),
            _ => vec![],
        };
        let obs = state.socket.as_mut().context(OFFLINE)?;
        let at = (sound.unwrap_or_default(), base.as_str());
        let mut done = change(obs, &ask, at, when, &failed, drawn);
        if done.as_ref().is_err_and(|e| e.to_string() == CARD) {
            ask["way"] = json!(Way::Page);
            done = change(obs, &ask, at, When::Now, &[], drawn);
            if done.is_ok() {
                let page = Choice {
                    way: Some(Way::Page),
                    ..choice.clone()
                };
                self.visuals.set_output(&self.root, &page)?;
                state.out.note = Some("card");
            }
        }
        state.listed = None;
        state.out.looks[venue] = None;
        done
    }
    fn wait_for_picture(&self, venue: usize) -> Result<()> {
        let until = Instant::now() + Duration::from_secs(20);
        loop {
            let sent = match self.stage.lock().as_ref() {
                Some(link) => link.sent()[venue].take().unwrap_or_default(),
                None => bail!("Start Stage first."),
            };
            if sent["sending"] == true {
                return Ok(());
            }
            ensure!(
                Instant::now() < until,
                "Selecta could not draw the picture. {}",
                sent["fault"].as_str().unwrap_or_default()
            );
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    /// Add to OBS.
    pub(super) fn add(&self, state: &mut Control, v: &Value, sound: &str) -> Result<Value> {
        let venue = VENUES
            .iter()
            .position(|key| v["venue"] == *key)
            .context("Choose simple or orbit.")?;
        let base = self.obs_address("stage-local.json")?;
        let mut choice = self.visuals.output(&self.root);
        choice.way = Some(state.way(&choice, &base));
        state.out.note = None;
        self.put(state, venue, &choice, v, Some(sound), When::Idle)
    }

    /// Failed senders may be replaced on program, including ones the DJ renamed.
    fn for_obs(
        &self,
        state: &mut Control,
        way: Way,
        asked: Option<Way>,
        clear: bool,
        rate: bool,
    ) -> Result<Changes> {
        let mut changes = changed_venues(state, way, clear, rate);
        let (sending, blank) = (self.sending(), state.out.blank());
        let on = state.on_program().map(|ids| !ids.is_empty());
        let mut broken = [false; 2];
        if asked == Some(Way::Page) {
            broken = [0, 1].map(|v| on[v] && (sending[v] != Some(true) || blank[v]));
            changes.extend([0, 1].into_iter().filter(|v| broken[*v]));
            changes.sort_unstable();
            changes.dedup();
        }
        // The picture halts for a moment, in the DJ's own sources too.
        let halts = (clear || rate) && on.contains(&true);
        let mut result = Changes {
            venues: changes,
            broken,
        };
        result.protect(state, way, halts)?;
        Ok(result)
    }

    /// The DJ's choice of `way`, `rate`, `clear` or `always`, also in OBS where
    /// Selecta has a source. Not while that would be seen.
    pub(super) fn choose(&self, state: &mut Control, v: &Value) -> Result<Value> {
        let base = self.obs_address("stage-local.json").unwrap_or_default();
        let old = self.visuals.output(&self.root);
        let venue = VENUES.iter().position(|key| v["venue"] == *key);
        let (mut new, asked) = updated_choice(&old, venue, v)?;
        let (clear, rate) = (new.clear != old.clear, new.rate != old.rate);
        let way = if asked.is_some() || clear || rate {
            self.output_way(state, &new, &base)?
        } else {
            state.way(&new, &base)
        };
        let changes = self.for_obs(state, way, asked, clear, rate)?;
        match (asked, venue) {
            // Not for OBS then, but for Resolume and others.
            (Some(Way::Spout), Some(v)) if !changes.venues.contains(&v) && !state.awaited()[v] => {
                new.always[v] = true;
            }
            (Some(Way::Page), _) => new.always = [false; 2],
            _ => {}
        }
        self.apply_changes(state, old, new, way, changes)
    }

    // The last watch may have lost its socket, or a source may have changed
    // without opening a page. A switch in OBS must not enable Always send by
    // mistake. Reconnect once, before any write, and check the live status
    // against that same connection in for_obs.
    fn output_way(&self, state: &mut Control, choice: &Choice, base: &str) -> Result<Way> {
        let managed = state
            .sources
            .iter()
            .any(|(_, source)| source.mine && !source.parked);
        if state.socket.is_none() && !managed {
            return Ok(state.way(choice, base));
        }
        state.listed = None;
        let mut way = state.way(choice, base);
        if state.socket.is_none() {
            state.dial(|| self.obs_settings());
            way = state.way(choice, base);
        }
        ensure!(state.socket.is_some() && state.listed.is_some(), OFFLINE);
        Ok(way)
    }

    fn apply_changes(
        &self,
        state: &mut Control,
        old: Choice,
        new: Choice,
        way: Way,
        changes: Changes,
    ) -> Result<Value> {
        self.visuals.set_output(&self.root, &new)?;
        let changed = old != new;
        state.out.note = None;
        let now = Choice {
            way: Some(way),
            ..new
        };
        for (i, venue) in changes.venues.into_iter().enumerate() {
            let when = if changes.broken[venue] {
                When::Failed
            } else {
                When::Now
            };
            if let Err(e) = self.put(state, venue, &now, &Value::Null, None, when) {
                if i == 0 {
                    self.visuals.set_output(&self.root, &old)?;
                } else if changed {
                    self.preferences.touched("visuals.spout");
                }
                return Err(e);
            }
        }
        if changed {
            self.preferences.touched("visuals.spout");
        }
        Ok(self.tend(state))
    }
}
