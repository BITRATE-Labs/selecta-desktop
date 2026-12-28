//! Whether two tracks hold the same recording, and where each moment of one
//! is in the other. Three steps: a stored fingerprint finds the few tracks
//! worth comparing (`print`), the waveforms are laid over each other
//! (`align`), and every half second must then agree in every band (`check`).
//! A wrong link plays the wrong track, so anything in doubt is level C.
use crate::Entry;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

mod align;
mod check;
mod print;
mod sound;
use align::{Coarse, Line, lines, lock};
use check::{B, BLOCK, Block, Check, check, middle};
pub use print::{ENOUGH, Search, print, print_while};
pub use sound::Sound;

type Current<'a> = &'a dyn Fn() -> bool;
const STOPPED: &str = "Comparison stopped";

/// Check for playback between short batches, keeping each sample loop
/// straight and each pass in its original order.
fn collect_while<T>(
    count: usize,
    batch: usize,
    current: Current,
    mut make: impl FnMut(usize) -> T,
) -> Result<Vec<T>> {
    anyhow::ensure!(current(), STOPPED);
    let mut out = Vec::with_capacity(count);
    for start in (0..count).step_by(batch) {
        anyhow::ensure!(current(), STOPPED);
        out.extend((start..(start + batch).min(count)).map(&mut make));
    }
    Ok(out)
}

/// Room for each band above half of what the pair usually leaves, in dB.
/// Learned from lossy, limited and resampled copies.
const ROOM: [f32; B] = [
    14.5, 10.5, 7.5, 5.5, 4.8, 6., 6.2, 5., 3., 2., 0.8, 1.2, 0.8, 0.5, 0.2, 0., 0., 0.8, 1., 4.2,
    5.2, 6., 5.5, 5.8,
];
const LIMIT: f32 = 5.;
/// Likeness from which half a second counts as the same sound.
const GOOD: f32 = 0.55;
/// Half seconds a second line must win before it is believed.
const SWITCH: f32 = 4.;
/// Tone and loudness may differ by this many dB: a turntable, a 6 dB limiter.
const BENT: f32 = 5.;
const PUMP: f32 = 6.5;
/// Seconds of sound that may be missing at the ends of the same recording.
const HEAD: f64 = 1.;
const TAIL: f64 = 5.;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum Level {
    /// The same audio, every sample.
    A,
    /// The same recording from start to end: another encoding, level, limiter,
    /// clock or silence at the ends.
    B,
    /// Shares sound or arrangement: another version, or a damaged copy.
    C,
    D,
}

