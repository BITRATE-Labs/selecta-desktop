//! The host prepares the audio. A saved cut stays playable even when its
//! marker is hidden, removed, or no longer a usable range.
use crate::catalog::{Cue, Edits, Notes, visible};
use crate::field;
use anyhow::{Context, Result, ensure};
use selecta_engine::{Actor, Change, Clip, Id, SampleCut};
use selecta_room::{Session, stage::sample_name as pad_name};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct Saved {
    pub name: String,
    pub cut: SampleCut,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker: Option<String>,
}

impl Saved {
    /// An edit may keep a link to a missing marker, but it can only make
    /// a new one from the exact range and name the DJ saw.
    pub fn link<'a>(
        &mut self,
        v: &Value,
        previous: Option<&Saved>,
        edits: Option<&'a Edits>,
        imported: impl Iterator<Item = &'a Cue>,
        notes: Option<&'a Notes>,
    ) -> Result<()> {
        if let Some(key) = v.get("unlink") {
            ensure!(
                previous == Some(self)
                    && self.marker.is_some()
                    && key.as_str() == self.marker.as_deref()
                    && self.cut == field(v, "cut")?,
                "The pad changed. Open it again"
            );
            self.marker = None;
            return Ok(());
        }
        let Some(key) = v["marker"].as_str().filter(|key| !key.is_empty()) else {
            self.marker = previous
                .filter(|p| p.cut == self.cut && p.name == self.name)
                .and_then(|p| p.marker.clone());
            return Ok(());
        };
        self.marker = Some(key.to_owned());
        if previous != Some(self) {
            let exact = self
                .target(edits, imported, notes)
                .is_some_and(|(cut, name)| {
                    cut == self.cut && (name.is_empty() || name == self.name)
                });
            if !exact {
                self.marker = None;
            }
        }
        Ok(())
    }

    /// Resolve the link on just this recording, leaving unlinked pads and
    /// missing sources untouched. A local marker with the same key wins.
    pub fn follow<'a>(
        &mut self,
        edits: Option<&'a Edits>,
        imported: impl Iterator<Item = &'a Cue>,
        notes: Option<&Notes>,
    ) -> bool {
        let Some((cut, name)) = self.target(edits, imported, notes) else {
            return false;
        };
        let changed = self.cut != cut;
        self.cut = cut;
        if !name.is_empty() && self.name != name {
            self.name = name;
            return true;
        }
        changed
    }

    fn target<'a>(
        &self,
        edits: Option<&'a Edits>,
        imported: impl Iterator<Item = &'a Cue>,
        notes: Option<&Notes>,
    ) -> Option<(SampleCut, String)> {
        let key = self.marker.as_deref()?;
        let marker = notes
            .and_then(|n| n.places.iter().find(|c| c.key == key))
            .or_else(|| visible(edits, imported).find(|c| c.key == key))?;
        let cut = SampleCut {
            start: marker.at.try_into().ok()?,
            end: marker.end?.try_into().ok()?,
            source: self.cut.source,
        };
        cut.valid().then(|| (cut, pad_name(&marker.name)))
    }
}

/// The file stores only the cut. A host restores its audio off the mixer.
#[derive(Serialize, Deserialize)]
pub struct Pad {
    #[serde(flatten)]
    pub saved: Saved,
    #[serde(skip)]
    prepared: Option<Sound>,
    #[serde(skip)]
    failed: bool,
}
pub type Pads = [Option<Pad>; 16];
type Sound = (SampleCut, Arc<Clip>);
impl Pad {
    pub fn pending(saved: Saved) -> Self {
        Self {
            saved,
            prepared: None,
            failed: false,
        }
    }
    /// Keep the previous cut playable until its replacement is ready.
    pub fn refresh(&mut self, saved: Saved) {
        if saved.cut != self.saved.cut {
            self.failed = false;
        }
        self.saved = saved;
    }
    pub fn retry(&mut self) {
        self.failed = false;
    }
    pub fn waiting(&self) -> bool {
        !self.failed
            && self
                .prepared
                .as_ref()
                .is_none_or(|(cut, _)| *cut != self.saved.cut)
    }
    pub fn sound(&self) -> Result<Sound> {
        ensure!(
            !self.failed,
            "Sample unavailable. Reopen the matching edit in Sampler"
        );
        self.prepared
            .clone()
            .context("Sample is loading. Press the pad again when ready")
    }
    /// A slow read must never replace a newer edit or a successful restore.
    pub fn restore(&mut self, cut: SampleCut, audio: impl FnOnce() -> Option<Arc<Clip>>) -> bool {
        if self.saved.cut == cut && (self.failed || self.waiting()) {
            let replaced = self.prepared.is_some();
            self.prepared = audio()
                .filter(|c| c.id == cut.id() && c.frames() == cut.frames() as usize)
                .map(|audio| (cut, audio));
            self.failed = self.prepared.is_none();
            return replaced;
        }
        false
    }
}

