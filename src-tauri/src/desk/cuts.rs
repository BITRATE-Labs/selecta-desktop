//! The saved instrument holds edit IDs and exact frames. A room gets a
//! separate rack, populated only by an explicit share in the editor.
use super::*;

pub(super) use selecta_desk::samples::Saved;
use selecta_desk::samples::{self, Edit, Pad, Pads};

impl Data {
    /// Refresh descriptors only. The rack does all file work separately.
    pub(super) fn follow(&mut self) {
        for pad in self
            .samples
            .iter_mut()
            .flatten()
            .filter(|p| p.marker.is_some())
        {
            let id = pad.cut.source;
            pad.follow(
                self.catalog.local.get(&id),
                self.catalog.imported(id),
                self.catalog.notes.get(&id.to_string()),
            );
        }
    }
}

pub(super) struct Rack {
    pads: Pads,
    loading: bool,
}
impl Rack {
    pub(super) fn new(saved: &[Option<Saved>; 16]) -> Self {
        Self {
            pads: std::array::from_fn(|i| saved[i].clone().map(Pad::pending)),
            loading: false,
        }
    }
    pub(super) fn labels(&self) -> Value {
        samples::labels(&self.pads)
    }
}

impl Desk {
    pub(super) fn follow_samples(&self, data: &mut Data) {
        data.follow();
        if data
            .samples
            .iter()
            .zip(&self.rack.lock().pads)
            .any(|(saved, pad)| saved.as_ref() != pad.as_ref().map(|p| &p.saved))
        {
            self.prepare_samples();
        }
    }

    /// A library refresh can roll back. Persist its linked cuts together
    /// and let the worker see them only after the writer releases files.
    pub(super) fn store_with_samples(&self, data: &mut MutexGuard<Data>) -> Result<()> {
        let previous = data.samples.clone();
        data.follow();
        if let Err(error) = self.store_collection(data) {
            data.samples = previous;
            return Err(error);
        }
        if data.samples.iter().any(Option::is_some) {
            for pad in self.rack.lock().pads.iter_mut().flatten() {
                pad.retry();
            }
            self.prepare_samples();
        }
        Ok(())
    }

    /// One reader for all sixteen pads. Recheck the latest saved ranges
    /// between reads so a rapid series of moves cannot queue stale jobs.
    pub(super) fn prepare_samples(&self) {
        let Some(desk) = self.me.get().cloned() else {
            return;
        };
        let mut rack = self.rack.lock();
        if rack.loading || rack.pads.iter().all(Option::is_none) {
            return;
        }
        rack.loading = true;
        drop(rack);
        std::thread::spawn(move || {
            while let Some(d) = desk.upgrade() {
                let Some((i, cut)) = d.next_sample() else {
                    return;
                };
                let audio = d.lib.load(cut.source).and_then(|c| cut.extract(&c));
                let replaced = {
                    let _writer = d.files.lock();
                    let data = d.data.lock();
                    data.samples[i].as_ref().is_some_and(|s| s.cut == cut)
                        && d.rack.lock().pads[i]
                            .as_mut()
                            .is_some_and(|p| p.restore(cut, || audio.ok()))
                };
                if replaced && let Ok(s) = d.mode.lock().session() {
                    samples::trim(s, || samples::armed(&d.rack.lock().pads));
                }
            }
        });
    }