/// Seconds of the first track proved equal: `t` is at `offset + rate * t` in
/// the second.
#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
pub struct Stretch {
    pub from: f64,
    pub to: f64,
    pub offset: f64,
    pub rate: f64,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum What {
    /// Seconds only one of them has, before and after the shared part.
    Start,
    End,
    /// Seconds the second one adds, or leaves out below zero.
    Cut,
    /// Other sound for the same time.
    Replaced,
    /// Something louder in one of them, by dB.
    Bass,
    Middle,
    Top,
    /// Percent faster. The key moves along.
    Speed,
    /// The same arrangement in another sound: a new key, tempo or performance.
    Arrangement,
    /// dB between bands, and dB of moving loudness.
    Tone,
    Loudness,
    /// Fits just as well this many seconds away, so no cue has one place.
    Repeats,
    /// Too little sound to be sure.
    Short,
    /// The names call them different versions.
    Names,
}
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct Difference {
    pub what: What,
    /// Where, in seconds of the first track. Both zero for the whole track.
    pub from: f64,
    pub to: f64,
    /// Above zero the second track has more.
    pub by: f64,
}

#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct Verdict {
    pub level: Level,
    pub stretches: Vec<Stretch>,
    pub differs: Vec<Difference>,
}
impl Verdict {
    /// Where a moment of the first track is in the second. None where the
    /// sound wasn't proved equal: a cue must not move there.
    pub fn carry(&self, t: f64) -> Option<f64> {
        // Earlier cached verdicts kept a single timing line through a mute.
        if self.differs.iter().any(|d| (d.from..d.to).contains(&t)) {
            return None;
        }
        let s = self
            .stretches
            .iter()
            .find(|s| (s.from..=s.to).contains(&t))?;
        Some(s.offset + s.rate * t)
    }
    /// The same answer with the two tracks exchanged.
    pub fn turned(&self) -> Self {
        let near = |t: f64| {
            let away = |s: &&Stretch| (s.from - t).max(t - s.to).max(0.);
            self.stretches
                .iter()
                .min_by(|x, y| away(x).total_cmp(&away(y)))
                .map_or(t, |s| s.offset + s.rate * t)
        };
        let whole = |d: &Difference| d.from == 0. && d.to == 0.;
        Self {
            level: self.level,
            stretches: self
                .stretches
                .iter()
                .map(|s| Stretch {
                    from: s.offset + s.rate * s.from,
                    to: s.offset + s.rate * s.to,
                    offset: -s.offset / s.rate,
                    rate: 1. / s.rate,
                })
                .collect(),
            differs: self
                .differs
                .iter()
                .map(|d| Difference {
                    from: if whole(d) { 0. } else { near(d.from) },
                    to: if whole(d) { 0. } else { near(d.to) },
                    by: -d.by,
                    ..d.clone()
                })
                .collect(),
        }
    }
    /// Names can't prove a link, but they can forbid one.
    pub fn heed_names(mut self, a: &Entry, b: &Entry) -> Self {
        if self.level == Level::B && version(&a.title) != version(&b.title) {
            self.level = Level::C;
            self.differs.push(whole(What::Names, 0.));
        }
        self
    }
}
fn whole(what: What, by: f64) -> Difference {
    Difference {
        what,
        from: 0.,
        to: 0.,
        by,
    }
}

/// Words for a version that can differ by less than the comparison notices,
/// such as a quiet voice. Any other version shows in the sound.
fn version(title: &str) -> Vec<&'static str> {
    const WORDS: [&str; 6] = [
        "remaster",
        "instrumental",
        "dub",
        "clean",
        "dirty",
        "explicit",
    ];
    let title = title.to_lowercase();
    let named: Vec<&str> = title
        .split(|c: char| !c.is_alphanumeric())
        .map(|w| w.strip_suffix("ed").unwrap_or(w))
        .collect();
    WORDS.into_iter().filter(|w| named.contains(w)).collect()
}

/// One line and how well it explains each half second of `a`.
struct Fit {
    line: Line,
    check: Check,
    score: Vec<f32>,
}
impl Fit {
    /// What this pair leaves over in each band when nothing is wrong.
    fn usual(&self) -> [f32; B] {
        std::array::from_fn(|b| {
            let mut v: Vec<f32> = self.same().map(|k| k.left[b]).collect();
            if v.is_empty() {
                return -10.;
            }
            middle(&mut v).max(-36.)
        })
    }
    fn same(&self) -> impl Iterator<Item = &Block> {
        let blocks = self.check.blocks.iter();
        blocks.filter(|k| k.active && k.like > GOOD)
    }
}
fn excess(k: &Block, usual: &[f32; B], b: usize) -> f32 {
    k.left[b] - 0.5 * usual[b] - ROOM[b]
}
/// How far a moment is beyond this pair's usual rest, and in which band.
fn odd(k: &Block, usual: &[f32; B]) -> (f32, usize) {
    (0..B)
        .map(|b| (excess(k, usual, b), b))
        .max_by(|x, y| x.0.total_cmp(&y.0))
        .unwrap()
}
fn bad(k: &Block, usual: &[f32; B]) -> bool {
    k.active && (odd(k, usual).0 > LIMIT || k.like < GOOD)
}

