//! Private audition of a pair of drops. Files and grid detection stay on the
//! page's decoder worker. The worklet reads only clips already in memory.
use super::*;

impl Desk {
    fn drop_open(&self, v: &Value) -> Result<Value> {
        let id = field(v, "id")?;
        let clip = self
            .source_clip(id)
            .context("Choose a local track to preview")?;
        let entry = self.core.lib.lookup(id)?;
        let mut marks = match v.get("marks") {
            None | Some(Value::Null) => entry.marks,
            _ => field(v, "marks")?,
        };
        marks.validate(clip.frames())?;
        let mut known = catalog::on_grid(marks, &entry, self.shelf.lock().local.get(&id), false);
        if !known && let Some(grid) = self.core.lib.first_grid(id) {
            marks = Marks {
                cue: marks.cue,
                drop: marks.drop,
                ..grid
            };
            known = true;
        }
        // The UI already has the row's edited phrases and primary drop.
        Ok(json!({"id":id, "title":entry.title, "artist":entry.artist,
            "marks":marks, "frames":clip.frames(), "has_grid":known,
            "overview":clip.window_peaks(0, clip.frames())?}))
    }

    pub(super) fn drop_command(&self, cmd: &str, v: &Value) -> Result<Value> {
        if cmd == "drop_open" {
            return self.drop_open(v);
        }
        if cmd == "drop_listen" {
            ensure!(
                self.separate && v["preview"]["speakerCue"] != true,
                "Choose separate headphones in Audio"
            );
            let req: DropRequest = field(v, "preview")?;
            let candidate = self
                .source_clip(req.candidate.id)
                .context("Choose a local track to preview")?;
            let mode = self.core.mode.lock();
            let mut live = mode.session()?.live.lock();
            ensure!(req.token > live.drop_token, "Preview cancelled");
            let reference = req.reference_clip(&live.mix)?;
            let preview = DropPreview::for_worklet(req, reference, candidate)?;
            let plan = preview.plan;
            live.drop_token = req.token;
            live.drop_preview = Some(preview);
            return Ok(json!(plan));
        }
        let token: u64 = field(v, "token")?;
        let mode = self.core.mode.lock();
        let mut live = mode.session()?.live.lock();
        if cmd == "drop_stop" {
            // Cancellation can get here before the Worker finishes decoding.
            live.drop_token = live.drop_token.max(token);
            if live
                .drop_preview
                .as_ref()
                .is_some_and(|p| p.token() == token)
            {
                live.drop_preview = None;
            }
            return Ok(Value::Null);
        }
        let active = live.drop_preview.as_mut().filter(|p| p.token() == token);
        if cmd == "drop_status" {
            let position = active.and_then(|p| {
                p.heartbeat();
                p.position()
            });
            return Ok(json!({"position": position}));
        }
        if let Some(p) = active {
            p.levels(field(v, "gain")?, field(v, "blend")?)?;
        }
        Ok(Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drop_pair_is_private_checks_route_and_honors_stop_during_decode() -> Result<()> {
        let a = Id([11; 32]);
        let b = Id([12; 32]);
        let mut desk = Desk::open(b"", b"", b"", b"[]")?;
        let mut row = demo_entry(1, "Candidate", b, 8192, 96000);
        row.marks = Marks {
            drop: 48000.,
            ..Marks::default()
        };
        desk.request(json!({"cmd":"add_rows","rows":[row]}))?;
        let rev = desk.session(|s| {
            let mut live = s.live.lock();
            live.mix.board.decks[0].id = a;
            live.mix.board.decks[0].length = 96000;
            live.mix.phones.level = 1.;
            live.mix.clips[0] = Some(Arc::new(Clip::new(a, vec![[0.25, 0.]; 96000])));
            live.mix.board.decks[0].rev
        })?;
        let open = json!({"cmd":"drop_open","id":b});
        assert!(desk.request(open.clone()).is_err());
        desk.core
            .lib
            .remember(Arc::new(Clip::new(b, vec![[0., 0.4]; 96000])));
        let entry = desk.request(open)?;
        assert_eq!(entry["frames"], 96000);
        assert!(entry["overview"].as_array().is_some_and(|a| !a.is_empty()));
        assert!(desk.sample_source.is_none());
        let listen = |token: u64| json!({"cmd":"drop_listen","preview":{"side":0,"rev":rev,"token":token,"reference":{"id":a,"at":24000,"bpm":120},"candidate":{"id":b,"at":48000,"bpm":120},"tempo":120,"lead":1,"gain":1.0,"blend":1.0}});
        assert!(desk.request(listen(1)).is_err());
        desk.request(json!({"cmd":"cue_route","separate":true}))?;
        let mut speakers = listen(1);
        speakers["preview"]["speakerCue"] = json!(true);
        assert!(desk.request(speakers).is_err());
        desk.request(json!({"cmd":"drop_stop","token":1}))?;
        assert!(desk.request(listen(1)).is_err());
        assert_eq!(desk.request(listen(2))?["lead"], 24000);
        desk.request(json!({"cmd":"drop_stop","token":1}))?;
        let block = desk.render(512, 0.);
        assert!(block[..1024].iter().chain(&block[2048..]).all(|x| *x == 0.));
        assert!(
            block[1024..2048]
                .as_chunks::<2>()
                .0
                .iter()
                .any(|p| p[1] > 0.2 && p[0] == 0.)
        );
        let status = json!({"cmd":"drop_status","token":2});
        assert_eq!(desk.request(status.clone())?["position"], 512);
        desk.request(json!({"cmd":"drop_mix","token":2,"gain":1.0,"blend":0.0}))?;
        let block = desk.render(512, 0.);
        assert!(
            block[1024..2048]
                .as_chunks::<2>()
                .0
                .iter()
                .any(|p| p[0] > 0.1 && p[1] < 0.001)
        );
        desk.request(json!({"cmd":"cue_route","separate":false}))?;
        assert_eq!(desk.request(status)?["position"], Value::Null);
        assert!(desk.render(128, 0.).iter().all(|s| *s == 0.));
        Ok(())
    }
}
