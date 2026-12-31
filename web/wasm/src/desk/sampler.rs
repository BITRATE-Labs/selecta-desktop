//! Browser pads persist exact frame ranges. The page supplies audio from
//! its decoder worker, keeping only the editor source and assigned cuts.
use super::*;
pub(super) use selecta_desk::samples::Pad;
use selecta_desk::samples::{self, Edit};
use selecta_engine::take::Audition;

impl Shelf {
    pub(super) fn follow(&mut self) {
        for pad in self
            .samples
            .iter_mut()
            .flatten()
            .filter(|p| p.saved.marker.is_some())
        {
            let id = pad.saved.cut.source;
            let mut saved = pad.saved.clone();
            if saved.follow(
                self.local.get(&id),
                self.virtualdj.cues(id).iter(),
                self.notes.get(&id.to_string()),
            ) {
                pad.refresh(saved);
            }
        }
    }
}

impl Desk {
    pub(super) fn sample_labels(&self) -> Value {
        samples::labels(&self.shelf.lock().samples)
    }

    pub(super) fn sample_wanted(&self) -> Result<Vec<Id>> {
        self.session(|s| {
            let mut ids = s.wanted();
            // Let deck loads go first, then restore a single source at a time.
            if ids.is_empty()
                && samples::solo(s)
                && let Some(pad) = self
                    .shelf
                    .lock()
                    .samples
                    .iter()
                    .flatten()
                    .find(|p| p.waiting())
            {
                ids.push(pad.saved.cut.source);
            }
            ids
        })
    }

    pub(super) fn restore_samples(&self, id: Id, clip: Option<&Clip>) {
        let mut replaced = false;
        for p in self
            .shelf
            .lock()
            .samples
            .iter_mut()
            .flatten()
            .filter(|p| p.saved.cut.source == id)
        {
            let cut = p.saved.cut;
            replaced |= p.restore(cut, || clip.and_then(|c| cut.extract(c).ok()));
        }
        if replaced {
            let _ =
                self.session(|s| samples::trim(s, || samples::armed(&self.shelf.lock().samples)));
        }
    }

    pub(super) fn resolve_sample(&self, s: &Session, m: &mut Change) -> Result<()> {
        samples::resolve(s, m, |i| {
            self.shelf.lock().samples[i].as_ref().map(Pad::sound)
        })
    }

