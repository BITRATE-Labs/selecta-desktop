//! Timing hints, analysis and annotations for the loaded tracks.
use super::*;

impl Desk {
    pub(super) fn buffer_hints(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let hints = selecta_desk::buffer::Hints::read(v)?;
        hints.offer(self, |d, forward| {
            self.marker_change(hints.side, d, forward, false)
        })?;
        // Keep the local decoder and six-second model queue on stable
        // landmarks. The moving blue line only changes the room's order.
        if hints.share
            && let Some(track) = self.lib.arriving(hints.id)
        {
            track.hint(&hints.positions);
        }
        self.stems.set_hints(
            hints.side,
            hints.id,
            hints.rev,
            &hints.positions,
            hints.pending,
        );
        Ok(Value::Null)
    }

    pub(super) fn cover_image(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let size = if v["size"] == "list" {
            crate::art::Size::List
        } else {
            crate::art::Size::Deck
        };
        let data = if let Some(epoch) = v["epoch"].as_u64() {
            let key = v["id"].as_str().context("Missing library row")?;
            if v["jacket"] == true {
                self.jacket(key, epoch, size)?
            } else {
                crate::art::cover(&self.linked_cover_path(key, epoch)?, size)
            }
        } else {
            let row = self.lib.lookup(field::<Id>(v, "id")?)?;
            ensure!(available_file(&row.path), "This file is unavailable");
            crate::art::cover(&row.path, size)
        };
        Ok(data
            .and_then(|data| crate::art::data_url(&data))
            .map_or(Value::Null, Value::String))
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