/// A local marker change can retire an old clip, never a room's cache.
pub fn trim(s: &Session, armed: impl FnOnce() -> Vec<SampleCut>) {
    if solo(s) {
        let cuts = armed();
        s.live.lock().mix.keep_samples(&cuts);
    }
}

pub fn armed(pads: &Pads) -> Vec<SampleCut> {
    pads.iter()
        .flatten()
        .filter_map(|p| p.prepared.as_ref().map(|(cut, _)| *cut))
        .collect()
}

pub fn solo(s: &Session) -> bool {
    let status = s.status.lock();
    status.role == Actor::Solo && status.group.is_none()
}

pub fn labels(pads: &Pads) -> Value {
    Value::Array(
        pads.iter()
            .enumerate()
            .filter_map(|(index, pad)| {
                let p = pad.as_ref()?;
                let mut label = json!({
                    "index": index, "name": p.saved.name, "cut": p.saved.cut,
                    "ready": p.prepared.is_some() && !p.waiting(), "failed": p.failed
                });
                if let Some(key) = &p.saved.marker {
                    label["marker"] = json!(key);
                }
                Some(label)
            })
            .collect(),
    )
}

/// Resolve a press against the room or the local rack, never both. The host
/// releases the rack lock before this function takes the mixer lock.
pub fn resolve(
    s: &Session,
    m: &mut Change,
    local: impl FnOnce(usize) -> Option<Result<Sound>>,
) -> Result<()> {
    m.cut = None;
    ensure!(
        m.value.abs() <= 16. && m.value.fract() == 0.,
        "Choose a pad"
    );
    if m.value <= 0. {
        return Ok(());
    }
    let i = m.value as usize - 1;
    {
        let status = s.status.lock();
        if let Some(group) = &status.group {
            if let Some(p) = group.samples.iter().find(|p| p.index == i) {
                ensure!(
                    !p.failed,
                    "Choose this sample again. Its source is unavailable"
                );
                ensure!(
                    p.ready,
                    "Sending the sample. Press the pad again when ready"
                );
                m.cut = Some(p.cut);
            }
            return Ok(());
        }
        if status.role != Actor::Solo {
            return Ok(());
        }
    }
    if let Some((cut, audio)) = local(i).transpose()? {
        let mut live = s.live.lock();
        if !live.mix.sample_ready(&cut) {
            live.mix.prepare_sample(cut, audio)?;
        }
        m.cut = Some(cut);
    }
    Ok(())
}

/// Prepare before locking the desk. Only a matching edit can supply a cut.
pub struct Edit {
    pub index: usize,
    pub pad: Option<Pad>,
    unlink: bool,
}
impl Edit {
    /// Unlink needs no source file. Check the key and cut against the saved
    /// pad again in Saved::link before committing the local edit.
    pub fn unlink(v: &Value, pads: &Pads) -> Result<Self> {
        ensure!(
            v["room"] != true && v["clear"] != true,
            "Choose a local pad"
        );
        let index: usize = field(v, "index")?;
        let pad = pads
            .get(index)
            .and_then(Option::as_ref)
            .context("Choose a linked pad")?;
        Ok(Self {
            index,
            pad: Some(Pad::pending(pad.saved.clone())),
            unlink: true,
        })
    }

    pub fn prepare(
        v: &Value,
        private: impl FnOnce(Id) -> bool,
        load: impl FnOnce(Id) -> Result<Arc<Clip>>,
    ) -> Result<Self> {
        let index: usize = field(v, "index")?;
        ensure!(index < 16, "Choose one of the 16 sampler pads");
        if v["clear"] == true {
            return Ok(Self {
                index,
                pad: None,
                unlink: false,
            });
        }
        let cut: SampleCut = field(v, "cut")?;
        if v["room"] == true && private(cut.source) {
            ensure!(
                v["confirm"] == true,
                "Confirm sharing this private cut with the room"
            );
        }
        let name = pad_name(&field::<String>(v, "name")?);
        ensure!(!name.is_empty(), "Give this pad a name");
        let clip = load(cut.source)?;
        let prepared = Some((cut, cut.extract(&clip)?));
        let saved = Saved {
            name,
            cut,
            marker: None,
        };
        Ok(Self {
            index,
            unlink: false,
            pad: Some(Pad {
                saved,
                prepared,
                failed: false,
            }),
        })
    }

