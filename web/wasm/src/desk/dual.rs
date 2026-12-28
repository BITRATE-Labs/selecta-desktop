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
