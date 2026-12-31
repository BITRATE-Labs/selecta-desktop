//! The Windows outputs this computer remembers. A start opens them. What is
//! missing is replaced by the Windows default, so there is always sound, and
//! comes back by itself while nothing plays.
use super::*;

/// An empty master is the Windows default device.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Outputs {
    main: String,
    phones: String,
    pair: usize,
    speaker_cue: bool,
}
impl Outputs {
    /// What to remember after a change. An output that stays as it is now may
    /// stand in for a missing one, or be the Windows default.
    pub(super) fn chosen(&self, c: &Choice, now: &Choice) -> Self {
        let keep = |new: &String, open: &String, wanted: &String| {
            if new == open { wanted } else { new }.clone()
        };
        let own_pair = c.pair > 0 || c.speaker_cue;
        Self {
            main: keep(&c.main, &now.main, &self.main),
            phones: if own_pair {
                String::new()
            } else {
                keep(&c.phones, &now.phones, &self.phones)
            },
            pair: c.pair,
            speaker_cue: c.speaker_cue,
        }
    }
    fn choice(&self) -> Choice {
        Choice {
            main: self.main.clone(),
            phones: self.phones.clone(),
            pair: self.pair,
            speaker_cue: self.speaker_cue,
            ..Default::default()
        }
    }
    /// The closest to these outputs that the connected devices allow. Channel
    /// pairs and a speaker cue belong to their own master.
    fn fitted(&self, devices: &[String], default: &str) -> Self {
        let here = |name: &String| devices.contains(name);
        let mut fit = self.clone();
        if !self.main.is_empty() && !here(&self.main) {
            fit = Self {
                phones: self.phones.clone(),
                ..Default::default()
            };
        }
        let main = if fit.main.is_empty() {
            default
        } else {
            &fit.main
        };
        if !here(&fit.phones) || fit.phones == main {
            fit.phones.clear();
        }
        fit
    }
    /// Open them, or without the headphones, or the default output alone.
    /// Also returns what was connected and still did not open.
    pub(super) fn open<T>(&self, open: impl Fn(Choice) -> Result<T>) -> (Result<T>, Option<Self>) {
        let fit = connected().map_or_else(|_| self.clone(), |(all, main)| self.fitted(&all, &main));
        fit.open_fitted(open)
    }
    fn open_fitted<T>(self, open: impl Fn(Choice) -> Result<T>) -> (Result<T>, Option<Self>) {
        let first = open(self.choice());
        if first.is_ok() {
            return (first, None);
        }
        let master = Self {
            phones: String::new(),
            ..self.clone()
        };
        let opened = [master, Self::default()]
            .into_iter()
            .filter(|next| *next != self)
            .find_map(|next| open(next.choice()).ok());
        (opened.map_or(first, Ok), Some(self))
    }
    /// What is not open, for the screen. Empty when all of it is.
    pub(super) fn missing(&self, now: &Choice) -> String {
        let mut text = vec![];
        if !self.main.is_empty() && self.main != now.main {
            text.push(format!("{} not found. Playing on {}.", self.main, now.main));
        }
        if !self.phones.is_empty() && self.phones != now.phones {
            text.push(format!("{} not found. Headphones off.", self.phones));
        }
        text.join(" ")
    }
    /// Something else stands in for one of these outputs.
    pub(super) fn away(&self, now: &Status) -> bool {
        self.better(self, now)
    }
    /// Whether `fit` is closer to these outputs than what is open now.
    fn better(&self, fit: &Self, now: &Status) -> bool {
        let open = &now.choice;
        !now.running
            || !fit.main.is_empty() && fit.main != open.main
            || !fit.phones.is_empty() && (fit.phones != open.phones || !now.separate)
    }
}

/// The names of the connected outputs, and the default one.
fn connected() -> Result<(Vec<String>, String)> {
    let host = cpal::host_from_id(cpal::HostId::Wasapi)?;
    let all = outputs(&host)?.into_iter().map(|d| d.0.name).collect();
    let main = host.default_output_device().and_then(|d| d.name().ok());
    Ok((all, main.unwrap_or_default()))
}

/// Nothing a DJ or the audience could hear now.
pub(super) fn silent(route: &Route, controls: &Mutex<LocalControls>) -> bool {
    let source = route.lock().clone();
    let Source::Live(live) = source else {
        return false;
    };
    let l = live.lock();
    let previewing = l.audition.as_ref().is_some_and(|a| a.position().is_some())
        || l.drop_preview
            .as_ref()
            .is_some_and(|p| p.position().is_some())
        || l.clip.reader().strong_count() > 0;
    let local = controls.lock();
    !previewing
        && l.mix.board.sampler.mask == 0
        && !l.mix.board.decks.iter().any(|d| d.playing)
        && local.mic == 0
        && !local.mic_cue
}