    /// Room pads receive a copy. Local changes return to the host to save
    /// before installing, so a failed save cannot replace a playable pad.
    pub fn route(self, s: &Session, v: &Value) -> Result<Option<Self>> {
        if v["room"] == true {
            let sample = match self.pad {
                Some(p) => Some((
                    p.saved.cut,
                    p.prepared.context("Sample is loading")?.1,
                    p.saved.name,
                )),
                None => None,
            };
            s.assign_sample(self.index, field(v, "previous")?, sample)?;
            return Ok(None);
        }
        ensure!(solo(s), "Use the room sampler when connected");
        Ok(Some(self))
    }

    pub fn install(self, pads: &mut Pads) {
        if self.unlink {
            // A read might have finished during the save. Keep its result.
            if let Some(pad) = &mut pads[self.index] {
                pad.saved.marker = None;
            }
            return;
        }
        pads[self.index] = self.pad;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use selecta_engine::{Op, Output};

    #[test]
    fn sample_names_keep_long_titles_and_count_unicode_characters() {
        let name = "♫".repeat(119) + "🎧";
        assert_eq!(pad_name(&(name.clone() + "!")), name);
        assert_eq!(pad_name("  A/B Extended Version  "), "AB Extended Version");
    }

    #[test]
    fn only_an_exact_visible_range_can_make_a_link() -> Result<()> {
        let cue = Cue {
            key: "loop".into(),
            at: 1,
            end: Some(2),
            slot: Some(5),
            name: "abcdefghijklmnopqrstuvwxyzy0123456789".into(),
            ..Default::default()
        };
        let original = Saved {
            cut: SampleCut {
                source: Id([44; 32]),
                start: 1,
                end: 2,
            },
            name: pad_name(&cue.name),
            marker: None,
        };
        assert_eq!(original.name, cue.name);
        let link = |pad: &mut Saved| {
            pad.link(
                &json!({"marker":"loop"}),
                None,
                None,
                std::iter::once(&cue),
                None,
            )
        };
        let mut pad = original.clone();
        pad.cut.start = 0;
        link(&mut pad)?;
        assert_eq!(pad.marker, None);
        pad.cut = original.cut;
        pad.name = "Another name".into();
        link(&mut pad)?;
        assert_eq!(pad.marker, None);
        pad.name = original.name.clone();
        link(&mut pad)?;
        assert_eq!(pad.marker.as_deref(), Some("loop"));

        let mut edits = Edits::default();
        edits.hidden.insert(cue.key.clone());
        let moved = Cue {
            at: 0,
            end: Some(SampleCut::LIMIT as u64),
            name: "Moved".into(),
            ..cue.clone()
        };
        assert!(!pad.follow(Some(&edits), std::iter::once(&moved), None));
        edits.hidden.clear();
        edits.cues.push(Cue {
            slot: cue.slot,
            key: "other".into(),
            ..moved.clone()
        });
        assert!(!pad.follow(Some(&edits), std::iter::once(&moved), None));
        assert!(!pad.follow(None, std::iter::empty(), None));
        assert_eq!(pad.cut, original.cut);
        assert_eq!(pad.name, original.name);
        assert!(pad.follow(None, std::iter::once(&moved), None));
        assert_eq!(pad.cut.frames(), SampleCut::LIMIT);
        assert_eq!(pad.name, "Moved");
        let notes = Notes {
            places: vec![cue.clone()],
            ..Default::default()
        };
        assert!(pad.follow(None, std::iter::empty(), Some(&notes)));
        let previous = pad.clone();
        let unlink = |pad: &mut Saved, key: &str, cut: SampleCut| {
            pad.link(
                &json!({"unlink":key, "cut":cut}),
                Some(&previous),
                None,
                std::iter::empty(),
                None,
            )
        };
        assert!(unlink(&mut pad, "other", original.cut).is_err());
        assert!(
            unlink(
                &mut pad,
                "loop",
                SampleCut {
                    end: 3,
                    ..original.cut
                }
            )
            .is_err()
        );
        assert_eq!(pad, previous);
        unlink(&mut pad, "loop", original.cut)?;
        assert_eq!(pad, original);
        Ok(())
    }

    #[test]
    fn rapid_reassignments_only_hold_audio_until_the_press_has_finished() -> Result<()> {
        let s = Session::polled(Default::default(), Default::default(), Default::default());
        let source = Id([51; 32]);
        let clip = Clip::new(source, vec![[0.3; 2]; 256]);
        let mut sounds = Vec::new();
        for start in 0..128 {
            let cut = SampleCut {
                source,
                start,
                end: start + 16,
            };
            let audio = cut.extract(&clip)?;
            sounds.push(Arc::downgrade(&audio));
            let mut m = s.change(0, Op::Sample, 1.);
            resolve(&s, &mut m, |_| Some(Ok((cut, audio))))?;
            s.request(m)?;
            trim(&s, Vec::new);
            assert!(s.live.lock().mix.sample_ready(&cut));
            if start % 8 == 7 {
                s.pump();
                s.live.lock().render(&mut [Output::default(); 16]);
                trim(&s, Vec::new);
                assert!(!s.live.lock().mix.sample_ready(&cut));
                // The voice can still hold the most recent buffer.
                assert!(sounds.iter().filter(|s| s.strong_count() > 0).count() <= 1);
            }
        }
        let mut full = false;
        for _ in 0..2048 {
            if s.request(s.change(0, Op::Sample, 0.)).is_err() {
                full = true;
                break;
            }
        }
        assert!(full);
        let cut = SampleCut {
            source,
            start: 0,
            end: 1,
        };
        let mut m = s.change(0, Op::Sample, 1.);
        resolve(&s, &mut m, |_| Some(cut.extract(&clip).map(|c| (cut, c))))?;
        assert!(s.request(m).is_err());
        trim(&s, Vec::new);
        assert!(!s.live.lock().mix.sample_ready(&cut));
        Ok(())
    }

    #[test]
    fn a_press_at_the_swap_uses_the_cut_selected_at_press_time() -> Result<()> {
        let s = Session::polled(Default::default(), Default::default(), Default::default());
        let id = Id([1; 32]);
        let clip = Clip::new(id, vec![[0.25; 2]; 128]);
        let first = SampleCut {
            source: id,
            start: 0,
            end: 64,
        };
        let next = SampleCut {
            source: id,
            start: 64,
            end: 128,
        };
        let mut pads = Pads::default();
        let mut pad = Pad::pending(Saved {
            cut: first,
            name: "Pad".into(),
            marker: Some("cue".into()),
        });
        pad.restore(first, || first.extract(&clip).ok());
        pad.refresh(Saved {
            cut: next,
            ..pad.saved.clone()
        });
        let mut m = s.change(0, Op::Sample, 1.);
        resolve(&s, &mut m, |_| Some(pad.sound()))?;
        assert_eq!(m.cut, Some(first));
        s.request(m)?;
        assert!(pad.restore(next, || next.extract(&clip).ok()));
        pads[0] = Some(pad);
        trim(&s, || armed(&pads));
        s.pump();
        let mut output = [Output::default(); 64];
        s.live.lock().render(&mut output);
        assert!(output.iter().all(|f| f.sampler[0] > 0.));
        Ok(())
    }

    #[test]
    fn sampler_stops_and_invalid_edges_never_read_a_local_pad() -> Result<()> {
        let s = Session::polled(Default::default(), Default::default(), Default::default());
        let cut = SampleCut {
            source: Id([17; 32]),
            start: 0,
            end: 1,
        };
        for value in [
            0.,
            -0.,
            -1.,
            -16.,
            0.1,
            -0.1,
            16.1,
            17.,
            -17.,
            f64::NAN,
            f64::INFINITY,
        ] {
            let mut m = s.change(0, Op::Sample, value);
            m.cut = Some(cut);
            let hit = resolve(&s, &mut m, |_| panic!("Unexpected pad read"));
            assert_eq!(hit.is_ok(), matches!(value, 0. | -1. | -16.));
            assert!(m.cut.is_none());
        }
        for n in [1, 16] {
            let mut m = s.change(0, Op::Sample, n as f64);
            m.cut = Some(cut);
            resolve(&s, &mut m, |index| {
                assert_eq!(index, n - 1);
                None
            })?;
            assert_eq!(m.cut, None);
        }
        Ok(())
    }

    #[test]
    fn a_late_restore_cannot_undo_an_edit_or_a_success() -> Result<()> {
        let source = Id([12; 32]);
        let clip = Clip::new(source, vec![[0.3; 2]; 100]);
        let cut = SampleCut {
            source,
            start: 0,
            end: 50,
        };
        let mut pad = Pad::pending(Saved {
            name: "Start".into(),
            cut,
            marker: None,
        });
        pad.restore(SampleCut { start: 1, ..cut }, || panic!("Stale reply"));
        assert!(pad.waiting());
        pad.restore(cut, || None);
        assert!(pad.failed && !pad.waiting());
        let audio = cut.extract(&clip)?;
        pad.restore(cut, || Some(audio));
        pad.restore(cut, || panic!("Already prepared"));
        assert!(pad.prepared.is_some() && !pad.failed);
        assert_eq!(json!(pad), json!(pad.saved));
        Ok(())
    }

    #[test]
    fn a_pad_finishes_the_previous_cut_and_a_room_never_borrows_it() -> Result<()> {
        let s = Session::polled(Default::default(), Default::default(), Default::default());
        let source = Id([11; 32]);
        let signal = [[0.25; 2]; 256].into_iter().chain([[-0.25; 2]; 256]);
        let clip = Arc::new(Clip::new(source, signal.collect()));
        let mut pads = Pads::default();
        let mut block = [Output::default(); 64];
        let press = |pads: &Pads| -> Result<()> {
            let mut m = s.change(0, Op::Sample, 1.);
            resolve(&s, &mut m, |i| pads[i].as_ref().map(Pad::sound))?;
            s.request(m)?;
            s.pump();
            Ok(())
        };
        for start in [0, 256] {
            let cut = SampleCut {
                source,
                start,
                end: start + 256,
            };
            let v = json!({"index":0, "cut":cut, "name":"Part"});
            let edit = Edit::prepare(&v, |_| false, |_| Ok(clip.clone()))?;
            edit.route(&s, &v)?.unwrap().install(&mut pads);
            trim(&s, || armed(&pads));
            if start != 0 {
                s.live.lock().render(&mut block);
                assert!(block.iter().all(|f| f.sampler[0] > 0.));
            }
            press(&pads)?;
            s.live.lock().render(&mut block);
            let sign = if start == 0 { 1. } else { -1. };
            assert!(block.iter().all(|f| f.sampler[0] * sign > 0.));
        }
        s.status.lock().group = Some(Default::default());
        let mut m = s.change(0, Op::Sample, 1.);
        m.cut = Some(pads[0].as_ref().unwrap().saved.cut);
        resolve(&s, &mut m, |_| panic!("A room consulted the local rack"))?;
        assert_eq!(m.cut, None);
        let shared = SampleCut {
            source,
            start: 16,
            end: 64,
        };
        let room = |ready, failed| {
            s.status.lock().group.as_mut().unwrap().samples = vec![selecta_room::stage::RoomPad {
                index: 0,
                key: 1,
                name: "Room".into(),
                cut: shared,
                ready,
                failed,
            }];
        };
        room(false, false);
        assert!(resolve(&s, &mut m, |_| unreachable!()).is_err() && m.cut.is_none());
        room(false, true);
        assert!(resolve(&s, &mut m, |_| unreachable!()).is_err() && m.cut.is_none());
        room(true, false);
        resolve(&s, &mut m, |_| unreachable!())?;
        assert_eq!(m.cut, Some(shared));
        Ok(())
    }

    #[test]
    fn old_cuts_and_detached_links_keep_their_audio() {
        let old = json!({"name":"Part","cut":{"source":Id([4;32]),"start":123,"end":234}});
        let mut pad: Saved = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(json!(pad), old);
        let mut cue = Cue {
            key: "a".into(),
            at: 0,
            end: Some(430),
            name: "Opening".into(),
            ..Default::default()
        };
        assert!(!pad.follow(None, std::iter::once(&cue), None));
        pad.marker = Some("a".into());
        assert!(pad.follow(None, std::iter::once(&cue), None));
        assert_eq!(
            (pad.cut.start, pad.cut.end, pad.name.as_str()),
            (0, 430, "Opening")
        );
        assert!(!pad.follow(None, std::iter::once(&cue), None));
        let saved = pad.clone();
        for end in [
            None,
            Some(0),
            Some(SampleCut::LIMIT as u64 + 1),
            Some(u64::MAX),
        ] {
            cue.end = end;
            cue.name = "Changed".into();
            assert!(!pad.follow(None, std::iter::once(&cue), None));
            assert_eq!(pad, saved);
        }
        cue.end = Some(431);
        cue.name.clear();
        assert!(pad.follow(None, std::iter::once(&cue), None));
        assert_eq!(pad.name, "Opening");
        assert_eq!(serde_json::from_value::<Saved>(json!(pad)).unwrap(), pad);
    }
}