/// Compares every moment of both. Seconds of work for related tracks.
pub fn compare(a: &Sound, b: &Sound, current: Current) -> Result<Verdict> {
    if a.exact == b.exact {
        return Ok(Verdict {
            level: Level::A,
            stretches: vec![Stretch {
                from: 0.,
                to: a.secs,
                offset: 0.,
                rate: 1.,
            }],
            differs: vec![],
        });
    }
    let coarse = Coarse::new(a, b, 1., 1, current)?;
    let (lines, top) = lines(a, b, &coarse, current)?;
    let rows = (a.secs / BLOCK) as usize + 1;
    let active: Vec<bool> = (0..rows)
        .map(|i| a.active((i as f64 + 0.5) * BLOCK))
        .collect();
    let fits = fits(a, b, &lines, &coarse, &active, current)?;
    let route = route(&fits, &active);
    let mut runs = vec![];
    let share = |l: usize| (0..rows).filter(|&i| route[i] == l && active[i]).count();
    let Some(main) = (0..fits.len()).max_by_key(|&l| share(l)) else {
        return apart(a, b, top, current);
    };
    let matched: usize = (0..fits.len()).map(share).sum();
    let usual = fits[main].usual();
    let found = walk(a, &fits, &route, &usual, &mut runs);
    let l0 = fits[main].line;
    let Some(mut differs) = outside_runs(a, b, &fits, &runs, l0.rate) else {
        return apart(a, b, top, current);
    };
    let steady = runs.len() == 1 && found.differs.is_empty();
    differs.extend(found.differs.iter().take(12).cloned());
    fits[main].changes(found.blocks, &mut differs);
    if steady && let Some(away) = twin(a, b, &lines, &fits[main], found.blocks, current)? {
        differs.push(whole(What::Repeats, away));
        // The place is a guess, so no cue may use it.
        runs.clear();
    }
    if differs.is_empty() {
        return Ok(Verdict {
            level: Level::B,
            stretches: vec![Stretch {
                from: (-l0.offset / l0.rate).max(0.),
                to: a.secs.min((b.secs - l0.offset) / l0.rate),
                offset: l0.offset,
                rate: l0.rate,
            }],
            differs,
        });
    }
    let heard = active.iter().filter(|x| **x).count();
    if matched * 10 < heard && matched as f64 * BLOCK <= 45. {
        return apart(a, b, top, current);
    }
    remove_repeated(&mut runs, &fits, &active, b, &mut differs);
    Ok(Verdict {
        level: Level::C,
        stretches: matching_parts(&runs, &fits, a.secs, &found.differs),
        differs,
    })
}

// A replacement can stay perfectly in time. Split the line wherever the
// audio differs, using all the windows even when the summary lists only 12.
fn matching_parts(runs: &[Run], fits: &[Fit], end: f64, gaps: &[Difference]) -> Vec<Stretch> {
    let mut parts = Vec::new();
    for run in runs {
        let line = fits[run.fit].line;
        let mut from = run.from.max(0.);
        let to = run.to.min(end);
        let part = |from, to| Stretch {
            from,
            to,
            offset: line.offset,
            rate: line.rate,
        };
        for gap in gaps.iter().take_while(|gap| gap.from < to) {
            if from < gap.from {
                parts.push(part(from, gap.from));
            }
            from = from.max(gap.to);
        }
        if from < to {
            parts.push(part(from, to));
        }
    }
    parts
}

/// What either track adds before, between or after the shared spans.
fn outside_runs(
    a: &Sound,
    b: &Sound,
    fits: &[Fit],
    runs: &[Run],
    rate: f64,
) -> Option<Vec<Difference>> {
    let (first, last) = runs.first().zip(runs.last())?;
    let mut differs = vec![];
    // Sound outside the shared part: loud, and at all. The first and last
    // half second may start a moment inside it.
    let (start, end) = (first.from - 0.05, last.to + 0.15);
    let (s, e) = (fits[first.fit].line.at(start), fits[last.fit].line.at(end));
    for (track, sign, start, end) in [(a, -1., start, end), (b, 1., s, e)] {
        for (what, from, to, most, faint, at) in [
            (What::Start, 0., start, HEAD, 4. * HEAD, first.from),
            (What::End, end, track.secs, TAIL, 2. * TAIL, last.to),
        ] {
            let extra = track.heard(from, to, 45.);
            if track.heard(from, to, 30.) > most || extra > faint {
                differs.push(Difference {
                    what,
                    from: at,
                    to: at,
                    by: sign * extra,
                });
            }
        }
    }
    for w in runs.windows(2) {
        let there = fits[w[1].fit].line.at(w[1].from) - fits[w[0].fit].line.at(w[0].to);
        let by = there - (w[1].from - w[0].to) * rate;
        differs.push(Difference {
            what: if by.abs() < 0.002 {
                What::Replaced
            } else {
                What::Cut
            },
            from: w[0].to,
            to: w[1].from,
            by,
        });
    }
    Some(differs)
}

