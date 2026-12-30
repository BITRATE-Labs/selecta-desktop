use super::*;

impl Desk {
    pub(super) fn dual(&self, side: usize) -> Result<()> {
        ensure!(side < 4, "Dual control requires a hardware deck");
        let lane = side & 1;
        let mode = self.core.mode.lock();
        let s = mode.session()?;
        let board = s.planned();
        let (me, shared) = {
            let status = s.status.lock();
            (status.role, status.shared_control())
        };
        let mut pads = self.core.pads.lock();
        let sides = [lane, lane + 2];
        if !pads.dual[lane] {
            for i in sides {
                let d = board.decks[i];
                ensure!(
                    d.ready(),
                    "Load decks {} and {} for dual control",
                    lane + 1,
                    lane + 3
                );
                ensure!(
                    shared || d.owner.is_none() || d.owner == Some(me),
                    "Your friend owns deck {}",
                    i + 1
                );
            }
        }
        for i in sides {
            let d = board.decks[i];
            pads.links[i] = (d.id, d.rev);
            pads.repeats[i] = None;
        }
        pads.dual[lane] = !pads.dual[lane];
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn load_pair(desk: &mut Desk) -> Result<()> {
        for (side, n) in [(0, 1), (2, 2)] {
            let id = Id([n as u8; 32]);
            let frames = RATE as usize * 2;
            let clip = Clip::new(id, vec![[0.; 2]; frames]);
            let mut row = demo_entry(n, &format!("Pair {n}"), id, frames * 4, frames);
            row.marks.cue = (n * 512) as f64;
            row.marks.drop = HZ;
            desk.request(json!({"cmd":"add_rows","rows":[row]}))?;
            desk.core.lib.remember(Arc::new(clip));
            desk.request(
                json!({"cmd":"control","change":Change::select(side,row.id,row.marks,0)}),
            )?;
        }
        for _ in 0..200 {
            desk.render(128, 0.);
        }
        Ok(())
    }

    #[test]
    fn retired_pair_data_stays_local_and_cannot_follow_a_temporary_track() -> Result<()> {
        let id = Id([1; 32]);
        let row = json!({"ids":[id, Id::default()], "marks":[Marks::default(), Marks::default()]});
        let bytes = serde_json::to_vec(&json!({"links":[row]}))?;
        let mut desk = Desk::open(b"", b"", &bytes, b"[]")?;
        fn saved(desk: &mut Desk) -> Result<Value> {
            desk.changed();
            let (_, bytes) = std::iter::from_fn(|| desk.store())
                .find(|(kind, _)| *kind == 3)
                .unwrap();
            Ok(serde_json::from_slice::<Value>(&bytes)?["links"].take())
        }
        assert_eq!(saved(&mut desk)?, json!([row]));
        desk.shelf
            .get_mut()
            .temporary
            .insert(id, Temporary::Desktop);
        assert_eq!(saved(&mut desk)?, json!([]));
        Ok(())
    }

    fn play_targets(desk: &Desk) -> Result<Value> {
        let decks = desk.session(|s| s.planned().decks)?;
        Ok(json!({"cmd":"play_all","decks": ([0,2].map(|i| (i,decks[i].id,decks[i].rev)))}))
    }

    #[test]
    fn jog_turns_use_saved_counts_and_cross_the_dead_zone_once_per_gesture() -> Result<()> {
        let mut desk = Desk::open(b"", b"", b"{}", b"[]")?;
        load_pair(&mut desk)?;
        for settings in [
            json!({"ticks":2400}),
            json!({"platter_gain":50}),
            json!({"jog_dead_zone":2}),
        ] {
            desk.request(json!({"cmd":"midi_options","settings":settings}))?;
        }
        let before = desk.session(|s| s.planned().decks[0])?;
        let mut change = Change::new(0, Op::Wheel, 2.).on(&before);
        change.input = InputSource::Midi;
        let mut wheel = |now, ticks| -> Result<f64> {
            change.value = ticks;
            desk.request(json!({"cmd":"control","change":change,"turn_ms":now,"platter":true}))?;
            desk.render(128, 0.);
            desk.session(|s| {
                let d = s.planned().decks[0];
                d.pos + d.jog.velocity * f64::from(d.jog.frames) - before.pos
            })
        };
        assert_eq!(wheel(10, 2.)?, 0.);
        // 2400 counts, half speed, three counts past the threshold.
        assert!((wheel(25, 3.)? - 54.).abs() < 0.001);
        assert!((wheel(35, -1.)? - 36.).abs() < 0.001);
        assert!((wheel(200, 1.)? - 36.).abs() < 0.001);
        Ok(())
    }

    #[test]
    fn mix_pair_checks_both_faders_and_rejects_an_old_edit_before_either_moves() -> Result<()> {
        let mut desk = Desk::open(b"", b"", b"{}", b"[]")?;
        load_pair(&mut desk)?;
        let mut req = play_targets(&desk)?;
        desk.request(req.clone())?;
        desk.render(128, 0.);
        let before = desk.session(|s| s.planned().decks)?;
        req["cmd"] = json!("mix_pair");
        req["action"] = json!("fade");
        req["levels"] = json!([0.6, 0.4]);
        req["before"] = json!([before[0].fader, before[2].fader]);
        desk.request(req.clone())?;
        desk.render(1, 0.);
        let after = desk.session(|s| s.live.lock().mix.board.decks)?;
        assert_eq!((after[0].fader, after[2].fader), (0.6, 0.4));
        req["before"] = json!([0.6, 0.5]);
        req["levels"] = json!([0.3, 0.7]);
        assert!(desk.request(req.clone()).is_err());
        req["before"] = json!([0.6, 0.4]);
        req["decks"][1][2] = json!(before[2].rev + 1);
        assert!(desk.request(req).is_err());
        desk.render(1, 0.);
        let unchanged = desk.session(|s| s.live.lock().mix.board.decks)?;
        assert_eq!((unchanged[0].fader, unchanged[2].fader), (0.6, 0.4));
        Ok(())
    }

    #[test]
    fn play_all_starts_both_layers_once_and_keeps_their_faders() -> Result<()> {
        let mut desk = Desk::open(b"", b"", b"{}", b"[]")?;
        load_pair(&mut desk)?;
        let d = desk.session(|s| s.planned().decks[0])?;
        desk.request(json!({"cmd":"control","change":Change::new(0,Op::Fader,0.).on(&d)}))?;
        desk.render(128, 0.);
        desk.request(json!({"cmd":"dual","side":0}))?;
        let targets = play_targets(&desk)?;
        let before = desk.session(|s| s.planned().decks)?;
        desk.request(targets.clone())?;
        desk.render(128, 0.);
        let started = desk.session(|s| s.planned().decks)?;
        for i in [0, 2] {
            assert!(started[i].playing);
            assert_eq!(started[i].starts, before[i].starts + 1);
            assert_eq!(started[i].fader, before[i].fader);
            assert_eq!(started[i].pos - before[i].pos, 128.);
        }
        assert_eq!(started[0].fader, 0.);
        assert!(desk.request(targets).is_err());
        assert!(desk.core.pads.lock().dual[0]);
        Ok(())
    }

    #[test]
    fn stop_all_interrupts_a_pending_beat_without_moving_its_eq_or_starting_a_late_deck()
    -> Result<()> {
        let mut desk = Desk::open(b"", b"", b"{}", b"[]")?;
        load_pair(&mut desk)?;
        let decks = desk.session(|s| s.planned().decks)?;
        desk.request(json!({"cmd":"control","change":Change::new(0,Op::Play,0.).on(&decks[0])}))?;
        desk.render(267, 0.);
        let mut eq = Change::new(0, Op::Low, 0.).on(&decks[0]);
        eq.next_beat = true;
        desk.request(json!({"cmd":"control","change":eq}))?;
        let mut later = Change::new(2, Op::Play, 0.).on(&decks[2]);
        later.next_beat = true;
        desk.request(json!({"cmd":"control","change":later}))?;
        desk.render(8, 0.);
        let (before, wait) = desk.session(|s| {
            let live = s.live.lock();
            let mix = &live.mix;
            (
                mix.board.decks,
                mix.pending().next().unwrap().at - mix.frame,
            )
        })?;
        assert!(before[0].playing);
        assert!(!before[2].playing);
        assert!(wait > 8, "expected a pending beat, got {wait} samples");
        let mut stop = play_targets(&desk)?;
        stop["cmd"] = json!("stop_all");
        desk.request(stop)?;
        desk.render(1, 0.);
        let stopped = desk.session(|s| s.live.lock().mix.board.decks)?;
        assert!(!stopped[0].playing && !stopped[2].playing);
        assert_eq!(stopped[0].pos, before[0].pos);
        assert_eq!(stopped[0].low, before[0].low);
        for _ in 0..(wait / 128 + 2) {
            desk.render(128, 0.);
        }
        let final_state = desk.session(|s| s.live.lock().mix.board.decks)?;
        assert_eq!(final_state[0].low, 0.);
        assert!(!final_state[0].playing);
        assert!(!final_state[2].playing);
        assert_eq!(final_state[2].starts, before[2].starts);
        Ok(())
    }

    #[test]
    fn stop_all_freezes_every_linked_deck_before_the_next_sample() -> Result<()> {
        let mut desk = Desk::open(b"", b"", b"{}", b"[]")?;
        load_pair(&mut desk)?;
        desk.request(json!({"cmd":"dual","side":0}))?;
        let mut targets = play_targets(&desk)?;
        desk.request(targets.clone())?;
        desk.render(107, 0.);
        let (before, seq) = desk.session(|s| {
            let live = s.live.lock();
            (live.mix.board.decks, live.mix.seq)
        })?;
        targets["cmd"] = json!("stop_all");
        targets["sampler"] = json!(true);
        desk.request(targets.clone())?;
        desk.render(1, 0.);
        desk.session(|s| {
            let live = s.live.lock();
            // Two pauses and one sampler stop. Neither dual layer is hit twice.
            assert_eq!(live.mix.seq, seq + 3);
            for i in [0, 2] {
                let d = live.mix.board.decks[i];
                assert!(before[i].playing && !d.playing);
                assert_eq!(d.pos, before[i].pos);
                assert_eq!(d.fader, before[i].fader);
            }
        })?;
        targets["decks"][0][2] = json!(9876);
        targets["unload"] = json!(true);
        desk.request(targets)?;
        desk.render(1, 0.);
        let left = desk.session(|s| s.planned().decks)?;
        assert_eq!(left[0].id, before[0].id);
        assert_eq!(left[2].id, Id::default());
        Ok(())
    }

    #[test]
    fn play_all_skips_stale_edits_and_rejects_duplicate_sides() -> Result<()> {
        let mut desk = Desk::open(b"", b"", b"{}", b"[]")?;
        load_pair(&mut desk)?;
        let mut targets = play_targets(&desk)?;
        let mut duplicate = targets.clone();
        duplicate["decks"][1] = duplicate["decks"][0].clone();
        assert!(desk.request(duplicate).is_err());
        targets["decks"][0][2] = json!(77);
        desk.request(targets)?;
        desk.render(128, 0.);
        let started = desk.session(|s| s.planned().decks)?;
        assert!(!started[0].playing && started[2].playing);
        Ok(())
    }

    #[test]
    fn retired_pair_operations_leave_dual_control_available() -> Result<()> {
        let mut desk = Desk::open(b"", b"", b"{}", b"[]")?;
        assert!(desk.request(json!({"cmd":"dual","side":0})).is_err());
        load_pair(&mut desk)?;
        for cmd in ["link", "recall"] {
            let err = desk
                .request(json!({"cmd":cmd,"pair":[0,2],"n":0}))
                .unwrap_err();
            assert_eq!(err.to_string(), LATER);
        }
        assert!(desk.collection(&Value::Null).get("links").is_none());
        desk.request(json!({"cmd":"dual","side":2}))?;
        assert!(desk.request(json!({"cmd":"dual","side":4})).is_err());
        let first = desk.session(|s| s.planned().decks[0])?;
        desk.request(json!({"cmd":"control","change":Change::new(0,Op::Play,1.).on(&first)}))?;
        let board = desk.session(|s| s.planned())?;
        assert!(board.decks[0].playing && board.decks[2].playing);
        assert!(!desk.session(|s| s.planned().decks[1].ready())?);
        desk.request(json!({"cmd":"dual","side":0}))?;
        assert!(!desk.core.pads.lock().dual[0]);
        Ok(())
    }
}
