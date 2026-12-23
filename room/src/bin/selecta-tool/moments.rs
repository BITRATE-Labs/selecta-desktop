//! Exact edit pairs on the master. A continuous double may contain several
//! stretches of source audio, e.g. when one deck loops or jumps a phrase.
use selecta_engine::{
    Board, DECKS, Id, Marks, beat,
    take::{History, Row},
};
use serde::Serialize;

#[derive(Serialize, Debug, Clone, Copy)]
struct Point {
    frame: f64,
    bar: i64,
    beat: i64,
    beats_from_drop: f64,
}
impl Point {
    fn new(frame: f64, grid: Marks) -> Self {
        let step = beat(grid.bpm);
        let relative = (frame - grid.grid) / step;
        // Straight grids often land between samples. A rounded-down
        // downbeat still belongs to the new bar when within half a sample.
        let n = (relative + 0.500001 / step).floor() as i64;
        let index = n.div_euclid(4);
        Self {
            frame,
            bar: if index < 0 { index } else { index + 1 },
            beat: n.rem_euclid(4) + 1,
            beats_from_drop: (frame - grid.drop) / step,
        }
    }
}
#[derive(Serialize)]
struct Source {
    from: Point,
    until: Point,
    grid: Marks,
    speed: f64,
}
#[derive(Serialize)]
struct Section {
    start: u64,
    end: u64,
    sources: [Source; 2],
}
#[derive(Serialize)]
pub(super) struct Double {
    start: u64,
    end: u64,
    decks: [usize; 2],
    ids: [Id; 2],
    revisions: [u64; 2],
    channel_peaks: [f32; 2],
    master_peak: f32,
    sections: Vec<Section>,
}
#[derive(Default)]
struct Collector {
    last: [[Option<usize>; DECKS]; DECKS],
    spans: Vec<Double>,
}

impl Collector {
    fn accept(&mut self, row: &Row, b: &Board) {
        if b.master <= 0. {
            return;
        }
        let peaks = row.levels.channels();
        for a in 0..DECKS - 1 {
            if peaks[a] <= 0. {
                continue;
            }
            for c in a + 1..DECKS {
                if peaks[c] <= 0. {
                    continue;
                }
                let pair = [a, c];
                let ids = pair.map(|i| b.decks[i].id);
                if ids.contains(&Id::default()) {
                    continue;
                }
                let revisions = pair.map(|i| b.decks[i].rev);
                let index = match self.last[a][c] {
                    Some(idx)
                        if self.spans[idx].end == row.at
                            && self.spans[idx].ids == ids
                            && self.spans[idx].revisions == revisions =>
                    {
                        idx
                    }
                    _ => {
                        let idx = self.spans.len();
                        self.spans.push(Double {
                            start: row.at,
                            end: row.at,
                            decks: pair.map(|i| i + 1),
                            ids,
                            revisions,
                            channel_peaks: [0.; 2],
                            master_peak: 0.,
                            sections: vec![],
                        });
                        self.last[a][c] = Some(idx);
                        idx
                    }
                };
                let d = &mut self.spans[index];
                d.end = row.at + u64::from(row.n);
                d.master_peak = d.master_peak.max(row.levels.master);
                for (i, src) in pair.into_iter().enumerate() {
                    d.channel_peaks[i] = d.channel_peaks[i].max(peaks[src])
                }
                let speed = pair.map(|i| if row.play[i] { b.speed(i) } else { 0. });
                let split = d.sections.last().is_none_or(|seg| {
                    pair.iter().enumerate().any(|(i, &side)| {
                        let prev = &seg.sources[i];
                        prev.grid != b.decks[side].marks
                            || prev.speed != speed[i]
                            || (prev.until.frame - row.pos[side]).abs() > 1e-3
                    })
                });
                if split {
                    let sources = std::array::from_fn(|k| {
                        let i = pair[k];
                        let grid = b.decks[i].marks;
                        let from = Point::new(row.pos[i], grid);
                        Source {
                            from,
                            until: from,
                            grid,
                            speed: speed[k],
                        }
                    });
                    d.sections.push(Section {
                        start: row.at,
                        end: d.end,
                        sources,
                    });
                }
                let seg = d.sections.last_mut().unwrap();
                seg.end = d.end;
                for (k, &side) in pair.iter().enumerate() {
                    let src = &mut seg.sources[k];
                    src.until = Point::new(row.pos[side] + f64::from(row.n) * src.speed, src.grid);
                }
            }
        }
    }
}

pub(super) fn doubles(h: &History) -> Vec<Double> {
    let mut collector = Collector::default();
    for row in &h.rows {
        collector.accept(row, &h.inspect(row.at).sound);
    }
    collector.spans
}

#[cfg(test)]
mod tests {
    use super::*;
    use selecta_engine::Levels;
    #[test]
    fn an_early_rounded_downbeat_has_the_new_bar_and_a_pickup_is_negative() {
        let marks = Marks {
            bpm: 174.,
            grid: 24000.,
            ..Default::default()
        };
        let frame = marks.grid + beat(174.) * 64.;
        let p = Point::new(frame.round(), marks);
        assert_eq!((p.bar, p.beat), (17, 1));
        let p = Point::new(marks.grid - 1., marks);
        assert_eq!((p.bar, p.beat), (-1, 4));
    }
    #[test]
    fn cue_is_private_gaps_split_doubles_and_a_jump_splits_only_the_source() {
        let mut b = Board::default();
        for (i, d) in b.decks.iter_mut().enumerate() {
            d.id = Id([i as u8 + 1; 32]);
        }
        let mut c = Collector::default();
        let mut row = Row {
            at: 0,
            n: 480,
            seq: 1,
            pos: [0.; DECKS],
            play: [true; DECKS],
            levels: Levels {
                a: 0.7,
                phones: 0.5,
                ..Default::default()
            },
            phones: Default::default(),
        };
        c.accept(&row, &b);
        assert!(c.spans.is_empty());
        for n in 1..=6 {
            row.at = n * 480;
            row.pos = [row.at as f64; DECKS];
            if n >= 3 {
                row.pos[1] += 24000.;
            }
            row.levels.b = if n == 4 { 0. } else { 0.4 };
            b.master = if n == 6 { 0. } else { 1. };
            c.accept(&row, &b);
        }
        assert_eq!(c.spans.len(), 2);
        assert_eq!(c.spans[0].decks, [1, 2]);
        assert_eq!((c.spans[0].start, c.spans[0].end), (480, 1920));
        assert_eq!((c.spans[1].start, c.spans[1].end), (2400, 2880));
        assert_eq!(c.spans[0].sections.len(), 2);
        assert_eq!(c.spans[0].sections[1].sources[1].from.frame, 25440.);
        row.at = 3360;
        row.levels.c = 0.1;
        row.levels.d = 0.1;
        b.master = 1.;
        c.accept(&row, &b);
        assert_eq!(c.spans.len(), 8);
    }
}
