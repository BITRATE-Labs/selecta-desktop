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