/// Whether to reopen the remembered outputs. `refused` is what was connected
/// and did not open: it is tried again only after the devices change.
pub(super) fn wanted_back(
    wanted: &Outputs,
    route: &Route,
    status: &Mutex<Status>,
    controls: &Mutex<LocalControls>,
    refused: &mut Option<Outputs>,
) -> bool {
    {
        let now = status.lock();
        // A lost output is retried by itself, and a driver keeps its own.
        if now.continuing || now.choice.asio.is_some() || !wanted.away(&now) {
            return false;
        }
    }
    if !silent(route, controls) {
        return false;
    }
    let Ok((all, main)) = connected() else {
        return false;
    };
    if all.is_empty() {
        return false;
    }
    let fit = wanted.fitted(&all, &main);
    if refused.as_ref() == Some(&fit) {
        return false;
    }
    *refused = None;
    wanted.better(&fit, &status.lock())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn wanted() -> Outputs {
        Outputs {
            main: "Mixer".into(),
            phones: "Headset".into(),
            ..Default::default()
        }
    }
    fn names(all: &[&str]) -> Vec<String> {
        all.iter().map(ToString::to_string).collect()
    }
    fn playing_on(main: &str, phones: &str) -> Status {
        Status {
            running: true,
            separate: !phones.is_empty(),
            choice: Choice {
                main: main.into(),
                phones: phones.into(),
                ..Default::default()
            },
            ..Default::default()
        }
    }

    #[test]
    fn a_missing_device_is_replaced_and_named() {
        let w = wanted();
        let all = names(&["Mixer", "Headset", "Laptop"]);
        assert_eq!(w.fitted(&all, "Laptop"), w);
        // No master: the default, with the headphones still separate.
        let fit = w.fitted(&all[1..], "Laptop");
        assert_eq!((fit.main.as_str(), fit.phones.as_str()), ("", "Headset"));
        assert_eq!(
            w.missing(&playing_on("Laptop", "Headset").choice),
            "Mixer not found. Playing on Laptop."
        );
        // The headphones are the only thing left: the master goes there.
        assert_eq!(w.fitted(&all[1..], "Headset"), Outputs::default());
        let fit = w.fitted(&names(&["Mixer", "Laptop"]), "Laptop");
        assert_eq!((fit.main.as_str(), fit.phones.as_str()), ("Mixer", ""));
        assert_eq!(
            w.missing(&playing_on("Mixer", "").choice),
            "Headset not found. Headphones off."
        );
        // Neither a channel pair nor a cue follows to another master.
        let own = Outputs {
            main: "Mixer".into(),
            pair: 1,
            ..Default::default()
        };
        assert_eq!(own.fitted(&all[1..], "Laptop"), Outputs::default());
        assert_eq!(
            Outputs::default().missing(&playing_on("Laptop", "").choice),
            ""
        );
    }

    #[test]
    fn only_what_the_dj_changes_is_remembered() {
        let choice = |main: &str, phones: &str| playing_on(main, phones).choice;
        // Headphones chosen while the master is the Windows default.
        let first = Outputs::default().chosen(&choice("Laptop", "Headset"), &choice("Laptop", ""));
        assert_eq!(
            (first.main.as_str(), first.phones.as_str()),
            ("", "Headset")
        );
        // Other headphones while something stands in for the master.
        let w = wanted();
        let next = w.chosen(&choice("Laptop", "Buds"), &choice("Laptop", "Headset"));
        assert_eq!(
            (next.main.as_str(), next.phones.as_str()),
            ("Mixer", "Buds")
        );
        // Retry, and another master.
        assert_eq!(w.chosen(&choice("Laptop", ""), &choice("Laptop", "")), w);
        let next = w.chosen(&choice("", "Headset"), &choice("Laptop", "Headset"));
        assert_eq!((next.main.as_str(), next.phones.as_str()), ("", "Headset"));
        // A pair of the master replaces the headphones.
        let mut own = choice("Mixer", "");
        own.pair = 1;
        let next = w.chosen(&own, &choice("Mixer", ""));
        assert_eq!((next.phones.as_str(), next.pair), ("", 1));
    }

    #[test]
    fn a_start_always_ends_with_sound() {
        let w = wanted();
        let tried = Mutex::new(vec![]);
        let open = |works: &'static [(&str, &str)]| {
            tried.lock().clear();
            w.clone().open_fitted(|c| {
                let names = (c.main.clone(), c.phones.clone());
                let ok = works.contains(&(c.main.as_str(), c.phones.as_str()));
                tried.lock().push(names);
                ensure!(ok, "In use");
                Ok(c.main)
            })
        };
        let (opened, refused) = open(&[("Mixer", "Headset")]);
        assert_eq!((opened.unwrap().as_str(), refused), ("Mixer", None));
        let (opened, refused) = open(&[("Mixer", ""), ("", "")]);
        assert_eq!(
            (opened.unwrap().as_str(), refused),
            ("Mixer", Some(w.clone()))
        );
        let (opened, _) = open(&[("", "")]);
        assert_eq!(opened.unwrap(), "");
        assert_eq!(tried.lock().len(), 3);
        assert!(open(&[]).0.is_err());
    }

    #[test]
    fn a_device_that_returns_is_better_only_when_it_is_not_open() {
        let w = wanted();
        assert!(w.better(&w, &playing_on("Laptop", "Headset")));
        assert!(w.better(&w, &playing_on("Mixer", "")));
        assert!(!w.better(&w, &playing_on("Mixer", "Headset")));
        // Headphones that went away and came back.
        let mut lost = playing_on("Mixer", "Headset");
        lost.separate = false;
        assert!(w.better(&w, &lost));
        // Still missing: nothing to gain by reopening the default.
        let fit = w.fitted(&names(&["Laptop"]), "Laptop");
        assert!(!w.better(&fit, &playing_on("Laptop", "")));
        // Nothing chosen: whatever is open is right.
        let none = Outputs::default();
        assert!(!none.better(&none, &playing_on("Laptop", "")));
        assert!(none.better(&none, &Status::default()));
    }
}
