//! Room and sharing routes (Full level). Each step is the command the B2B dialog and
//! the people list send, through `dispatch`, so the desk's guards apply.
//! Answers are the room read back afterwards, never a bare "ok".
use super::*;
use selecta_room::{
    Status,
    stage::{Access, View},
};

/// What an agent may change about a room it owns. `None` leaves it.
#[derive(Default, Debug, PartialEq)]
pub(super) struct Wanted {
    open_control: Option<bool>,
    auto_approve: Option<bool>,
    requests: Option<bool>,
    reactions: Option<bool>,
    share_library: Option<bool>,
    /// `Some(Some(name))` lists the room publicly, `Some(None)` unlists it.
    listing: Option<Option<String>>,
}
const ROOM_FIELDS: [&str; 6] = [
    "open_control",
    "auto_approve",
    "requests",
    "reactions",
    "share_library",
    "public",
];

fn label(v: &Value, key: &str, most: usize) -> Result<String> {
    let text = v[key].as_str().map(str::trim).unwrap_or_default();
    ensure!(
        !text.is_empty() && text.chars().count() <= most && !text.chars().any(char::is_control),
        "Send {key} as text of up to {most} characters"
    );
    Ok(text.to_owned())
}

/// Checked before anything is sent. Rooms are private unless the request
/// names a public listing.
pub(super) fn wanted(v: &Value, extra: &[&str]) -> Result<Wanted> {
    let object = v.as_object().context("Send a JSON object")?;
    for key in object.keys() {
        ensure!(
            ROOM_FIELDS.contains(&key.as_str()) || extra.contains(&key.as_str()),
            "Unknown field {key}. Allowed: {}",
            ROOM_FIELDS.join(", ")
        );
    }
    let flag = |key: &str| -> Result<Option<bool>> {
        match &v[key] {
            Value::Null => Ok(None),
            Value::Bool(b) => Ok(Some(*b)),
            _ => bail!("{key} is true or false"),
        }
    };
    let listing = match &v["public"] {
        Value::Null => None,
        Value::Bool(false) => Some(None),
        Value::String(_) => {
            // The clock drops slashes; drop them here so the name reads back.
            let name = label(v, "public", 28)?.replace(['/', '\\'], "");
            ensure!(!name.trim().is_empty(), "Name the public room");
            Some(Some(name.trim().to_owned()))
        }
        _ => bail!("public is false, or the public room name"),
    };
    Ok(Wanted {
        open_control: flag("open_control")?,
        auto_approve: flag("auto_approve")?,
        requests: flag("requests")?,
        reactions: flag("reactions")?,
        share_library: flag("share_library")?,
        listing,
    })
}

/// Links are a DJ credential: only at Full.
pub(super) fn links(code: &str) -> Value {
    let raw: String = code
        .chars()
        .filter(|c| *c != '-')
        .collect::<String>()
        .to_ascii_uppercase();
    let dj = raw.len() == 20
        && raw
            .bytes()
            .all(|b| b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains(&b));
    let dashed = raw
        .as_bytes()
        .chunks(4)
        .map(|c| String::from_utf8_lossy(c))
        .collect::<Vec<_>>()
        .join("-");
    json!({
        "code": code,
        "dj_link": dj.then(|| format!("https://selecta.basicbit.net/#{raw}")),
        "desktop_link": dj.then(|| format!("selecta://join/{dashed}")),
    })
}

/// The window asks before leaving mid-set; an agent is refused instead.
pub(super) fn leave_guard(st: &Status, playing: bool) -> Result<()> {
    let Some(g) = st.group.as_ref().filter(|g| g.ended.is_none()) else {
        return Ok(());
    };
    ensure!(
        !playing,
        "Refused: a deck is playing. Stop it first, or send force: true"
    );
    ensure!(
        !(g.timing.leader == Some(st.role) && g.people.len() > 1),
        "Refused: you lead this room and others are in it. Offer lead first (room/person lead), or send force: true"
    );
    Ok(())
}

/// Changing rooms saves a recording. One the DJ started is theirs to finish.
fn unasked(live: &Live) -> Result<()> {
    ensure!(
        live.recorder.as_ref().is_none_or(|r| r.automatic),
        "Refused: the DJ started a recording. They can finish it in Selecta"
    );
    Ok(())
}

fn person(g: &View, who: Actor) -> Option<&selecta_room::stage::Person> {
    g.people.iter().find(|p| p.role == who)
}

