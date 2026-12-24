//! Browser pads persist exact frame ranges. The page supplies audio from
//! its decoder worker, keeping only the editor source and assigned cuts.
use super::*;
use selecta_engine::take::Audition;

#[derive(Serialize, Deserialize)]
pub(super) struct Pad {
    name: String,
    cut: SampleCut,
    #[serde(skip)]
    prepared: Option<Arc<Clip>>,
    #[serde(skip)]
    failed: bool,
}

impl Desk {
    pub(super) fn sample_labels(&self) -> Value {
        Value::Array(self.shelf.lock().samples.iter().enumerate().filter_map(|(index, p)| {
            let p = p.as_ref()?;
            Some(json!({"index":index,"name":p.name,"cut":p.cut,"ready":p.prepared.is_some(),"failed":p.failed}))
        }).collect())
    }

    pub(super) fn sample_wanted(&self) -> Result<Vec<Id>> {
        self.session(|s| {
            let mut ids = s.wanted();
            // Let deck loads go first, then restore a single source at a time.
            if ids.is_empty()
                && s.status.lock().role == Actor::Solo
                && let Some(pad) = self
                    .shelf
                    .lock()
                    .samples
                    .iter()
                    .flatten()
                    .find(|p| !p.failed && p.prepared.is_none())
            {
                ids.push(pad.cut.source);
            }
            ids
        })
    }

    pub(super) fn restore_samples(&self, id: Id, clip: Option<&Clip>) {
        for p in self
            .shelf
            .lock()
            .samples
            .iter_mut()
            .flatten()
            .filter(|p| p.cut.source == id && p.prepared.is_none())
        {
            p.prepared = clip.and_then(|c| p.cut.extract(c).ok());
            p.failed = p.prepared.is_none();
        }
    }

    pub(super) fn resolve_sample(&self, s: &Session, m: &mut Change) -> Result<()> {
        m.cut = None;
        if m.value <= 0. {
            return Ok(());
        }
        ensure!(
            (1.0..=16.).contains(&m.value) && m.value.fract() == 0.,
            "Choose a pad"
        );
        let i = m.value as usize - 1;
        {
            let status = s.status.lock();
            if let Some(group) = &status.group {
                if let Some(pad) = group.samples.iter().find(|p| p.index == i) {
                    ensure!(
                        !pad.failed,
                        "Choose this sample again. Its source is unavailable"
                    );
                    ensure!(
                        pad.ready,
                        "Sending the sample. Press the pad again when ready"
                    );
                    m.cut = Some(pad.cut);
                }
                return Ok(());
            }
            if status.role != Actor::Solo {
                return Ok(());
            }
        }
        if let Some(saved) = &self.shelf.lock().samples[i] {
            ensure!(!saved.failed, "Reopen the original file in Sampler");
            let audio = saved
                .prepared
                .clone()
                .context("Sample is loading. Press the pad again when ready")?;
            let mut live = s.live.lock();
            if !live.mix.sample_ready(&saved.cut) {
                live.mix.prepare_sample(saved.cut, audio)?;
            }
            m.cut = Some(saved.cut);
        }
        Ok(())
    }

    fn source_clip(&self, id: Id) -> Option<Arc<Clip>> {
        self.sample_source
            .as_ref()
            .filter(|c| c.id == id)
            .cloned()
            .or_else(|| self.core.lib.cached(id))
            .or_else(|| {
                self.session(|s| {
                    s.live
                        .lock()
                        .mix
                        .clips
                        .iter()
                        .flatten()
                        .find(|c| c.id == id && c.frames() == c.data.len())
                        .cloned()
                })
                .ok()
                .flatten()
            })
    }