impl Fit {
    /// Tone, loudness and speed are properties of the full match.
    fn changes(&self, blocks: usize, differs: &mut Vec<Difference>) {
        let l0 = self.line;
        let mut tone = self.check.tone[2..19].to_vec();
        tone.sort_by(f32::total_cmp);
        let bent = tone[16] - tone[0];
        let mut gains: Vec<f32> = self.same().map(|k| k.gain).collect();
        let mid = middle(&mut gains);
        let mut moves: Vec<f32> = gains.iter().map(|x| (x - mid).abs()).collect();
        moves.sort_by(f32::total_cmp);
        let pump = moves.get(moves.len() * 19 / 20).copied().unwrap_or(0.);
        let faster = (1. / l0.rate - 1.) * 100.;
        let short = blocks as f64 * BLOCK < 10. || l0.hits * 2 < l0.probes;
        for (yes, what, by) in [
            (bent > BENT, What::Tone, bent.into()),
            (pump > PUMP, What::Loudness, pump.into()),
            ((l0.rate - 1.).abs() > 0.008, What::Speed, faster),
            (short, What::Short, 0.),
        ] {
            if yes {
                differs.push(whole(what, by));
            }
        }
    }
}

/// Keep a cue only where the matching position is unambiguous.
fn remove_repeated(
    runs: &mut Vec<Run>,
    fits: &[Fit],
    active: &[bool],
    b: &Sound,
    differs: &mut Vec<Difference>,
) {
    let rows = active.len();
    runs.retain(|r| {
        let row = |t: f64| ((t / BLOCK).round() as usize).min(rows);
        let part: Vec<usize> = (row(r.from)..row(r.to)).filter(|&i| active[i]).collect();
        let own = fits[r.fit].line;
        let twin = fits.iter().find(|f| {
            let there = |i: &&usize| {
                let t = f.line.at((**i as f64 + 0.5) * BLOCK);
                (0. ..b.secs).contains(&t)
            };
            let both = part.iter().filter(there).count();
            let good = part.iter().filter(|i| f.score[**i] > GOOD).count();
            f.line.offset != own.offset && both * 2 >= part.len() && good * 20 >= both * 19
        });
        if let Some(f) = twin {
            differs.push(whole(What::Repeats, f.line.offset - own.offset));
        }
        twin.is_none()
    });
}

/// Check lines until they explain nearly all of `a`.
fn fits(
    a: &Sound,
    b: &Sound,
    lines: &[Line],
    coarse: &Coarse,
    active: &[bool],
    current: Current,
) -> Result<Vec<Fit>> {
    let rows = active.len();
    let heard = active.iter().filter(|x| **x).count().max(1);
    let mut fits: Vec<Fit> = vec![];
    let mut queue: VecDeque<Line> = lines
        .iter()
        .copied()
        .filter(|l| l.hits * 10 >= l.probes)
        .collect();
    let mut covered = 0;
    let mid = a.secs / 2.;
    while let Some(line) = queue.pop_front() {
        if fits.len() >= 8 {
            break;
        }
        let known = |f: &Fit| (f.line.at(mid) - line.at(mid)).abs() < 0.002;
        if fits.iter().any(known) {
            continue;
        }
        let Some(check) = check(a, b, &line, current)? else {
            continue;
        };
        let mut score = vec![0f32; rows];
        for k in &check.blocks {
            score[((k.t / BLOCK).round() as usize).min(rows - 1)] = k.like;
        }
        fits.push(Fit { line, check, score });
        let good = (0..rows)
            .filter(|&i| active[i] && fits.iter().any(|f| f.score[i] > GOOD))
            .count();
        if good * 100 >= heard * 98 {
            break;
        }
        // Dropouts leave lines a fraction of a second beside a true one. Try
        // those before the other bars of a loop.
        if good > covered + heard / 20 {
            try_neighbors(a, b, coarse, &line, &mut queue, current)?;
        }
        covered = good;
    }
    Ok(fits)
}

