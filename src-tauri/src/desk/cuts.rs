//! The saved instrument holds edit IDs and exact frames. A room gets a
//! separate rack, populated only by an explicit share in the editor.
use super::*;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Saved {
    name: String,
    cut: SampleCut,
}

#[derive(Default)]
struct Pad {
    saved: Option<Saved>,
    prepared: Option<Arc<Clip>>,
    failed: bool,
}

pub(super) struct Rack([Pad; 16]);
impl Rack {
    pub(super) fn new(saved: &[Option<Saved>; 16]) -> Self {
        Self(std::array::from_fn(|i| Pad {
            saved: saved[i].clone(),
            ..Default::default()
        }))
    }
    pub(super) fn labels(&self) -> Value {
        Value::Array(self.0.iter().enumerate().filter_map(|(index,p)|{
            let s=p.saved.as_ref()?;
            Some(json!({"index":index,"name":s.name,"cut":s.cut,"ready":p.prepared.is_some(),"failed":p.failed}))
        }).collect())
    }
}

impl Desk {
    pub(super) fn prepare_samples(self: &Arc<Self>) {
        let pending = self.data.lock().samples.clone();
        if pending.iter().all(Option::is_none) {
            return;
        }
        let desk = Arc::downgrade(self);
        std::thread::spawn(move || {
            for (i, pad) in pending.into_iter().enumerate() {
                let Some(s) = pad else { continue };
                let Some(d) = desk.upgrade() else { return };
                let audio = d
                    .lib
                    .load(s.cut.source)
                    .and_then(|audio| s.cut.extract(&audio));
                let mut rack = d.rack.lock();
                let p = &mut rack.0[i];
                if p.saved.as_ref().is_some_and(|x| x.cut == s.cut) {
                    p.failed = audio.is_err();
                    p.prepared = audio.ok();
                }
            }
        });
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
        let rack = self.rack.lock();
        let p = &rack.0[i];
        if let Some(saved) = &p.saved {
            ensure!(
                !p.failed,
                "Sample unavailable. Reopen the matching edit in Sampler"
            );
            let audio = p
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
    fn sample_source(&self, v: &Value) -> Result<Value> {
        self.mode.lock().session()?;
        let id = if v["file"] == true {
            let Some(file) = rfd::FileDialog::new()
                .set_title("Open a sound for the sampler")
                .add_filter(
                    "Audio",
                    &[
                        "wav", "wave", "flac", "mp3", "mp2", "mp1", "mpa", "aif", "aiff", "aifc",
                        "m4a", "m4b", "aac", "alac", "ogg", "oga", "opus", "caf", "mka", "mkv",
                        "webm", "mp4",
                    ],
                )
                .pick_file()
            else {
                return Ok(Value::Null);
            };
            let entry = scan(&file)?;
            let id = entry.id;
            let clip = decode(&entry)?;
            self.change(|_| {
                self.lib
                    .entries
                    .write()
                    .entry(id)
                    .and_modify(|e| e.path = entry.path.clone())
                    .or_insert(entry);
                Ok(())
            })?;
            self.lib.remember(clip);
            self.generation.fetch_add(1, Ordering::Relaxed);
            id
        } else {
            field(v, "id")?
        };
        let entry = self.lib.lookup(id)?;
        let clip = self.lib.load(id)?;
        ensure!(clip.frames() > 0, "This file has no playable frames");
        let protected = self.data.lock().catalog.protected(id);
        Ok(
            json!({"id":id,"title":entry.title,"artist":entry.artist,"marks":entry.marks,"frames":clip.frames(),"limit":SampleCut::LIMIT,"private":protected,"overview":clip.window_peaks(0,clip.frames())?}),
        )
    }
    fn preview_output(&self, separate: bool) -> Result<()> {
        {
            let device = self.audio.status.lock();
            ensure!(device.running, "Open a working audio output first");
            // Never fall back from headphones to speakers if an endpoint
            // disappears between drawing the button and handling the click.
            ensure!(
                device.separate == separate,
                "The audio output changed. Check the preview output first"
            );
        }
        ensure!(
            separate || !self.audio.armed(),
            "Separate headphones are needed with external inputs"
        );
        Ok(())
    }
    pub(super) fn preview_destination(&self, separate: bool) -> Result<Arc<Mutex<Live>>> {
        let mode = self.mode.lock();
        let s = mode.session()?;
        self.preview_output(separate)?;
        let solo = s.status.lock().role == Actor::Solo;
        ensure!(
            separate || (solo && s.live.lock().idle_for_preview()),
            "Preview needs separate headphones while playing or in a room"
        );
        Ok(s.live.clone())
    }
    pub(super) fn cue_preview(&self, cmd: &str, v: &Value) -> Result<Value> {
        let mode = self.mode.lock();
        let s = mode.session()?;
        if cmd == "cue_stop" {
            let request = field(v, "token")?;
            return Ok(json!(s.live.lock().stop_cue_preview(request)));
        }
        let request: CuePreview = field(v, "preview")?;
        ensure!(
            s.status.lock().role == Actor::Solo,
            "Preview auto cues in offline practice"
        );
        self.preview_output(request.separate)?;
        s.live.lock().listen_to_cue(request)?;
        Ok(Value::Null)
    }
    pub(super) fn sample_command(&self, cmd: &str, v: &Value) -> Result<Value> {
        if cmd == "sample_open" {
            return self.sample_source(v);
        }
        self.mode.lock().session()?;
        if cmd == "sample_wave" {
            let clip = self.lib.load(field(v, "id")?)?;
            return Ok(json!(
                clip.window_peaks(field(v, "start")?, field(v, "end")?)?
            ));
        }
        if cmd == "sample_stop" {
            let mode = self.mode.lock();
            let mut live = mode.session()?.live.lock();
            if live.audition.as_ref().is_some_and(Audition::is_sample) {
                live.audition = None;
            }
            return Ok(Value::Null);
        }
        if cmd == "sample_listen" {
            let cut: SampleCut = field(v, "cut")?;
            let clip = self.lib.load(cut.source)?;
            let separate = field(v, "separate")?;
            let target = self.preview_destination(separate)?;
            target.lock().audition = Some(Audition::new(clip, cut, separate)?);
            return Ok(json!(separate));
        }
        let index: usize = field(v, "index")?;
        ensure!(index < 16, "Choose one of the 16 sampler pads");
        let sample = if v["clear"] == true {
            None
        } else {
            let cut: SampleCut = field(v, "cut")?;
            let protected = self.data.lock().catalog.protected(cut.source);
            if v["room"] == true && protected {
                ensure!(
                    v["confirm"] == true,
                    "Confirm sharing this private cut with the room"
                );
            }
            let clip = self.lib.load(cut.source)?;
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
        // Controller input needs `mode` and `rack`. Release them for the save.
        let live = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            s.live.lock().audition = None;
            if v["room"] == true {
                let previous: Option<u64> = field(v, "previous")?;
                s.assign_sample(index, previous, sample)?;
                return Ok(Value::Null);
            }
            ensure!(
                s.status.lock().role == Actor::Solo,
                "Use the room sampler when connected"
            );
            s.live.clone()
        };
        let _serialize = self.files.lock();
        let saved = sample.as_ref().map(|(cut, _, name)| Saved {
            name: name.clone(),
            cut: *cut,
        });
        let mut data = self.data.lock();
        let prior = std::mem::replace(&mut data.samples[index], saved.clone());
        if let Err(err) = self.store_collection(&mut data) {
            data.samples[index] = prior;
            return Err(err);
        }
        drop(data);
        let mut rack = self.rack.lock();
        rack.0[index] = Pad {
            saved,
            prepared: sample.map(|(_, c, _)| c),
            failed: false,
        };
        let armed: Vec<_> = rack
            .0
            .iter()
            .filter_map(|p| p.saved.as_ref().map(|x| x.cut))
            .collect();
        live.lock().mix.keep_samples(&armed);
        Ok(Value::Null)
    }
}

impl Desk {
    fn drop_open(&self, v: &Value) -> Result<Value> {
        use selecta_desk::catalog::{CueBasis, analysis, cue_basis};
        let id: Id = field(v, "id")?;
        let entry = self.lib.lookup(id)?;
        let clip = self.lib.load(id)?;
        let mut marks: Marks = if v["marks"].is_null() {
            entry.marks
        } else {
            field(v, "marks")?
        };
        marks.validate(clip.frames())?;
        let (basis, inputs) = {
            let data = self.data.lock();
            let linked = data
                .catalog
                .sources()
                .find_map(|l| l.items.get(&id.to_string()));
            (
                cue_basis(
                    marks,
                    &entry,
                    data.catalog.local.get(&id),
                    linked.is_some_and(|l| !l.tempos.is_empty()),
                ),
                data.catalog.phrase_inputs(id),
            )
        };
        let draft = if basis == CueBasis::Detected {
            self.lib.measure(&clip)
        } else {
            None
        };
        let mut has_grid = basis != CueBasis::Detected;
        if let Some(a) = draft.as_ref().filter(|a| a.recommended) {
            marks = a.grid_for(marks);
            has_grid = true;
        }
        let info = analysis(&clip, marks, basis, draft, inputs);
        Ok(
            json!({"id":id,"marks":marks,"frames":clip.frames(),"title":entry.title,"artist":entry.artist,"overview":clip.window_peaks(0,clip.frames())?,"phrases":info["phrases"],"primary_drop":info["primary_drop"],"has_grid":has_grid}),
        )
    }

    fn drop_output(&self, requested: Option<bool>) -> Result<()> {
        let device = self.audio.status.lock();
        let local = device.choice.speaker_cue;
        ensure!(
            device.running && (device.separate || local) && requested.is_none_or(|v| v == local),
            "Check the cue output in Audio before previewing"
        );
        Ok(())
    }
    pub(super) fn drop_command(&self, cmd: &str, v: &Value) -> Result<Value> {
        if cmd == "drop_open" {
            return self.drop_open(v);
        }
        let target = self.mode.lock().session()?.live.clone();
        if cmd == "drop_listen" {
            let request: DropRequest = field(v, "preview")?;
            let local = v["preview"]["speakerCue"] == true;
            self.drop_output(Some(local))?;
            let (reference, old) = {
                let mut live = target.lock();
                let reference = request.reference_clip(&live.mix)?;
                ensure!(request.token > live.drop_token, "Preview cancelled");
                live.drop_token = request.token;
                live.pending_drop = Some(request.token);
                (reference, live.drop_preview.take())
            };
            drop(old);
            // Never hold the session or mixer lock over decoding or pre-roll.
            let candidate = self.lib.load(request.candidate.id)?;
            let mut preview = DropPreview::prepare(request, reference, candidate)?;
            preview.speaker_cue = local;
            let plan = preview.plan;
            let mode = self.mode.lock();
            ensure!(
                Arc::ptr_eq(&target, &mode.session()?.live),
                "Session changed"
            );
            self.drop_output(Some(local))?;
            let mut live = target.lock();
            ensure!(
                live.pending_drop == Some(request.token),
                "Preview cancelled"
            );
            live.pending_drop = None;
            request.reference_clip(&live.mix)?;
            live.drop_preview = Some(preview);
            return Ok(json!(plan));
        }
        let token: u64 = field(v, "token")?;
        let output = if cmd == "drop_stop" {
            Ok(())
        } else {
            self.drop_output(None)
        };
        let mut live = target.lock();
        if cmd == "drop_stop" || output.is_err() {
            // Stop can arrive before its start handler enters the decode pool.
            live.drop_token = live.drop_token.max(token);
            if live.pending_drop == Some(token) {
                live.pending_drop = None;
            }
            if live
                .drop_preview
                .as_ref()
                .is_some_and(|p| p.token() == token)
            {
                let old = live.drop_preview.take();
                drop(live);
                drop(old);
            }
            output?;
            return Ok(Value::Null);
        }
        let active = live.drop_preview.as_mut().filter(|p| p.token() == token);
        if cmd == "drop_status" {
            let position = active.and_then(|p| {
                p.heartbeat();
                p.position()
            });
            return Ok(json!({"position":position}));
        }
        if let Some(p) = active {
            p.levels(field(v, "gain")?, field(v, "blend")?)?;
        }
        Ok(Value::Null)
    }
}
