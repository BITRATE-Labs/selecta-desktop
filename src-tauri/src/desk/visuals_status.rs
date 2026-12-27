//! One answer to "are the visuals on screen?", for the title bar and agents.
//! It joins what each Stage page says about itself with what OBS says about
//! its sources. It never claims more: a source that is covered, cropped or
//! transparent in OBS still counts as on screen.
use super::*;
use std::time::{Duration, Instant};

fn seconds(n: u64) -> Duration {
    Duration::from_secs(n)
}
/// A fault shows after this long in a row, and goes after the shorter one.
const FAULT: u64 = 5;
const SETTLE: u64 = 2;
/// Pages need a moment after Stage starts or the computer wakes.
const GRACE: u64 = 20;
/// Polls are at most 2.5 seconds apart, or a few more while OBS hangs.
const SLEPT: u64 = 15;
/// No paint for this long is frozen. Pages report once a second.
const STILL: u64 = 3;
/// Media may take 15 seconds to load. FAULT comes on top.
const LOADING: u64 = 15;

/// The venue pages, as `simple` and `orbit` in an address. None is a layout file.
pub(super) type Venue = Option<usize>;
pub(super) const VENUES: [&str; 2] = ["simple", "orbit"];
const NAMES: [&str; 2] = ["Full frame", "Orbit"];
pub(super) fn venue(query: &str) -> Venue {
    let name = field_of(query, "live")?;
    VENUES.iter().position(|v| *v == name)
}
pub(super) fn field_of<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query
        .split('&')
        .find_map(|q| q.split_once('=').filter(|(k, _)| *k == key))
        .map(|(_, v)| v)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Picture {
    #[default]
    Loading,
    Scene,
    Nothing,
    NoData,
    Test,
    Error,
}

impl Picture {
    fn reported(query: &str) -> Option<Self> {
        Some(match field_of(query, "picture")? {
            "loading" => Picture::Loading,
            "scene" => Picture::Scene,
            "nothing" => Picture::Nothing,
            "nodata" => Picture::NoData,
            "test" => Picture::Test,
            "error" => Picture::Error,
            _ => return None,
        })
    }
}

/// One open Stage page. The app's own previews are not counted.
#[derive(Clone, Debug)]
pub(super) struct Page {
    pub serial: u64,
    /// Empty for a page from before pages reported on themselves.
    pub id: String,
    pub obs: bool,
    /// Selecta's own drawing, sent through Spout. Nobody opened it.
    pub spout: bool,
    pub venue: Venue,
    pub painted: Instant,
    /// Its reports can't get through now, so silence says nothing.
    pub mute: bool,
    pub picture: Picture,
    /// The live scene it shows, and the one its Director would take next.
    pub scenes: [Option<String>; 2],
    pub take: u64,
    pub visible: Option<bool>,
    pub active: Option<bool>,
    pub streaming: Option<bool>,
    pub recording: Option<bool>,
}
impl Page {
    pub fn open(serial: u64, query: &str) -> Self {
        Self {
            serial,
            id: page_id(query).unwrap_or_default().into(),
            obs: field_of(query, "host") == Some("obs"),
            spout: field_of(query, "host") == Some("spout"),
            venue: venue(query),
            painted: Instant::now(),
            mute: false,
            picture: Picture::Loading,
            scenes: [None, None],
            take: 0,
            visible: None,
            active: None,
            streaming: None,
            recording: None,
        }
    }
    fn still(&self, now: Instant) -> bool {
        !self.mute && now.saturating_duration_since(self.painted) > seconds(STILL)
    }
    /// A page's report on itself. Only these words are accepted.
    pub fn report(&mut self, query: &str) -> Option<()> {
        let flag = |key| match field_of(query, key) {
            Some("1") => Some(Some(true)),
            Some("0") => Some(Some(false)),
            None => Some(None),
            _ => None,
        };
        let picture = Picture::reported(query)?;
        let paints: u32 = field_of(query, "paints")?.parse().ok()?;
        let take = field_of(query, "take")?.parse().ok()?;
        let [visible, active, streaming, recording] = [
            flag("visible")?,
            flag("active")?,
            flag("streaming")?,
            flag("recording")?,
        ];
        let scenes = reported_scenes(query)?;
        self.scenes = scenes;
        if paints > 0 {
            self.painted = Instant::now();
        }
        (self.picture, self.take) = (picture, take);
        (self.visible, self.active) = (visible, active);
        (self.streaming, self.recording) = (streaming, recording);
        Some(())
    }
    /// What the app's own previews follow, while this page goes out.
    pub fn leads(&self) -> Option<Value> {
        let [Some(scene), next] = &self.scenes else {
            return None;
        };
        ((self.obs || self.spout) && self.painted.elapsed() < seconds(STILL))
            .then(|| json!({"scene":scene,"next":next}))
    }
}

