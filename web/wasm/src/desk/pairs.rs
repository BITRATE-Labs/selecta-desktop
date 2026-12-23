use super::*;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Link {
    ids: [Id; 2],
    marks: [Marks; 2],
}

impl Desk {
    pub(super) fn link(&mut self, sides: [usize; 2]) -> Result<()> {
        let b = self.session(|s| s.live.lock().mix.board)?;
        ensure!(sides.iter().all(|&i| b.decks[i].ready()), "Load both edits");
        let ids = sides.map(|i| b.decks[i].id);
        let marks = sides.map(|i| b.decks[i].marks);
        let links = &mut self.shelf.get_mut().links;
        links.retain(|p| p.ids != ids);
        links.push(Link { ids, marks });
        self.changed();
        Ok(())
    }

    pub(super) fn recall(&self, n: usize, sides: [usize; 2]) -> Result<()> {
        let pair = self
            .shelf
            .lock()
            .links
            .get(n)
            .context("Missing pair")?
            .clone();
        let mode = self.core.mode.lock();
        let s = mode.session()?;
        ensure!(
            s.status.lock().role == Actor::Solo,
            "Recall a saved pair in offline practice"
        );
        let b = s.planned();
        ensure!(
            sides.iter().all(|&i| !b.decks[i].playing),
            "Pause the selected decks first"
        );
        // A browser library can lose access to one file between sessions.
        // Check both catalogue rows before changing either deck.
        for id in pair.ids {
            self.core.lib.lookup(id)?;
        }
        for (i, side) in sides.into_iter().enumerate() {
            self.core.submit_control(
                self,
                s,
                Change::select(side, pair.ids[i], pair.marks[i], 0),
                None,
            )?;
        }
        Ok(())
    }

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

    #[test]
    fn pairs_survive_reload_and_dual_moves_both_decks() -> Result<()> {
        let mut desk = Desk::open(b"", b"", b"{}", b"[]")?;
        assert!(desk.request(json!({"cmd":"link"})).is_err());
        assert!(desk.request(json!({"cmd":"dual","side":0})).is_err());
        for (side, n) in [(0, 1), (2, 2)] {
            let id = Id([n as u8; 32]);
            let frames = RATE as usize * 2;
            let clip = Clip::new(id, vec![[0.; 2]; frames]);
            let mut row = demo_entry(n, &format!("Pair {n}"), id, frames * 4, frames);
            row.marks.cue = (n * 512) as f64;
            row.marks.drop = HZ;
            desk.request(json!({"cmd":"add_rows","rows":[row],"analyze":true}))?;
            desk.core.lib.remember(Arc::new(clip));
            desk.request(
                json!({"cmd":"control","change":Change::select(side,row.id,row.marks,0)}),
            )?;
        }
        for _ in 0..200 {
            desk.render(128, 0.);
        }
        for _ in 0..2 {
            desk.request(json!({"cmd":"link","pair":[0,2]}))?;
        }
        let pairs = desk.collection()["links"].clone();
        assert_eq!(pairs.as_array().unwrap().len(), 1);
        desk.request(json!({"cmd":"dual","side":2}))?;
        assert!(desk.request(json!({"cmd":"dual","side":4})).is_err());
        let first = desk.session(|s| s.planned().decks[0])?;
        desk.request(json!({"cmd":"control","change":Change::new(0,Op::Play,1.).on(&first)}))?;
        let board = desk.session(|s| s.planned())?;
        assert!(board.decks[0].playing && board.decks[2].playing);
        assert!(
            desk.request(json!({"cmd":"recall","n":0,"pair":[1,2]}))
                .is_err()
        );
        assert!(!desk.session(|s| s.planned().decks[1].ready())?);
        desk.request(json!({"cmd":"dual","side":0}))?;
        assert!(!desk.core.pads.lock().dual[0]);
        let (_, bytes) = std::iter::from_fn(|| desk.store())
            .find(|(kind, _)| *kind == 3)
            .unwrap();
        let mut next = Desk::open(b"", b"", &bytes, b"[]")?;
        assert_eq!(next.collection()["links"], pairs);
        next.request(json!({"cmd":"recall","n":0,"pair":[7,4]}))?;
        let b = next.session(|s| s.planned())?;
        for (index, side) in [7, 4].into_iter().enumerate() {
            assert_eq!(json!(b.decks[side].id), pairs[0]["ids"][index]);
            assert_eq!(json!(b.decks[side].marks), pairs[0]["marks"][index]);
        }
        Ok(())
    }
}