fn try_neighbors(
    a: &Sound,
    b: &Sound,
    coarse: &Coarse,
    line: &Line,
    queue: &mut VecDeque<Line>,
    current: Current,
) -> Result<()> {
    for guess in coarse.beside(line).into_iter().rev() {
        if let Some(l) = lock(a, b, guess, current)? {
            queue.push_front(l);
        }
    }
    Ok(())
}

/// Which fit explains each half second best, or `fits.len()` for none.
/// Changing has a price.
fn route(fits: &[Fit], active: &[bool]) -> Vec<usize> {
    let n = fits.len();
    let best = |cost: &[f32]| {
        (0..=n)
            .max_by(|x, y| cost[*x].total_cmp(&cost[*y]))
            .unwrap()
    };
    let mut cost = vec![0f32; n + 1];
    let mut from: Vec<Vec<usize>> = vec![];
    for (i, active) in active.iter().enumerate() {
        let j = best(&cost);
        let changed = cost[j] - SWITCH;
        let mut back: Vec<usize> = (0..=n).collect();
        for s in 0..=n {
            if changed > cost[s] {
                (cost[s], back[s]) = (changed, j);
            }
            if *active {
                cost[s] += fits.get(s).map_or(GOOD, |f| f.score[i].min(0.8));
            }
        }
        from.push(back);
    }
    let mut s = best(&cost);
    let mut route = vec![n; active.len()];
    for (at, back) in route.iter_mut().zip(from).rev() {
        *at = s;
        s = back[s];
    }
    route
}

/// Seconds of `a` that follow one fit.
struct Run {
    fit: usize,
    from: f64,
    to: f64,
}
#[derive(Default)]
struct Walk {
    /// Half seconds with sound that were looked at.
    blocks: usize,
    differs: Vec<Difference>,
    /// The worst band of the latest difference.
    worst: f32,
}
impl Walk {
    fn inspect(&mut self, blocks: &[&Block], usual: &[f32; B]) {
        for k in blocks.iter().filter(|k| k.active) {
            self.blocks += 1;
            if !bad(k, usual) {
                continue;
            }
            let (much, band) = odd(k, usual);
            let hot: Vec<f32> = (0..B)
                .filter(|&b| excess(k, usual, b) > LIMIT.min(much - 3.))
                .map(|b| k.more[b])
                .collect();
            let new = Difference {
                what: match band {
                    0..=6 => What::Bass,
                    7..=17 => What::Middle,
                    _ => What::Top,
                },
                from: k.t,
                to: k.t + BLOCK,
                by: f64::from(hot.iter().sum::<f32>() / hot.len().max(1) as f32),
            };
            match self.differs.last_mut() {
                Some(d) if k.t - d.to < 1.6 => {
                    d.to = new.to;
                    if much > self.worst {
                        (self.worst, d.what, d.by) = (much, new.what, new.by);
                    }
                }
                _ => {
                    self.worst = much;
                    self.differs.push(new);
                }
            }
        }
    }
}

fn span(inside: &[&Block], opens: bool, closes: bool, usual: &[f32; B]) -> Option<(usize, usize)> {
    // Half a second across a cut belongs to neither side.
    let good = |k: &&Block| !bad(k, usual);
    let first = if opens {
        0
    } else {
        inside.iter().position(good).unwrap_or(0)
    };
    let last = if closes {
        inside.len()
    } else {
        inside
            .iter()
            .rposition(good)
            .map_or(inside.len(), |p| p + 1)
    };
    (first < last).then_some((first, last))
}

