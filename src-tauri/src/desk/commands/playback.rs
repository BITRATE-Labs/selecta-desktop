//! Timing hints, analysis and annotations for the loaded tracks.
use super::*;

impl Desk {
    pub(super) fn buffer_hints(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let side = field(v, "side")?;
        let id = field(v, "id")?;
        let rev = field(v, "rev")?;
        let mut positions: Vec<usize> = field(v, "positions")?;
        ensure!(
            side < DECKS && positions.len() <= 8,
            "Invalid audio positions"
        );
        if v["share"] == true {
            self.mode
                .lock()
                .session()?
                .buffer_hints(side, id, rev, &positions);
            if let Some(track) = self.lib.arriving(id) {
                track.hint(&positions);
            }
        }
        if let Some(frame) = v["pending"].as_u64() {
            positions.insert(0, frame as usize);
        }
        self.stems.set_hints(side, id, rev, &positions);
        Ok(Value::Null)
    }

    pub(super) fn cover_image(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let row = self.lib.lookup(field::<Id>(v, "id")?)?;
        let image = embedded_cover(&row.path).and_then(|data| crate::art::data_url(&data));
        Ok(image.map_or(Value::Null, Value::String))
    }

    pub(super) fn read_spectrum(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let phones = v["phones"] == true;
        let mut block = spectrum::buffer();
        let route = self.route.lock().clone();
        match route {
            Source::Live(l) if phones || v["speakers"] == true => {
                l.lock().monitor_spectrum.read(phones, &mut block)
            }
            Source::Live(l) => l.lock().spectrum.read(false, &mut block),
            Source::Review(r) => r.lock().spectrum.read(phones, &mut block),
        }
        Ok(json!(spectrum::measure(&block)))
    }

    pub(super) fn record_phrases(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let side: usize = field(v, "side")?;
        let markers: Vec<phrases::PhraseMarker> = field(v, "markers")?;
        let primary = phrases::primary_drop(&markers, field(v, "primary")?);
        let mode = self.mode.lock();
        let Mode::Active(session) = &*mode else {
            return Ok(Value::Null);
        };
        let mut live = session.live.lock();
        let deck = *live.mix.board.decks.get(side).context("Invalid deck")?;
        if let Some(lines) = selecta_desk::catalog::PhraseLines::read(&deck, v)? {
            self.phrase_lines.lock()[side] = lines;
            if let Some(rec) = &mut live.recorder {
                for marker in &markers {
                    marker.validate(deck.length as u64)?;
                }
                rec.record_phrases(side, &deck, markers, primary);
            }
        }
        Ok(Value::Null)
    }
}