    pub(super) fn source_clip(&self, id: Id) -> Option<Arc<Clip>> {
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
                json!({"id":id,"title":entry.title,"artist":entry.artist,"marks":entry.marks,"has_grid":entry.gridded(),"frames":frames,"limit":SampleCut::LIMIT,"private":self.private(id),"overview":overview}),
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
        let source = |id: Id| {
            self.sample_source
                .as_ref()
                .filter(|c| c.id == id)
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
                "Preview needs separate headphones while playing or in a room"
            );
            live.audition = Some(Audition::new(source(cut.source)?, cut, separate)?);
            return Ok(json!(separate));
        }
        let edit = if v.get("unlink").is_some() {
            Edit::unlink(v, &self.shelf.lock().samples)?
        } else {
            Edit::prepare(v, |id| self.private(id), source)?
        };
        if let Some(mut edit) = edit.route(s, v)? {
            let mut shelf = self.shelf.lock();
            if let Some(pad) = &mut edit.pad {
                let id = pad.saved.cut.source;
                pad.saved.link(
                    v,
                    shelf.samples[edit.index].as_ref().map(|p| &p.saved),
                    shelf.local.get(&id),
                    shelf.virtualdj.cues(id).iter(),
                    shelf.notes.get(&id.to_string()),
                )?;
            }
            edit.install(&mut shelf.samples);
            samples::trim(s, || samples::armed(&shelf.samples));
            self.dirty.set(true);
        }
        Ok(Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn desk_with_range(id: Id) -> Result<(Desk, Arc<Clip>)> {
        let signal = [[0.25; 2]; 512].into_iter().chain([[-0.25; 2]; 512]);
        let clip = Arc::new(Clip::new(id, signal.collect()));
        let mut desk = Desk::open(b"", b"", b"", b"[]")?;
        let row = demo_entry(0, "Range", id, 4096, 1024);
        desk.request(json!({"cmd":"add_rows","rows":[row]}))?;
        desk.core.lib.remember(clip.clone());
        desk.session(|s| {
            let mut live = s.live.lock();
            live.mix.board.decks[3] = Deck {
                id,
                rev: 1,
                length: 1024,
                ..Default::default()
            };
            live.mix.clips[3] = Some(clip.clone());
        })?;
        Ok((desk, clip))
    }

    fn press(desk: &Desk) -> Result<SampleCut> {
        desk.session(|s| -> Result<SampleCut> {
            let mut m = s.change(0, Op::Sample, 16.);
            desk.resolve_sample(s, &mut m)?;
            s.request(m)?;
            s.pump();
            m.cut.context("Missing sampler assignment")
        })?
    }

    fn render(desk: &Desk, n: usize, sign: f32) -> Result<()> {
        let mut frames = vec![Output::default(); n];
        desk.session(|s| {
            s.live.lock().render(&mut frames);
        })?;
        assert!(frames.iter().all(|f| f.sampler[0] * sign > 0.));
        Ok(())
    }

    fn finish_playing_cut(
        desk: &mut Desk,
        clip: &Clip,
        old: SampleCut,
        next: SampleCut,
    ) -> Result<()> {
        // The old pad is already sounding when the replacement audio arrives.
        assert_eq!(press(desk)?, old);
        render(desk, 64, 1.)?;
        desk.clip_begin(clip.data.len())?;
        desk.incoming
            .as_mut()
            .unwrap()
            .extend_from_slice(&clip.data);
        desk.clip_end(clip.id, &clip.measured_wave(), b"null")?;
        assert!(desk.sample_wanted()?.is_empty());
        render(desk, 448, 1.)?;
        assert_eq!(desk.session(|s| s.live.lock().mix.board.sampler.mask)?, 0);
        assert_eq!(press(desk)?, next);
        render(desk, 64, -1.)?;
        Ok(())
    }

    fn unlink_range(desk: &mut Desk, old: SampleCut, next: SampleCut, key: &str) -> Result<()> {
        let stale = json!({"cmd":"sample_edit","index":15,"unlink":key,"cut":old});
        assert!(desk.request(stale).is_err());
        desk.request(json!({"cmd":"sample_edit","index":15,"unlink":key,"cut":next}))?;
        Ok(())
    }

    fn check_detached(desk: &mut Desk, next: SampleCut) -> Result<()> {
        assert!(desk.sample_labels()[0].get("marker").is_none());
        assert_eq!(desk.sample_labels()[0]["name"], "Last");
        assert_eq!(press(desk)?, next);
        let (_, bytes) = desk.store().unwrap();
        let restored = Desk::open(b"", b"", &bytes, b"[]")?;
        assert_eq!(restored.sample_labels()[0]["cut"], json!(next));
        assert!(restored.sample_labels()[0].get("marker").is_none());
        Ok(())
    }

    #[test]
    fn a_playing_pad_finishes_its_cut_when_the_page_supplies_a_moved_range() -> Result<()> {
        let id = Id([42; 32]);
        let key = "mine-0123456789abcdef";
        let (mut desk, clip) = desk_with_range(id)?;
        let put = |desk: &mut Desk, was: Value, now: Value| {
            desk.request(json!({
            "cmd":"cues","side":3,"rev":1,"id":id,"action":"put","puts":[{"key":key,"was":was,"now":now}]
        }))
        };
        let state = |at: usize, end: usize, name: &str| {
            json!({"at":at,"end":end,"memory":false,
            "pad":null,"name":name,"art":null,"note":"","hidden":false,"hover":false})
        };
        let first = state(0, 512, "First");
        put(&mut desk, Value::Null, first.clone())?;
        let old = SampleCut {
            source: id,
            start: 0,
            end: 512,
        };
        let next = SampleCut {
            source: id,
            start: 512,
            end: 1024,
        };
        desk.request(json!({"cmd":"sample_open","id":id}))?;
        desk.request(
            json!({"cmd":"sample_edit","cut":old,"index":15,"name":"First","marker":key}),
        )?;
        assert_eq!(desk.sample_labels()[0]["marker"], key);
        let midway = state(12, 300, "Move");
        let final_state = state(512, 1024, "Last");
        put(&mut desk, first, midway.clone())?;
        put(&mut desk, midway, final_state.clone())?;
        assert_eq!(desk.sample_labels()[0]["name"], "Last");
        assert_eq!(desk.sample_wanted()?, vec![id]);
        finish_playing_cut(&mut desk, &clip, old, next)?;
        unlink_range(&mut desk, old, next, key)?;
        put(&mut desk, final_state, state(0, 512, "No longer followed"))?;
        check_detached(&mut desk, next)
    }

    #[test]
    fn browser_reopens_an_old_pad_and_follows_only_a_linked_cut() -> Result<()> {
        let id = Id([3; 32]);
        let old = json!({"name":"Sample", "cut":{"source":id,"start":42,"end":64}});
        let mut shelf = Shelf::default();
        assert!(json!(shelf).get("notes").is_none());
        shelf.samples[0] = Some(serde_json::from_value(old.clone())?);
        shelf.samples[1] = Some(serde_json::from_value(old.clone())?);
        shelf.samples[1].as_mut().unwrap().saved.marker = Some("a".into());
        shelf
            .notes
            .entry(id.to_string())
            .or_default()
            .places
            .push(catalog::Cue {
                key: "a".into(),
                at: 12,
                end: Some(47),
                name: "Intro".into(),
                ..Default::default()
            });
        let mut next: Shelf = serde_json::from_value(json!(shelf))?;
        next.follow();
        assert_eq!(json!(next.samples[0]), old);
        assert_eq!(
            json!(next.samples[1]),
            json!({"name":"Intro", "cut":{"source":id,"start":12,"end":47}, "marker":"a"})
        );
        Ok(())
    }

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
        desk.request(json!({"cmd":"add_rows","rows":[row]}))?;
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
        desk.clip_end(id, &clip.measured_wave(), b"null")?;
        assert_eq!(desk.snapshot(false)["samples"][0]["ready"], true);
        desk.request(hit)?;
        desk.request(json!({"cmd":"sample_edit","index":8,"clear":true}))?;
        assert_eq!(desk.snapshot(false)["samples"], json!([]));
        Ok(())
    }
}