/// Turn the route into runs and look at every half second inside.
fn walk(a: &Sound, fits: &[Fit], route: &[usize], usual: &[f32; B], runs: &mut Vec<Run>) -> Walk {
    let mut found = Walk {
        worst: f32::MIN,
        ..Default::default()
    };
    let mut at = 0;
    for part in route.chunk_by(|x, y| x == y) {
        let (start, end) = (at, at + part.len());
        at = end;
        let Some(fit) = fits.get(part[0]) else {
            continue;
        };
        let edge = |i: usize| (i as f64 - 0.5) * BLOCK;
        let (opens, closes) = (start == 0, end == route.len());
        let inside: Vec<&Block> = fit
            .check
            .blocks
            .iter()
            .filter(|k| (opens || k.t >= edge(start)) && (closes || k.t < edge(end)))
            .collect();
        let Some((first, last)) = span(&inside, opens, closes, usual) else {
            continue;
        };
        found.inspect(&inside[first..last], usual);
        let run = Run {
            fit: part[0],
            from: inside[first].t,
            to: (inside[last - 1].t + BLOCK).min(a.secs),
        };
        match runs.last_mut() {
            // The same line again after a gap.
            Some(p) if p.fit == run.fit && run.from - p.to < 1.1 => {
                found.differs.push(Difference {
                    what: What::Replaced,
                    from: p.to,
                    to: run.from.max(p.to + 0.1),
                    by: 0.,
                });
                p.to = run.to;
            }
            _ => runs.push(run),
        }
    }
    found.differs.sort_by(|x, y| x.from.total_cmp(&y.from));
    found
}

/// Another place that fits just as well makes the offset a guess.
fn twin(
    a: &Sound,
    b: &Sound,
    lines: &[Line],
    main: &Fit,
    blocks: usize,
    current: Current,
) -> Result<Option<f64>> {
    let level = |u: &[f32; B]| u[4..18].iter().sum::<f32>() / 14.;
    let mid = a.secs / 2.;
    let others = lines
        .iter()
        .filter(|l| (l.at(mid) - main.line.at(mid)).abs() > 0.002 && l.hits * 20 >= l.probes * 19);
    for &line in others.take(3) {
        let Some(check) = check(a, b, &line, current)? else {
            continue;
        };
        let fit = Fit {
            line,
            check,
            score: vec![],
        };
        let usual = fit.usual();
        let long = fit.check.blocks.iter().filter(|k| k.active).count() * 10 >= blocks * 6;
        if long
            && level(&usual) < level(&main.usual()) + 6.
            && fit.check.blocks.iter().all(|k| !bad(k, &usual))
        {
            return Ok(Some(line.offset - main.line.offset));
        }
    }
    Ok(None)
}

/// Look for a change of speed before trying to align individual moments.
fn tempo_guess(a: &Sound, b: &Sound, top: f32, current: Current) -> Result<(f32, f64)> {
    let (mut best, mut rate) = (top, 1.);
    if top < 0.5 {
        let near: Vec<f64> = (-3..=3).map(|k| 1. + f64::from(k) * 2e-3).collect();
        for i in -7..=7 {
            let stretch = 1. + f64::from(i) * 0.012;
            let coarse = Coarse::new(a, b, stretch, 4, current)?;
            for g in coarse.guesses(&near, 1) {
                if g.score > best {
                    (best, rate) = (g.score, stretch * g.rate);
                }
            }
        }
    }
    Ok((best, rate))
}

/// No shared waveform. The same arrangement may still be there in another
/// key, at another speed or played again.
fn apart(a: &Sound, b: &Sound, top: f32, current: Current) -> Result<Verdict> {
    let (mut best, mut rate) = tempo_guess(a, b, top, current)?;
    let mut line = None;
    if rate != 1. && best > 0.1 {
        let near: Vec<f64> = (-40..=40).map(|k| 1. + f64::from(k) * 1e-4).collect();
        let coarse = Coarse::new(a, b, rate, 1, current)?;
        if let Some(mut g) = coarse.guesses(&near, 1).pop() {
            g.offset *= rate;
            g.rate *= rate;
            (best, rate) = (g.score, g.rate);
            line = lock(a, b, g, current)?.filter(|l| l.hits * 2 > l.probes);
        }
    }
    let same = best >= 0.5;
    let mut differs = vec![];
    if same {
        let rate = line.map_or(rate, |l| l.rate);
        if (rate - 1.).abs() > 0.002 {
            differs.push(whole(What::Speed, (1. / rate - 1.) * 100.));
        }
        if line.is_none() {
            differs.push(whole(What::Arrangement, 0.));
        }
    }
    Ok(Verdict {
        level: if same { Level::C } else { Level::D },
        stretches: vec![],
        differs,
    })
}

#[cfg(test)]
mod tests;
