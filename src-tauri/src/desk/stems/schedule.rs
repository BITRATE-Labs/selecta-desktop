//! Order six-second stem regions by the time the mixer will need them.
//! This is local to the desk. A missing remote input window is never read.
use super::*;
use selecta_desk::catalog::PhraseLines;

const WINDOW_MS: u64 = CHUNK as u64 * 1000 / RATE as u64;

#[derive(Clone, Copy)]
pub(super) struct Hints {
    pub id: Id,
    pub rev: u64,
    pub positions: predict::Hints,
    pub pending: Option<usize>,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(super) enum Need {
    Immediate,
    Phrase,
    Drop,
    Landmark,
    Fill,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Route {
    Master,
    Playing,
    Ready,
}

fn route(board: &Board, i: usize, external: bool) -> Route {
    let d = board.decks[i];
    if !d.playing || d.holding || d.key_preview || external || board.base_speed(i) <= 0. {
        return Route::Ready;
    }
    if d.trim > 0.01 && board.channel_gain(i) > 0.01 && board.master > 0.01 && d.parts != 0 {
        Route::Master
    } else {
        Route::Playing
    }
}

// End of the following full phrase, then the end of the current or upcoming
// drop. Do not use a stale analysis after a deck change. At a boundary the
// next phrase begins immediately. A section ending on a page edge is exclusive.
fn bounds(d: Deck, lines: &PhraseLines) -> (usize, usize) {
    let pos = (d.pos as usize).min(d.length.saturating_sub(1));
    let current = lines.id == d.id && lines.rev == d.rev;
    let phrase = if (30.0..=360.).contains(&d.marks.bpm) {
        (64. * beat(d.marks.bpm)).round() as usize
    } else {
        CHUNK * 4
    };
    let mut near = pos.saturating_add(phrase * 2).min(d.length);
    if current && !lines.lines.is_empty() {
        let next = lines.lines.partition_point(|&at| at <= pos as u64);
        near = lines
            .lines
            .get(next + 1)
            .map_or(d.length, |&end| end as usize)
            .clamp(pos, d.length);
    }
    let tail = if current {
        lines
            .drops
            .iter()
            .find(|&&[start, end]| start < end && end > pos as u64 && end <= d.length as u64)
            .map_or(near, |pair| pair[1] as usize)
    } else if d.marks.drop > 0. {
        (d.marks.drop as usize)
            .saturating_add(phrase * 2)
            .min(d.length)
    } else {
        near
    };
    (near, tail.max(near))
}

pub(super) type Rank = ((Need, u64), usize, usize);

pub(super) struct Plan {
    at: usize,
    pos: usize,
    speed: f64,
    reverse: bool,
    route: Route,
    near: usize,
    through: usize,
    loop_page: Option<usize>,
    pending: Option<usize>,
    order: Vec<usize>,
}

impl Plan {
    pub fn new(
        board: &Board,
        i: usize,
        external: bool,
        lines: &PhraseLines,
        hints: Option<Hints>,
    ) -> Self {
        let d = board.decks[i];
        let hints = hints.filter(|h| d.id == h.id && d.rev == h.rev);
        let (near, through) = bounds(d, lines);
        let speed = board.speed(i);
        let reverse = speed < 0.;
        let loop_page = d.looping().then(|| {
            let edge = if reverse {
                (d.loop_out as usize).saturating_sub(1)
            } else {
                d.loop_in as usize
            };
            edge / CHUNK
        });
        Self {
            at: focus(d),
            pos: (d.pos as usize).min(d.length.saturating_sub(1)),
            speed: speed.abs().clamp(0.05, 8.),
            reverse,
            route: route(board, i, external),
            near,
            through,
            loop_page,
            pending: hints
                .and_then(|h| h.pending)
                .filter(|&at| at < d.length)
                .map(|at| at / CHUNK),
            order: stem_order(d, hints.map(|h| h.positions).unwrap_or_default()),
        }
    }

    fn ahead(&self, page: usize) -> Option<usize> {
        if page == self.at {
            Some(0)
        } else if self.reverse {
            self.pos.checked_sub((page + 1) * CHUNK)
        } else {
            (page * CHUNK).checked_sub(self.pos)
        }
    }

    fn linear(&self, page: usize, distance: usize, wait: u64) -> Need {
        if self.route != Route::Ready && wait <= WINDOW_MS {
            return Need::Immediate;
        }
        if self.reverse {
            if distance < self.near - self.pos || distance < 2 * CHUNK {
                return Need::Phrase;
            }
        } else if page * CHUNK < self.near {
            return Need::Phrase;
        } else if page * CHUNK < self.through {
            return Need::Drop;
        }
        Need::Fill
    }

    /// Give a deck in the mix a lead over a playing cue deck, and both a
    /// lead over a parked one. A new playhead or pending seek still wins
    /// over preparing a distant section. Speed converts source to wall time.
    pub fn due(&self, page: usize) -> (Need, u64) {
        let lead = self.route as u64 * WINDOW_MS;
        if page == self.at || Some(page) == self.pending {
            return (Need::Immediate, lead);
        }
        if Some(page) == self.loop_page {
            return (Need::Immediate, lead + 1);
        }
        if let Some(distance) = self.ahead(page) {
            let wait = (distance as f64 * 1000. / RATE as f64 / self.speed) as u64;
            let need = self.linear(page, distance, wait);
            if need != Need::Fill {
                let bias = if need == Need::Immediate {
                    lead
                } else {
                    lead * 2
                };
                return (need, wait + bias);
            }
        }
        if let Some(n) = self.order.iter().position(|&p| p == page) {
            (Need::Landmark, n as u64)
        } else {
            (Need::Fill, 0)
        }
    }

    // Equal decks take turns, including the low-priority fill once every
    // playhead is covered. `nth` counts the sections of one deck.
    pub fn rank(&self, page: usize, nth: usize, side: usize, turn: usize) -> Rank {
        // A long phrase on a parked deck must not hold up an earlier
        // deadline inside the drop playing on another deck.
        let deadline = match self.due(page) {
            (Need::Drop, time) => (Need::Phrase, time + WINDOW_MS),
            due => due,
        };
        (deadline, nth, (side + DECKS - turn) % DECKS)
    }

    /// The next `n` sections of this deck, without those already `taken`.
    pub fn targets(&self, c: &Clip, mut taken: Vec<usize>, n: usize) -> Vec<usize> {
        let first = taken.len();
        while taken.len() < first + n
            && let Some(page) = self.target(c, &taken)
        {
            taken.push(page);
        }
        taken.split_off(first)
    }

    // The nearest unprepared page can beat a saved cue many bars away.
    // Look only at the first gap in each direction, not every possible pair.
    fn target(&self, c: &Clip, taken: &[usize]) -> Option<usize> {
        let ready = |&p: &usize| {
            p < c.detail_len()
                && !taken.contains(&p)
                && !c.detail_ready(p)
                && c.detail_input_ready(p)
        };
        if ready(&self.at) {
            return Some(self.at);
        }
        let linear = if self.reverse {
            (0..=self.at).rev().find(ready)
        } else {
            (self.at..c.detail_len()).find(ready)
        };
        [
            linear,
            self.pending.filter(ready),
            self.loop_page.filter(ready),
            next(c, self.at, &self.order, taken),
        ]
        .into_iter()
        .flatten()
        .min_by_key(|&page| self.due(page))
    }
}

#[cfg(test)]
mod tests;