impl Desk {
    /// `GET /room`. `links` adds the room code and the DJ links.
    pub(super) fn room_view(&self, links: bool) -> Result<Value> {
        let (mut out, generation) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let generation = s.library_generation();
            let st = s.status.lock();
            let g = st.group.as_ref();
            let mut out = json!({
                "role": st.role,
                "online": st.online,
                "in_room": g.is_some(),
                "message": st.message,
                "people": g.map(|g| g.people.iter().map(|p| json!({
                    "role": p.role, "name": p.name, "access": p.access,
                    "live": p.live, "connected": p.connected,
                })).collect::<Vec<_>>()),
                "requests": g.map(|g| &g.requests),
                "settings": g.map(|g| &g.settings),
                "leader": g.and_then(|g| g.timing.leader),
                "proposal": g.and_then(|g| g.timing.proposal),
                "generation": g.map(|g| g.timing.generation),
                "ended": g.and_then(|g| g.ended),
            });
            if links && st.role != Actor::Solo && !st.invite.is_empty() {
                out["invite"] = self::links(&st.invite);
            }
            (out, generation)
        };
        // Sharing locks the mode itself: never hold both.
        out["share_library"] = json!(self.sharing.lock().room_share_in(generation));
        Ok(out)
    }

    /// Wait until the room reads as `done`, up to `within`.
    fn room_until(&self, within: Duration, done: impl Fn(&Status) -> bool) -> bool {
        let until = Instant::now() + within;
        loop {
            let met = self
                .mode
                .lock()
                .session()
                .is_ok_and(|s| done(&s.status.lock()));
            if met || Instant::now() >= until {
                return met;
            }
            thread::sleep(Duration::from_millis(50));
        }
    }

    fn manage(self: &Arc<Self>, change: Value) -> Result<()> {
        self.agent_act(json!({"cmd": "manage", "change": change}))
            .map(drop)
    }

    fn flash_room(&self, w: &Wanted, tint: Option<&str>) {
        // The room dialog's controls, flashed when on screen.
        for (asked, target) in [
            (w.open_control.is_some(), "open-control"),
            (w.auto_approve.is_some(), "auto-approve"),
            (w.requests.is_some(), "allow-requests"),
            (w.reactions.is_some(), "allow-reactions"),
            (w.listing.is_some(), "list-publicly"),
            (w.share_library.is_some(), "share-library"),
        ] {
            if asked {
                self.agent.flash(Some(target.into()), tint);
            }
        }
    }

    /// Send what differs, then wait for a later roster to show it.
    /// Returns the fields the room has not confirmed yet.
    fn apply_room(self: &Arc<Self>, w: &Wanted, tint: Option<&str>) -> Result<Vec<&'static str>> {
        self.flash_room(w, tint);
        let (settings, generation, me) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let st = s.status.lock();
            let g = st.group.as_ref().context("Not in a room")?;
            (g.settings.clone(), s.library_generation(), st.role)
        };
        let differs = |want: Option<bool>, have: bool| want.filter(|w| *w != have);
        if let Some(on) = differs(w.open_control, settings.open_control) {
            self.manage(json!({"action": "open_control", "enabled": on}))?;
        }
        if let Some(on) = differs(w.auto_approve, settings.auto_approve) {
            self.manage(json!({"action": "auto_approve", "enabled": on}))?;
        }
        let requests = w.requests.unwrap_or(settings.requests);
        let reactions = w.reactions.unwrap_or(settings.reactions);
        if (requests, reactions) != (settings.requests, settings.reactions) {
            self.manage(
                json!({"action": "settings", "requests": requests, "reactions": reactions}),
            )?;
        }
        if let Some(name) = &w.listing
            && *name != settings.listing
        {
            self.manage(json!({"action": "listing", "name": name}))?;
        }
        if let Some(on) = w.share_library {
            ensure!(me.shared(), "This role cannot share a library");
            // Sharing locks the mode itself: the lock above is released.
            self.sharing.lock().share_room(self, generation, on)?;
        }
        self.unconfirmed_room(w, generation)
    }

    fn unconfirmed_room(&self, w: &Wanted, generation: u64) -> Result<Vec<&'static str>> {
        let check = |st: &Status| -> Vec<&'static str> {
            let Some(s) = st.group.as_ref().map(|g| &g.settings) else {
                return vec!["room"];
            };
            let mut missing = vec![];
            let mut need = |name, ok: bool| {
                if !ok {
                    missing.push(name)
                }
            };
            need(
                "open_control",
                w.open_control.is_none_or(|v| v == s.open_control),
            );
            need(
                "auto_approve",
                w.auto_approve.is_none_or(|v| v == s.auto_approve),
            );
            need("requests", w.requests.is_none_or(|v| v == s.requests));
            need("reactions", w.reactions.is_none_or(|v| v == s.reactions));
            need("public", w.listing.as_ref().is_none_or(|v| *v == s.listing));
            missing
        };
        self.room_until(Duration::from_secs(8), |st| check(st).is_empty());
        let mut missing = check(&self.mode.lock().session()?.status.lock());
        if w.share_library
            .is_some_and(|on| self.sharing.lock().room_share_in(generation) != on)
        {
            missing.push("share_library");
        }
        Ok(missing)
    }

    fn room_answer(&self, missing: Vec<&str>) -> Result<Value> {
        let mut out = self.room_view(true)?;
        out["confirmed"] = json!(missing.is_empty());
        out["unconfirmed"] = json!(missing);
        Ok(out)
    }

    /// `POST /room/host`: a private room from offline practice, then the
    /// requested settings. The same steps as Start a room in the B2B dialog.
    pub(super) fn agent_host(self: &Arc<Self>, v: &Value) -> Result<(Value, String)> {
        let w = wanted(v, &["name", "tint"])?;
        let name = label(v, "name", 28)?;
        {
            let mode = self.mode.lock();
            let s = mode.session()?;
            ensure!(
                s.status.lock().role == Actor::Solo,
                "Already in a room. Read GET /room, or POST /room/leave first"
            );
            ensure!(
                s.planned().decks.iter().all(|d| d.id == Id::default()),
                "Eject the loaded decks first. A new room starts with empty decks"
            );
            unasked(&s.live.lock())?;
        }
        let attempt = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(1, |d| d.as_millis() as u64)
            .max(1);
        self.agent_act(json!({
            "cmd": "room", "attempt": attempt, "replaceDecks": null, "bringTracks": false,
            "invite": "", "name": name, "profile": null, "endShared": false,
        }))?;
        let live = self.room_until(Duration::from_secs(10), |st| {
            st.online
                && st
                    .group
                    .as_ref()
                    .and_then(|g| person(g, st.role))
                    .is_some_and(|p| p.live && p.access == Access::Owner)
        });
        // Stop agent or a lower level during the wait: apply nothing more.
        ensure!(
            self.agent.level() >= Level::Full,
            "Refused: agent access changed while the room opened. Nothing else was applied"
        );
        // Not live yet: the room exists, so answer it rather than fail.
        let missing = if live {
            self.apply_room(&w, v["tint"].as_str().filter(|t| tint_ok(t)))?
        } else {
            vec!["live"]
        };
        Ok((self.room_answer(missing)?, "host".into()))
    }

    /// `POST /room/settings`.
    pub(super) fn agent_room_settings(self: &Arc<Self>, v: &Value) -> Result<(Value, String)> {
        let w = wanted(v, &["tint"])?;
        ensure!(w != Wanted::default(), "Nothing to change");
        let missing = self.apply_room(&w, v["tint"].as_str().filter(|t| tint_ok(t)))?;
        Ok((self.room_answer(missing)?, "settings".into()))
    }

    fn other_access(&self, target: Actor) -> Result<Access> {
        let (me, found) = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let st = s.status.lock();
            let g = st.group.as_ref().context("Not in a room")?;
            (st.role, person(g, target).map(|p| p.access))
        };
        let access = found.context("Nobody in the room has that role")?;
        ensure!(target != me, "Choose someone else");
        Ok(access)
    }

    /// `POST /room/person {target, action}`.
    pub(super) fn agent_person(self: &Arc<Self>, v: &Value) -> Result<(Value, String)> {
        let target: Actor = field(v, "target")?;
        let action = v["action"].as_str().unwrap_or_default();
        const ACTIONS: [&str; 9] = [
            "admit",
            "deny",
            "decks_on",
            "decks_off",
            "moderator",
            "member",
            "remove",
            "owner",
            "lead",
        ];
        ensure!(
            ACTIONS.contains(&action),
            "action is one of {}",
            ACTIONS.join(", ")
        );
        let access = self.other_access(target)?;
        type Done = fn(&View, Actor) -> bool;
        let (cmd, change, done): (&str, Value, Done) = match action {
            "admit" | "deny" => (
                "manage",
                json!({"action": "answer", "target": target, "accept": action == "admit"}),
                |g, t| !g.requests.contains(&t),
            ),
            "decks_on" => (
                "manage",
                json!({"action": "deck_access", "target": target, "enabled": true}),
                // Open control already gives every DJ every deck; the clock
                // records no grant then.
                |g, t| g.settings.controls_all(t),
            ),
            "decks_off" => (
                "manage",
                json!({"action": "deck_access", "target": target, "enabled": false}),
                |g, t| !g.settings.deck_grants.contains(&t),
            ),
            "moderator" => (
                "manage",
                json!({"action": "grant", "target": target}),
                |g, t| person(g, t).is_some_and(|p| p.access == Access::Moderator),
            ),
            "member" => (
                "manage",
                json!({"action": "revoke", "target": target}),
                |g, t| person(g, t).is_some_and(|p| p.access == Access::Member),
            ),
            "remove" => (
                "manage",
                json!({"action": "remove", "target": target, "expected": access}),
                |g, t| person(g, t).is_none(),
            ),
            "owner" => (
                "manage",
                json!({"action": "transfer", "target": target}),
                |g, t| person(g, t).is_some_and(|p| p.access == Access::Owner),
            ),
            "lead" => (
                "lead",
                json!({"action": "offer", "target": target}),
                |g, t| {
                    g.timing.leader == Some(t) || g.timing.proposal.is_some_and(|p| p.target == t)
                },
            ),
            _ => unreachable!(),
        };
        // The same check as `/do`: removing someone or handing over needs confirm.
        let request = json!({"cmd": cmd, "change": change, "confirm": v["confirm"]});
        self.agent_act(named(cmd, &request, Level::Full)?)?;
        let confirmed = self.room_until(Duration::from_secs(5), |st| {
            st.group.as_ref().is_some_and(|g| done(g, target))
        });
        let missing = if confirmed { vec![] } else { vec![action] };
        Ok((self.room_answer(missing)?, action.to_owned()))
    }

    /// `POST /room/leave {close?, force?}`. Closing ends the room for
    /// everyone first. Refused mid-set, as the window asks before leaving.
    pub(super) fn agent_leave(self: &Arc<Self>, v: &Value) -> Result<(Value, String)> {
        let object = v.as_object().context("Send a JSON object")?;
        ensure!(
            object.keys().all(|k| k == "close" || k == "force"),
            "Only close and force are allowed"
        );
        let flag = |key: &str| match &v[key] {
            Value::Null => Ok(false),
            Value::Bool(b) => Ok(*b),
            _ => Err(anyhow!("{key} is true or false")),
        };
        let (close, force) = (flag("close")?, flag("force")?);
        if !force {
            let mode = self.mode.lock();
            let s = mode.session()?;
            let st = s.status.lock().clone();
            let live = s.live.lock();
            leave_guard(&st, live.mix.board.decks.iter().any(|d| d.playing))?;
            unasked(&live).map_err(|e| anyhow!("{e}. Leaving with force: true saves it"))?;
        }
        if close {
            let generation = {
                let mode = self.mode.lock();
                let st = mode.session()?.status.lock();
                st.group
                    .as_ref()
                    .context("Not in a room")?
                    .timing
                    .generation
            };
            self.manage(json!({"action": "close_room", "generation": generation}))?;
            ensure!(
                self.room_until(Duration::from_secs(8), |st| st
                    .group
                    .as_ref()
                    .is_some_and(|g| g.ended.is_some())),
                "The room has not confirmed closing. Read GET /room before retrying"
            );
        }
        self.agent_act(json!({"cmd": "offline", "endShared": true}))?;
        Ok((
            self.room_view(true)?,
            if close { "close" } else { "leave" }.into(),
        ))
    }

    /// `POST /sharing {rules?, friends?}`: the Sharing panel's Save, read
    /// back. Trust a DJ by adding `{device, name, trusted: true}` from
    /// `GET /sharing` people to `friends`; share the whole library with
    /// rules such as `{scope: "all", audience: "room", browse: true, ...}`.
    pub(super) fn agent_sharing_save(self: &Arc<Self>, v: &Value) -> Result<(Value, String)> {
        let object = v
            .as_object()
            .context("Send {rules?, friends?, confirm?, confirm_downloads?}")?;
        ensure!(
            object.keys().any(|k| k == "rules" || k == "friends")
                && object.keys().all(|k| matches!(
                    k.as_str(),
                    "rules" | "friends" | "confirm" | "confirm_downloads"
                )),
            "Send rules, friends or both, as GET /sharing shows them"
        );
        let mut sharing = self.sharing.lock();
        let mut policy = sharing.agent_view(self)?;
        let rows = |x: &Value| x.as_array().cloned().unwrap_or_default();
        let drops = v.get("friends").is_some_and(|new| {
            let new = rows(new);
            rows(&policy["friends"]).iter().any(|old| {
                !new.iter().any(|f| {
                    f["device"] == old["device"] && (f["trusted"] == true || old["trusted"] != true)
                })
            })
        });
        ensure!(
            !drops || v["confirm"] == true,
            "This drops a friend or their trust. Send \"confirm\": true, as the DJ asked"
        );
        for key in ["rules", "friends"] {
            if let Some(x) = v.get(key) {
                policy[key] = x.clone();
            }
        }
        sharing.agent_save(
            self,
            json!({"rules": policy["rules"], "friends": policy["friends"]}),
            v["confirm_downloads"] == true,
        )?;
        let out = sharing.agent_view(self)?;
        drop(sharing);
        ACTING.set(true);
        self.agent
            .note_command(&json!({"cmd": "sharing", "action": "save"}));
        ACTING.set(false);
        Ok((out, "sharing saved".into()))
    }
}