    fn next_sample(&self) -> Option<(usize, SampleCut)> {
        let _writer = self.files.lock();
        let data = self.data.lock();
        let mut rack = self.rack.lock();
        for (current, desired) in rack.pads.iter_mut().zip(&data.samples) {
            if let (Some(pad), Some(next)) = (current, desired)
                && pad.saved != *next
            {
                pad.refresh(next.clone());
            }
        }
        let job = rack.pads.iter().enumerate().find_map(|(i, p)| {
            let pad = p.as_ref()?;
            pad.waiting().then_some((i, pad.saved.cut))
        });
        rack.loading = job.is_some();
        job
    }
    pub(super) fn resolve_sample(&self, s: &Session, m: &mut Change) -> Result<()> {
        samples::resolve(s, m, |i| self.rack.lock().pads[i].as_ref().map(Pad::sound))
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
            clip.find_loudness(None);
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
            json!({"id":id,"title":entry.title,"artist":entry.artist,"marks":entry.marks,"has_grid":entry.gridded(),"frames":clip.frames(),"limit":SampleCut::LIMIT,"private":protected,"overview":clip.window_peaks(0,clip.frames())?}),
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
    pub(super) fn preview_destination(&self, separate: bool) -> Result<Arc<LiveMutex>> {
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
        let file = if cmd == "cue_listen" && v["library"] == true {
            Some(self.lib.load(field(&v["preview"], "id")?)?)
        } else {
            None
        };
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
        if let Some(clip) = file {
            s.live.lock().listen_to_library_cue(request, clip)?;
        } else {
            s.live.lock().listen_to_cue(request)?;
        }
        Ok(Value::Null)
    }
    pub(super) fn sample_command(&self, cmd: &str, v: &Value) -> Result<Value> {
        if cmd == "sample_open" {
            return self.sample_source(v);
        }
        self.mode.lock().session()?;

        match cmd {
            "sample_wave" => {
                let clip = self.lib.load(field(v, "id")?)?;
                Ok(json!(
                    clip.window_peaks(field(v, "start")?, field(v, "end")?)?
                ))
            }
            "sample_stop" => {
                let mode = self.mode.lock();
                let mut live = mode.session()?.live.lock();
                if live.audition.as_ref().is_some_and(Audition::is_sample) {
                    live.audition = None;
                }
                Ok(Value::Null)
            }
            "sample_listen" => self.listen_to_sample(v),
            _ => self.edit_sample(v),
        }
    }

    fn listen_to_sample(&self, v: &Value) -> Result<Value> {
        let cut: SampleCut = field(v, "cut")?;
        let clip = self.lib.load(cut.source)?;
        let separate = field(v, "separate")?;
        let target = self.preview_destination(separate)?;
        target.lock().audition = Some(Audition::new(clip, cut, separate)?);
        Ok(json!(separate))
    }

    fn edit_sample(&self, v: &Value) -> Result<Value> {
        let edit = if v.get("unlink").is_some() {
            Edit::unlink(v, &self.rack.lock().pads)?
        } else {
            Edit::prepare(
                v,
                |id| self.data.lock().catalog.protected(id),
                |id| self.lib.load(id),
            )?
        };
        // Controller input needs mode and rack. Release them for the save.
        let edit = {
            let mode = self.mode.lock();
            let s = mode.session()?;
            if v.get("unlink").is_none() {
                s.live.lock().audition = None;
            }
            let Some(edit) = edit.route(s, v)? else {
                return Ok(Value::Null);
            };
            edit
        };
        self.install_sample_edit(edit, v)
    }

    fn install_sample_edit(&self, mut edit: Edit, v: &Value) -> Result<Value> {
        let _serialize = self.files.lock();
        let mut data = self.data.lock();
        if let Some(pad) = &mut edit.pad {
            let id = pad.saved.cut.source;
            pad.saved.link(
                v,
                data.samples[edit.index].as_ref(),
                data.catalog.local.get(&id),
                data.catalog.imported(id),
                data.catalog.notes.get(&id.to_string()),
            )?;
        }
        let saved = edit.pad.as_ref().map(|p| p.saved.clone());
        let prior = std::mem::replace(&mut data.samples[edit.index], saved);
        if let Err(err) = self.store_collection(&mut data) {
            data.samples[edit.index] = prior;
            self.follow_samples(&mut data);
            return Err(err);
        }
        let moved = data.samples[edit.index].as_ref() != edit.pad.as_ref().map(|p| &p.saved);
        drop(data);
        edit.install(&mut self.rack.lock().pads);
        drop(_serialize);
        // A press reads its cut and submits it while holding mode. Never
        // retire the cut between those steps or hold mode across a save.
        if let Ok(s) = self.mode.lock().session() {
            samples::trim(s, || samples::armed(&self.rack.lock().pads));
        }
        if moved {
            self.prepare_samples();
        }
        Ok(Value::Null)
    }
}

impl Desk {
    fn drop_open(&self, v: &Value) -> Result<Value> {
        use selecta_desk::catalog::{analysis, on_grid};
        let id: Id = field(v, "id")?;
        let entry = self.lib.lookup(id)?;
        let clip = self.lib.load(id)?;
        let mut marks: Marks = if v["marks"].is_null() {
            entry.marks
        } else {
            field(v, "marks")?
        };
        marks.validate(clip.frames())?;
        let (known, inputs) = {
            let data = self.data.lock();
            let linked = data
                .catalog
                .sources()
                .find_map(|l| l.items.get(&id.to_string()));
            (
                on_grid(
                    marks,
                    &entry,
                    data.catalog.local.get(&id),
                    linked.is_some_and(|l| !l.tempos.is_empty()),
                ),
                data.catalog.phrase_inputs(id),
            )
        };
        let draft = if known { None } else { self.lib.measure(&clip) };
        let mut has_grid = known;
        if let Some(found) = draft.as_ref().and_then(|a| a.grid_on(&entry)) {
            marks = Marks {
                cue: marks.cue,
                drop: marks.drop,
                ..found
            };
            has_grid = true;
        }
        let info = analysis(&clip, marks, known, draft, inputs);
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

#[cfg(test)]
mod linked;

#[cfg(test)]
#[test]
fn a_saved_sampler_pad_plays_while_the_library_is_locked() -> Result<()> {
    let home = super::computers::tests::home(3);
    let desk = &home.desk;
    let cut = SampleCut {
        source: home.own,
        start: 19,
        end: 1024,
    };
    let save = json!({"index":15,"name":"Final pad","cut":cut});
    desk.sample_command("sample_edit", &save)?;
    assert_eq!(desk.data.lock().samples[15].as_ref().unwrap().cut, cut);
    assert_eq!(desk.rack.lock().labels()[0]["ready"], true);
    // A failed save must leave the old cut on the next press and restart.
    let clear = json!({"index":15,"clear":true});
    let blocked = desk.root.join("collection.tmp");
    std::fs::create_dir(&blocked)?;
    let failed = desk.sample_command("sample_edit", &clear);
    std::fs::remove_dir(blocked)?;
    assert!(failed.is_err());
    assert_eq!(desk.data.lock().samples[15].as_ref().unwrap().cut, cut);
    std::thread::scope(|scope| -> Result<()> {
        let _files = desk.files.lock();
        let _data = desk.data.lock();
        let (tx, rx) = std::sync::mpsc::channel();
        scope.spawn(move || {
            let mode = desk.mode.lock();
            let mut m = Change::new(0, Op::Sample, 16.);
            let hit = desk.resolve_sample(mode.session().unwrap(), &mut m);
            let _ = tx.send(hit.map(|()| m.cut));
        });
        let got = rx.recv_timeout(std::time::Duration::from_secs(2))??;
        assert_eq!(got, Some(cut));
        Ok(())
    })?;
    desk.sample_command("sample_edit", &clear)?;
    assert!(desk.data.lock().samples[15].is_none());
    assert_eq!(desk.rack.lock().labels(), json!([]));
    Ok(())
}