    pub(super) fn sample_command(&mut self, cmd: &str, v: &Value) -> Result<Value> {
        if cmd == "sample_cached" {
            return Ok(json!(self.source_clip(field(v, "id")?).is_some()));
        }
        if cmd == "sample_open" {
            let id = field(v, "id")?;
            let entry = self.core.lib.lookup(id)?;
            let clip = self
                .source_clip(id)
                .context("Open the original file again")?;
            let overview = clip.window_peaks(0, clip.frames())?;
            let frames = clip.frames();
            self.sample_source = Some(clip);
            return Ok(
                json!({"id":id,"title":entry.title,"artist":entry.artist,"marks":entry.marks,"frames":frames,"limit":SampleCut::LIMIT,"private":self.private(id),"overview":overview}),
            );
        }
        if cmd == "sample_wave" {
            let clip = self
                .source_clip(field(v, "id")?)
                .context("Reopen the sample source")?;
            return Ok(json!(
                clip.window_peaks(field(v, "start")?, field(v, "end")?)?
            ));
        }
        let mode = self.core.mode.lock();
        let s = mode.session()?;
        if cmd == "sample_stop" {
            if v["close"] == true {
                self.sample_source = None;
            }
            let mut live = s.live.lock();
            if live.audition.as_ref().is_some_and(Audition::is_sample) {
                live.audition = None;
            }
            return Ok(Value::Null);
        }
        let source = |cut: SampleCut| {
            self.sample_source
                .as_ref()
                .filter(|c| c.id == cut.source)
                .cloned()
                .context("Reopen the sample source")
        };
        if cmd == "sample_listen" {
            let cut: SampleCut = field(v, "cut")?;
            let separate: bool = field(v, "separate")?;
            ensure!(separate == self.separate, "Check the preview output again");
            let solo = s.status.lock().role == Actor::Solo;
            let mut live = s.live.lock();
            ensure!(
                separate || (solo && live.idle_for_preview()),
                "Preview needs separate headphones while playing, recording or in a room"
            );
            live.audition = Some(Audition::new(source(cut)?, cut, separate)?);
            return Ok(json!(separate));
        }
        let index: usize = field(v, "index")?;
        ensure!(index < 16, "Choose one of the 16 sampler pads");
        let sample = if v["clear"] == true {
            None
        } else {
            let cut: SampleCut = field(v, "cut")?;
            let protected = self.private(cut.source);
            if v["room"] == true && protected {
                ensure!(
                    v["confirm"] == true,
                    "Confirm sharing this private cut with the room"
                );
            }
            let clip = source(cut)?;
            let audio = cut.extract(&clip)?;
            let name = field::<String>(v, "name")?
                .trim()
                .chars()
                .filter(|c| !c.is_control() && !matches!(c, '/' | '\\'))
                .take(32)
                .collect::<String>();
            ensure!(!name.is_empty(), "Give this pad a name");
            Some((cut, audio, name))
        };

        if v["room"] == true {
            let previous: Option<u64> = field(v, "previous")?;
            s.assign_sample(index, previous, sample)?;
        } else {
            ensure!(
                s.status.lock().role == Actor::Solo,
                "Use the room sampler when connected"
            );
            let mut shelf = self.shelf.lock();
            shelf.samples[index] = sample.map(|(cut, audio, name)| Pad {
                name,
                cut,
                prepared: Some(audio),
                failed: false,
            });
            let armed: Vec<_> = shelf.samples.iter().flatten().map(|p| p.cut).collect();
            s.live.lock().mix.keep_samples(&armed);
            self.dirty.set(true);
        }
        Ok(Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cue_preview_checks_route_and_stays_out_of_master() -> Result<()> {
        let id = Id([11; 32]);
        let clip = Arc::new(Clip::new(id, vec![[0.2, 0.2]; 48000]));
        let mut desk = Desk::open(b"", b"", b"", b"[]")?;
        let rev = desk.session(|s| {
            let mut live = s.live.lock();
            live.mix.board.decks[0].id = id;
            live.mix.board.decks[0].length = clip.frames();
            live.mix.clips[0] = Some(clip);
            live.mix.board.decks[0].rev
        })?;
        let listen = json!({"cmd":"cue_listen","preview":{"side":0,"id":id,"rev":rev,
            "at":1000,"bpm":174.0,"token":123,"separate":true}});
        assert!(desk.request(listen.clone()).is_err());
        desk.request(json!({"cmd":"cue_route","separate":true}))?;
        desk.request(listen)?;
        desk.request(json!({"cmd":"cue_stop","token":122}))?;
        let block = desk.render(128, 0.);
        assert!(block[..256].iter().all(|x| *x == 0.));
        assert!(block[256..512].iter().any(|x| x.abs() > 0.001));
        assert!(block[512..].iter().all(|x| *x == 0.));
        desk.request(json!({"cmd":"cue_stop","token":123}))?;
        assert!(desk.session(|s| s.live.lock().audition.is_none())?);
        desk.request(
            json!({"cmd":"cue_listen","preview":{"side":0,"id":id,"rev":rev,
            "at":1000,"bpm":174.0,"token":124,"separate":true,"from_cursor":true}}),
        )?;
        desk.render(128, 0.);
        assert_eq!(
            desk.request(json!({"cmd":"cue_stop","token":124}))?,
            json!(1128)
        );
        Ok(())
    }

    #[test]
    fn sampler_edit_preview_trigger_restore_and_clear() -> Result<()> {
        let id = Id([7; 32]);
        let row = demo_entry(0, "Sample", id, 8192, 2048);
        let clip = Arc::new(Clip::new(id, vec![[0.3, 0.3]; 2048]));
        let mut desk = Desk::open(b"", b"", b"", b"[]")?;
        desk.request(json!({"cmd":"add_rows","rows":[row],"analyze":false}))?;
        desk.core.lib.remember(clip.clone());
        assert_eq!(
            desk.request(json!({"cmd":"sample_open","id":id}))?["frames"],
            2048
        );
        let cut = SampleCut {
            source: id,
            start: 100,
            end: 1900,
        };
        let preview = json!({"cmd":"sample_listen","cut":cut,"separate":false});
        assert!(
            desk.request(json!({"cmd":"sample_wave","id":id,"start":100,"end":1800}))?
                .as_array()
                .is_some_and(|a| !a.is_empty())
        );
        desk.shelf.lock().private.insert(id);
        let err = desk
            .request(json!({"cmd":"sample_edit","room":true,"index":8,"cut":cut,"name":"Shared"}))
            .unwrap_err();
        assert!(err.to_string().contains("Confirm sharing"));
        assert!(
            desk.request(json!({"cmd":"sample_listen","cut":cut,"separate":true}))
                .is_err()
        );
        desk.request(preview.clone())?;
        assert!(desk.session(|s| s.live.lock().audition.is_some())?);
        desk.request(json!({"cmd":"sample_stop"}))?;
        assert!(desk.session(|s| s.live.lock().audition.is_none())?);
        desk.request(preview.clone())?;
        desk.request(json!({"cmd":"stop_previews"}))?;
        assert!(desk.session(|s| s.live.lock().audition.is_none())?);
        desk.request(json!({"cmd":"sample_edit","index":8,"cut":cut,"name":" Test "}))?;
        desk.request(json!({"cmd":"sample_stop","close":true}))?;
        assert!(desk.sample_source.is_none());
        assert_eq!(desk.snapshot(false)["samples"][0]["name"], "Test");
        desk.request(json!({"cmd":"sample_open","id":id}))?;
        let hit = json!({"cmd":"control","change":Change::new(0,Op::Sample,9.)});
        desk.request(hit.clone())?;
        assert!(desk.render(1024, 0.).iter().any(|v| v.abs() > 0.001));
        assert!(desk.request(preview).is_err());
        let (_, bytes) = desk.store().unwrap();
        let mut desk = Desk::open(b"", b"", &bytes, b"[]")?;
        assert_eq!(desk.request(json!({"cmd":"wanted"}))?, json!([id]));
        desk.request(json!({"cmd":"refuse","id":id,"error":"Missing file"}))?;
        assert!(desk.request(hit.clone()).is_err());
        assert_eq!(desk.snapshot(false)["samples"][0]["failed"], true);
        desk.clip_begin(clip.data.len())?;
        desk.incoming
            .as_mut()
            .unwrap()
            .extend_from_slice(&clip.data);
        desk.clip_end(id, clip.peaks.as_flattened(), b"null")?;
        assert_eq!(desk.snapshot(false)["samples"][0]["ready"], true);
        desk.request(hit)?;
        desk.request(json!({"cmd":"sample_edit","index":8,"clear":true}))?;
        assert_eq!(desk.snapshot(false)["samples"], json!([]));
        Ok(())
    }
}