fn reported_scenes(query: &str) -> Option<[Option<String>; 2]> {
    let mut scenes = [None, None];
    for (to, key) in scenes.iter_mut().zip(["scene", "next"]) {
        if let Some(id) = field_of(query, key) {
            *to = Some(stage::layout_name(id).then(|| id.to_owned())?);
        }
    }
    Some(scenes)
}

pub(super) fn page_id(query: &str) -> Option<&str> {
    field_of(query, "page")
        .filter(|s| (8..=32).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// One source in OBS that shows the visuals.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Source {
    pub venue: Venue,
    /// False when it still has an address Selecta no longer uses.
    pub current: bool,
    /// Selecta's own, set to one look instead of what the DJ sends.
    pub fixed: bool,
    /// Selecta's own, by its name.
    pub mine: bool,
    /// Gets Selecta's own drawing through Spout. Otherwise a browser source.
    pub spout: bool,
    /// Left in OBS by a switch between those two, for the way back.
    pub parked: bool,
    /// In OBS's Program picture.
    pub active: bool,
    /// Somewhere on the OBS screen, such as its preview.
    pub showing: bool,
    /// In the live scene but not in its picture.
    pub hidden: bool,
}
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Obs {
    pub sources: Vec<Source>,
    /// The ids of the active Spout sources, for each of `VENUES`.
    pub sent: [Vec<String>; 2],
    pub recording: bool,
}
#[derive(Clone, Default)]
pub(super) struct Numbers {
    pub server: bool,
    pub pages: Vec<Page>,
    /// An OBS page was turned away just now because too many are open.
    pub refused: bool,
    /// None while Selecta has no connection to OBS.
    pub obs: Option<Obs>,
    /// The state from `Watch` in obs_control.rs.
    pub stream: String,
    /// The revision last taken for each venue.
    pub shows: [Option<u64>; 2],
    /// Whether Selecta sends each venue. None if it is not asked to.
    pub sending: [Option<bool>; 2],
    /// Sent, and OBS shows nothing of it.
    pub blank: [bool; 2],
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum State {
    #[default]
    Off,
    Ready,
    InObs,
    OnAir,
    NotShowing,
}
use State::*;
/// The first that applies is the one shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Kind {
    Off,
    Limit,
    OldLook,
    Sender,
    Card,
    Address,
    NoPage,
    Frozen,
    Layout,
    NoData,
    NothingTaken,
    OldScene,
    Test,
    Hidden,
    Lost,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
struct Pages {
    obs: usize,
    browser: usize,
    /// Opened by an earlier version, so nothing more is known about them.
    older: usize,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub(super) struct Status {
    pub state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<Kind>,
    pub serious: bool,
    pub text: String,
    #[serde(rename = "do", skip_serializing_if = "Option::is_none")]
    pub action: Option<&'static str>,
    /// Milliseconds since 1970.
    pub since: u64,
    pub checked: u64,
    pub streaming: bool,
    pages: Pages,
}
/// What the numbers say right now, before any patience.
struct Look {
    state: State,
    kind: Option<Kind>,
    text: String,
    action: Option<&'static str>,
}
fn plain(state: State, text: &str) -> Look {
    Look {
        state,
        kind: None,
        text: text.into(),
        action: None,
    }
}
fn fault(kind: Kind, venue: Venue) -> Look {
    let (text, action) = match kind {
        Kind::Off => ("Visuals are off, but OBS is using them", "Start visuals"),
        Kind::Limit => (
            "Too many visuals pages are open",
            "Close other visuals pages",
        ),
        Kind::Address => ("OBS has an old visuals address", "Press Repair"),
        Kind::OldLook => ("OBS shows an old look", "Press Repair"),
        Kind::Sender => ("Selecta is not sending the picture", "Use the web page"),
        Kind::Card => ("OBS uses another graphics card", "Use the web page"),
        Kind::NoPage => (
            "OBS can’t load the visuals page",
            "Refresh the source in OBS",
        ),
        Kind::Frozen => (
            "The visuals page in OBS is frozen",
            "Refresh the source in OBS",
        ),
        Kind::Layout => (
            "The layout can’t be drawn",
            "Check the layout file in the Stage folder",
        ),
        Kind::NoData => ("Visuals lost contact with Selecta", "Restart Stage"),
        Kind::NothingTaken => {
            let name = venue.map_or("the visuals", |v| NAMES[v]);
            return Look {
                state: NotShowing,
                kind: Some(kind),
                text: format!("OBS shows {name}, but nothing was sent there"),
                action: Some("Press Take"),
            };
        }
        Kind::OldScene => ("The last Take has not reached OBS", "Press Take again"),
        Kind::Test => (
            "A test pattern is showing",
            "Remove test=1 from the address in OBS",
        ),
        Kind::Hidden => ("Hidden in OBS", "Show the source in OBS"),
        Kind::Lost => ("Lost contact with OBS while streaming", "Check OBS"),
    };
    Look {
        state: NotShowing,
        kind: Some(kind),
        text: text.into(),
        action: Some(action),
    }
}

/// How long the same kind of answer has been coming in.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Class {
    Off,
    Ready,
    Showing,
    Fault,
}
#[derive(Default)]
pub(super) struct Judge {
    shown: Option<Status>,
    run: Option<(Class, Instant)>,
    /// Stage was on, and when the last answer was given.
    before: Option<(bool, Instant)>,
    quiet_until: Option<Instant>,
    /// Pages that miss the last Take, by serial: what they show, since when.
    behind: HashMap<u64, (u64, Instant)>,
    /// OBS was streaming the visuals when it last answered.
    aired: bool,
}
impl Judge {
    pub fn status(&self) -> Option<Status> {
        self.shown.clone()
    }
    pub fn judge(&mut self, n: &Numbers, now: Instant, at: u64) -> Status {
        self.check_clock(n, now);
        self.check_takes(n, now);
        let (streaming, busy) = activity(n);
        let look = self.look(n, now, streaming, busy);

        if look.state == OnAir {
            self.aired = true;
        } else if n.obs.is_some() && (!busy || matches!(look.state, Off | Ready))
            || n.pages.iter().any(|p| p.streaming == Some(false))
        {
            // Not for a fault: a crash takes the page first, then OBS.
            self.aired = false;
        }
        let old = self.shown.take();
        let mut next = self.settle(look, now, old.as_ref());
        // A word that is being held still follows the stream.
        if matches!(next.state, InObs | OnAir) {
            next.state = if streaming { OnAir } else { InObs };
        }
        next.serious = next.state == NotShowing
            && match next.kind {
                Some(Kind::Hidden) => false,
                Some(Kind::Lost) => true,
                _ => busy,
            };
        next.since = old
            .filter(|s| (s.state, s.kind) == (next.state, next.kind))
            .map_or(at, |s| s.since);
        next.checked = at;
        next.streaming = streaming;
        next.pages = Pages::count(&n.pages);
        self.shown = Some(next.clone());
        next
    }

    fn check_clock(&mut self, n: &Numbers, now: Instant) {
        let fresh = match self.before {
            Some((server, last)) => (n.server && !server) || now - last > seconds(SLEPT),
            None => true,
        };
        if fresh {
            self.quiet_until = Some(now + seconds(GRACE));
            self.run = None;
            // A good word from before is not known to be true now.
            self.shown.take_if(|s| s.state != NotShowing);
        }
        self.before = Some((n.server, now));
    }

    fn check_takes(&mut self, n: &Numbers, now: Instant) {
        // Counted from the first Take a page missed: new ones do not reset it.
        let before = std::mem::take(&mut self.behind);
        for p in &n.pages {
            let show = p.venue.and_then(|v| n.shows[v]);
            if show.is_some_and(|revision| revision != p.take) {
                let same = before
                    .get(&p.serial)
                    .filter(|(take, _)| *take == p.take && !p.mute);
                let since = same.map_or(now, |b| b.1);
                self.behind.insert(p.serial, (p.take, since));
            }
        }
    }

    fn settle(&mut self, look: Look, now: Instant, old: Option<&Status>) -> Status {
        let class = match look.state {
            Off => Class::Off,
            Ready => Class::Ready,
            InObs | OnAir => Class::Showing,
            NotShowing => Class::Fault,
        };
        let since = match self.run {
            Some((c, since)) if c == class => since,
            _ => self.run.insert((class, now)).1,
        };
        let was = old.map_or(Off, |s| s.state);
        let wait = match (was, class) {
            (NotShowing, Class::Fault) | (_, Class::Off) => 0,
            (_, Class::Fault) => FAULT,
            (NotShowing, _) | (InObs | OnAir, Class::Ready) => SETTLE,
            _ => 0,
        };
        let early = class == Class::Fault
            && was != NotShowing
            && self.quiet_until.is_some_and(|until| now < until);
        if now - since >= seconds(wait) && !early {
            Status {
                state: look.state,
                kind: look.kind,
                text: look.text,
                action: look.action,
                ..Status::default()
            }
        } else {
            match old.cloned() {
                Some(s) if s.state != Off => s,
                _ => Status {
                    state: Ready,
                    text: "Checking OBS.".into(),
                    ..Status::default()
                },
            }
        }
    }

    fn look(&self, n: &Numbers, now: Instant, streaming: bool, busy: bool) -> Look {
        let sources = n.obs.as_ref().map_or(&[][..], |o| &o.sources);
        let used = || sources.iter().filter(|s| s.active);
        if !n.server {
            return if used().next().is_some() && busy {
                fault(Kind::Off, None)
            } else {
                plain(Off, "")
            };
        }
        // The connection broke, and no page can say that OBS still streams.
        if n.obs.is_none() && n.stream == "lost" && self.aired && !streaming {
            return fault(Kind::Lost, None);
        }
        if used().any(|s| s.fixed) {
            return fault(Kind::OldLook, None);
        }
        if let Some(problem) = sender_fault(n, sources) {
            return problem;
        }
        let pages = ObsPages::new(n, sources, now);
        let unknown = match pages.missing(n.refused) {
            Ok(unknown) => unknown,
            Err(kind) => return fault(kind, None),
        };
        let live = pages.live(n, sources);
        if let Some(problem) = self.first_fault(&live, now) {
            return problem;
        }
        if unknown {
            return plain(Ready, OLDER);
        }
        if live.is_empty() {
            return pages.idle(n, sources);
        }
        live_picture(&live, streaming)
    }

    fn first_fault(&self, live: &[&Page], now: Instant) -> Option<Look> {
        let pictured = |want| move |p: &&&Page| p.picture == want;
        let late = |p: &&&Page| {
            let since = self.behind.get(&p.serial);
            since.is_some_and(|(_, since)| now - *since > seconds(LOADING))
        };
        [
            (Kind::Frozen, live.iter().find(|p| !p.spout && p.still(now))),
            (Kind::Layout, live.iter().find(pictured(Picture::Error))),
            (Kind::NoData, live.iter().find(pictured(Picture::NoData))),
            (
                Kind::NothingTaken,
                live.iter().find(pictured(Picture::Nothing)),
            ),
            (Kind::OldScene, live.iter().find(late)),
            (Kind::Test, live.iter().find(pictured(Picture::Test))),
        ]
        .into_iter()
        .find_map(|(kind, page)| Some(fault(kind, page?.venue)))
    }
}

impl Pages {
    fn count(pages: &[Page]) -> Self {
        let mut counts = Self::default();
        for p in pages {
            *match p {
                p if p.spout => continue,
                p if p.id.is_empty() => &mut counts.older,
                p if p.obs => &mut counts.obs,
                _ => &mut counts.browser,
            } += 1;
        }
        counts
    }
}

fn live_picture(live: &[&Page], streaming: bool) -> Look {
    if !live.iter().all(|p| p.picture == Picture::Scene) {
        plain(Ready, "The scene is loading in OBS.")
    } else if streaming {
        plain(OnAir, "")
    } else {
        plain(InObs, "")
    }
}

fn activity(n: &Numbers) -> (bool, bool) {
    let from_page =
        |f: fn(&Page) -> Option<bool>| n.pages.iter().filter(|p| p.obs).any(|p| f(p) == Some(true));
    let streaming = matches!(n.stream.as_str(), "live" | "dropping")
        || n.obs.is_none() && from_page(|p| p.streaming);
    let busy = streaming
        || n.obs.is_some() && matches!(n.stream.as_str(), "stalled" | "reconnecting")
        || n.obs.as_ref().is_some_and(|o| o.recording)
        || from_page(|p| p.recording);
    (streaming, busy)
}

fn sender_fault(n: &Numbers, sources: &[Source]) -> Option<Look> {
    for venue in sources
        .iter()
        .filter(|s| s.active && s.spout)
        .filter_map(|s| s.venue)
    {
        if n.sending[venue] != Some(true) {
            return Some(fault(Kind::Sender, Some(venue)));
        }
        if n.blank[venue] {
            return Some(fault(Kind::Card, Some(venue)));
        }
    }
    None
}

const OLDER: &str = "OBS has an older page open. Refresh the source in OBS.";
struct ObsPages<'a> {
    inside: Vec<&'a Page>,
    web: Vec<&'a Source>,
    older: bool,
    now: Instant,
}

impl<'a> ObsPages<'a> {
    fn new(n: &'a Numbers, sources: &'a [Source], now: Instant) -> Self {
        let inside: Vec<&Page> = n
            .pages
            .iter()
            .filter(|p| p.obs && !p.id.is_empty())
            .collect();
        let older = n.pages.iter().any(|p| p.id.is_empty());
        let web: Vec<&Source> = sources.iter().filter(|s| !s.spout).collect();
        Self {
            inside,
            web,
            older,
            now,
        }
    }

    fn missing(&self, refused: bool) -> Result<bool, Kind> {
        let inside = &self.inside;
        // A source on screen with no page behind it.
        let bare: Vec<&&Source> = self
            .web
            .iter()
            .filter(|s| s.active)
            .filter(|s| !s.current || !inside.iter().any(|p| p.venue == s.venue))
            .collect();
        if bare.is_empty() {
            return Ok(false);
        }
        if bare.iter().any(|s| s.current) && refused {
            return Err(Kind::Limit);
        }
        if bare.iter().any(|s| !s.current) {
            return Err(Kind::Address);
        }
        if !self.older {
            return Err(Kind::NoPage);
        }
        Ok(true)
    }

    // OBS tells a page where it is only when that changes. With copies of
    // a source, the ones OBS hides do not draw, and that is no fault.
    fn copy(&self, p: &Page) -> bool {
        let Self { web, inside, .. } = self;
        let shown = |s: &&&Source| s.current && s.venue == p.venue && (s.active || s.showing);
        let drawing = inside
            .iter()
            .filter(|o| o.venue == p.venue && !o.still(self.now));
        p.active.is_none()
            && p.still(self.now)
            && drawing.count() >= web.iter().filter(shown).count()
    }
    // OBS answers for a source it knows. Otherwise the page's own word.
    fn live(&self, n: &'a Numbers, sources: &[Source]) -> Vec<&'a Page> {
        let Self { web, inside, .. } = self;
        let mut live: Vec<&Page> = inside
            .iter()
            .filter(|p| {
                let mut known = web.iter().filter(|s| s.current && s.venue == p.venue);
                if known.clone().next().is_none() {
                    return p.active == Some(true);
                }
                known.any(|s| s.active)
                    && !self.copy(p)
                    && (p.active != Some(false)
                        || inside
                            .iter()
                            .all(|o| o.venue != p.venue || o.active == Some(false)))
            })
            .copied()
            .collect();
        // Selecta's own page cannot know where OBS has its picture. That it
        // still draws is in `sending`.
        let sent = |p: &&Page| {
            p.spout
                && sources
                    .iter()
                    .any(|s| s.active && s.spout && s.venue == p.venue)
        };
        live.extend(n.pages.iter().filter(sent));
        live
    }

    fn idle(&self, n: &Numbers, sources: &[Source]) -> Look {
        let inside = &self.inside;
        if sources.iter().any(|s| s.hidden) {
            return fault(Kind::Hidden, None);
        }
        let known = |f: fn(&Page) -> bool| inside.iter().any(|p| f(p));
        plain(
            Ready,
            if sources.iter().any(|s| s.showing) {
                "In OBS preview only."
            } else if !sources.is_empty() {
                "Another scene is live in OBS."
            } else if known(|p| p.visible == Some(true) && p.active == Some(false)) {
                "In OBS preview only."
            } else if known(|p| p.active == Some(false)) {
                "Not in OBS’s live picture."
            } else if n.refused {
                "Too many visuals pages are open. Close one."
            } else if self.older {
                OLDER
            } else if !inside.is_empty() {
                if n.obs.is_some() {
                    "Open in OBS."
                } else {
                    "Open in OBS. Connect OBS to see if it is on screen."
                }
            } else {
                disconnected(n)
            },
        )
    }
}

fn disconnected(n: &Numbers) -> &'static str {
    if n.pages.iter().any(|p| !p.obs && !p.spout) {
        "Open in a browser."
    } else if n.obs.is_some() {
        "Not in OBS yet. Press Add to OBS."
    } else if !matches!(n.stream.as_str(), "" | "lost" | "stopped") {
        "Checking OBS."
    } else if n.sending.contains(&Some(true)) {
        "Sending to Spout. OBS is not connected."
    } else {
        "OBS is closed or not connected."
    }
}

#[cfg(test)]
mod tests;
