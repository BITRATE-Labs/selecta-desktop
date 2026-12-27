//! Where two tracks hold the same moment: `t_b = offset + rate * t_a`, in
//! seconds. Changes of level give candidate lines. The waveform itself then
//! fixes each to a fraction of a sample or drops it.
use super::{Current, STOPPED, sound::*};
use anyhow::{Result, ensure};

const CHUNK: usize = 800; // 8 s of envelope
const PROBES: usize = 48;

#[derive(Clone, Copy, Debug)]
pub(super) struct Line {
    pub offset: f64,
    pub rate: f64,
    /// Probes whose waveform agrees with this line, of all that hold sound.
    pub hits: usize,
    pub probes: usize,
    /// How sharply they agree, added up.
    sharp: f32,
    /// Typical distance of those probes from the line, in seconds.
    pub wander: f64,
}
impl Line {
    pub fn at(&self, t: f64) -> f64 {
        self.offset + self.rate * t
    }
}

/// A line not yet checked on the waveform.
#[derive(Clone, Copy)]
pub(super) struct Guess {
    pub offset: f64,
    pub rate: f64,
    /// Likeness of the level changes, per chunk.
    pub score: f32,
}

/// Likeness of each 8 s of `a` with every place in `b`.
pub(super) struct Coarse {
    chunks: Vec<(usize, Vec<f32>)>,
    la: usize,
    lb: usize,
}
impl Coarse {
    /// `stretch` compares with `b` played at another speed, 1 is as it is.
    pub fn new(a: &Sound, b: &Sound, stretch: f64, every: usize, current: Current) -> Result<Self> {
        let last = b.env.len().saturating_sub(1);
        let played: Vec<[f32; EB]> = (0..(b.env.len() as f64 / stretch) as usize)
            .map(|i| {
                let p = i as f64 * stretch;
                let (u, v) = (
                    b.env[(p as usize).min(last)],
                    b.env[(p as usize + 1).min(last)],
                );
                std::array::from_fn(|k| u[k] + p.fract() as f32 * (v[k] - u[k]))
            })
            .collect();
        let (la, lb) = (a.env.len(), played.len());
        let mut new = Self {
            chunks: vec![],
            la,
            lb,
        };
        if la < CHUNK || lb < CHUNK {
            return Ok(new);
        }
        let n = (lb + CHUNK).next_power_of_two();
        // Two real bands per transform.
        let pack = |x: &[[f32; EB]], p: usize| {
            let mut z = vec![C::default(); n];
            for (z, r) in z.iter_mut().zip(x) {
                *z = C::new(r[2 * p], r[2 * p + 1]);
            }
            fft(&mut z, false);
            z
        };
        let whole: Vec<_> = (0..EB / 2).map(|p| pack(&played, p)).collect();
        let mut energy = vec![0f64; lb + 1];
        for i in 0..lb {
            energy[i + 1] = energy[i] + played[i].iter().map(|v| f64::from(v * v)).sum::<f64>();
        }
        for s in (0..=la - CHUNK).step_by(CHUNK * every) {
            ensure!(current(), STOPPED);
            if !(0..4).any(|k| a.active(s as f64 * 0.01 + 1. + 2. * f64::from(k))) {
                continue;
            }
            let x = &a.env[s..s + CHUNK];
            let own = x.iter().flatten().map(|v| v * v).sum::<f32>();
            let mut g = vec![C::default(); n];
            for (p, whole) in whole.iter().enumerate() {
                for ((g, x), y) in g.iter_mut().zip(pack(x, p)).zip(whole) {
                    *g += x.conj() * y;
                }
            }
            fft(&mut g, true);
            let like = (0..=lb - CHUNK)
                .map(|j| {
                    let theirs = (energy[j + CHUNK] - energy[j]) as f32;
                    g[j].re / n as f32 / (own * theirs).sqrt().max(CHUNK as f32)
                })
                .collect();
            new.chunks.push((s, like));
        }
        Ok(new)
    }

    /// The best lines at each of these speeds, best first.
    pub fn guesses(&self, rates: &[f64], keep: usize) -> Vec<Guess> {
        let half = (CHUNK / 2) as f64;
        let mut all: Vec<(usize, f64, f32)> = vec![];
        let mut sum = vec![0f32; self.la + self.lb];
        for &rate in rates {
            sum.fill(0.);
            for (s, like) in &self.chunks {
                // index = offset + la, offset = j + half - rate * (s + half)
                let base = self.la as isize + (half - rate * (*s as f64 + half)).round() as isize;
                let skip = (-base).max(0) as usize;
                let from = base.max(0) as usize;
                for (o, v) in sum[from.min(self.la + self.lb)..]
                    .iter_mut()
                    .zip(&like[skip.min(like.len())..])
                {
                    *o += (v - 0.2).max(0.);
                }
            }
            for _ in 0..keep {
                let top =
                    |m: (usize, f32), (i, v): (usize, &f32)| if *v > m.1 { (i, *v) } else { m };
                let (i, v) = sum.iter().enumerate().fold((0, 0f32), top);
                if v <= 0. {
                    break;
                }
                all.push((i, rate, v));
                let end = (i + 6).min(sum.len());
                sum[i.saturating_sub(5)..end].fill(0.);
            }
        }
        all.sort_by(|x, y| y.2.total_cmp(&x.2));
        let mut out: Vec<(usize, f64, f32)> = vec![];
        for x in all {
            // Near offsets at a near speed are the same line.
            let same = |y: &(usize, f64, f32)| {
                let (d, r) = (y.0.abs_diff(x.0), (y.1 - x.1).abs());
                d < 60 && r < 0.0012 && d as f64 <= 5. + r * self.la as f64
            };
            if out.len() < keep && !out.iter().any(same) {
                out.push(x);
            }
        }
        let n = self.chunks.len().max(1) as f32;
        out.into_iter()
            .map(|(i, rate, v)| Guess {
                offset: (i as f64 - self.la as f64) * 0.01,
                rate,
                score: v / n,
            })
            .collect()
    }

    /// Offsets within a second of a line that fit some stretch better: what a
    /// dropout or a short cut leaves behind.
    pub fn beside(&self, l: &Line) -> Vec<Guess> {
        let half = (CHUNK / 2) as f64;
        let mut found: Vec<(f64, usize)> = vec![];
        for (s, like) in &self.chunks {
            let j = l.offset * 100. + l.rate * (*s as f64 + half) - half;
            let from = (j - 100.).max(0.) as usize;
            let to = ((j + 101.).max(0.) as usize).min(like.len()).max(from);
            let Some(i) = (from..to).max_by(|x, y| like[*x].total_cmp(&like[*y])) else {
                continue;
            };
            let d = i as f64 - j;
            if like[i] < 0.5 || d.abs() < 4. {
                continue;
            }
            match found.iter_mut().find(|f| (f.0 - d).abs() < 3.) {
                Some(f) => f.1 += 1,
                None => found.push((d, 1)),
            }
        }
        found.sort_by_key(|f| std::cmp::Reverse(f.1));
        found
            .into_iter()
            .take(6)
            .map(|(d, _)| Guess {
                offset: l.offset + d * 0.01,
                rate: l.rate,
                score: 0.,
            })
            .collect()
    }
}

/// Every line the waveform confirms, best first, and the best likeness of the
/// level changes.
pub(super) fn lines(
    a: &Sound,
    b: &Sound,
    coarse: &Coarse,
    current: Current,
) -> Result<(Vec<Line>, f32)> {
    let mut out: Vec<Line> = vec![];
    let mut top = 0f32;
    let mut add = |rates: &[f64], out: &mut Vec<Line>| -> Result<()> {
        for guess in coarse.guesses(rates, 10) {
            top = top.max(guess.score);
            if let Some(l) = lock(a, b, guess, current)? {
                let mid = a.secs / 2.;
                if !out.iter().any(|x| (x.at(mid) - l.at(mid)).abs() < 0.002) {
                    out.push(l);
                }
            }
        }
        out.sort_by(|x, y| y.sharp.total_cmp(&x.sharp));
        Ok(())
    };
    add(&[1.], &mut out)?;
    if out.first().is_none_or(|l| l.hits * 10 < l.probes * 7) {
        let rates: Vec<f64> = (-80..=80).map(|i| 1. + f64::from(i) * 1e-4).collect();
        add(&rates, &mut out)?;
    }
    Ok((out, top))
}

/// Lag of `b` against the line around `t`, in seconds of `b`, and how sharp.
fn probe(a: &Sound, b: &Sound, line: Guess, t: f64) -> Option<(f64, f32)> {
    const N: usize = 16384;
    const WIN: usize = 12000;
    const REACH: usize = 720;
    let from = ((t * SR) as usize).checked_sub(WIN / 2)?;
    let x = a.ms.get(from..from + WIN)?;
    let mut u = vec![C::default(); N];
    let mut v = vec![C::default(); N];
    for (u, x) in u.iter_mut().zip(x) {
        u.re = x[0];
    }
    let start = line.offset * SR + line.rate * from as f64;
    for (i, v) in v.iter_mut().take(WIN + 2 * REACH).enumerate() {
        v.re = sample(&b.ms, start + line.rate * (i as f64 - REACH as f64))[0];
    }
    if v.iter().map(|v| v.re * v.re).sum::<f32>() < 1e-9 * WIN as f32 {
        return None;
    }
    fft(&mut u, false);
    fft(&mut v, false);
    let mut g = vec![C::default(); N];
    let mut total = 0.;
    for k in 68..4096 {
        let c = u[k].conj() * v[k];
        let m = c.norm();
        let w = m.powf(-0.7).min(1e12);
        if m > 1e-20 {
            g[k] = c * w;
            total += m * w;
        }
    }
    fft(&mut g, true);
    let i = (0..=2 * REACH).max_by(|x, y| g[*x].re.total_cmp(&g[*y].re))?;
    if i == 0 || i == 2 * REACH || total <= 0. || g[i].re <= 0. {
        return None;
    }
    let (y0, y1, y2) = (g[i - 1].re, g[i].re, g[i + 1].re);
    let d = f64::from((y0 - y2) / (2. * (y0 - 2. * y1 + y2)));
    Some(((i as f64 + d - REACH as f64) * line.rate / SR, y1 / total))
}

/// Keep probes that agree on offset and drift to within half a millisecond.
/// Each point carries time, lag and sharpness.
fn keep_consensus(points: &mut Vec<(f64, f64, f32)>, duration: f64) {
    const NEAR: f64 = 0.0005;
    let agree = |l: (f64, f64), p: &(f64, f64, f32)| (p.1 - l.0 - l.1 * p.0).abs() < NEAR;
    let count = |l| points.iter().filter(|p| agree(l, p)).count();
    let (mut best, mut hits) = ((0., 0.), 0);
    for (i, p) in points.iter().enumerate() {
        let flat = (p.1, 0.);
        let n = count(flat) + 1; // no drift is the likelier story
        if n > hits {
            (best, hits) = (flat, n);
        }
        for q in &points[i + 1..] {
            let slope = (q.1 - p.1) / (q.0 - p.0);
            if q.0 - p.0 < duration * 0.1 || slope.abs() > 6e-4 {
                continue;
            }
            let l = (p.1 - slope * p.0, slope);
            let n = count(l);
            if n > hits {
                (best, hits) = (l, n);
            }
        }
    }
    points.retain(|p| agree(best, p));
}

/// Fix a guess to the waveform. None when the waveform does not agree.
pub(super) fn lock(a: &Sound, b: &Sound, guess: Guess, current: Current) -> Result<Option<Line>> {
    let Guess { offset, rate, .. } = guess;
    let from = (-offset / rate).max(0.) + 0.3;
    let to = a.secs.min((b.secs - offset) / rate) - 0.3;
    if to - from < 2. {
        return Ok(None);
    }
    let (mut points, mut probes) = (vec![], 0);
    for i in 0..PROBES {
        ensure!(current(), STOPPED);
        let t = from + (to - from) * (i as f64 + 0.5) / PROBES as f64;
        if !a.active(t) || !b.active(offset + rate * t) {
            continue;
        }
        probes += 1;
        if let Some((lag, sharp)) = probe(a, b, guess, t)
            && sharp > 0.12
        {
            points.push((t, lag, sharp));
        }
    }
    keep_consensus(&mut points, to - from);
    if points.len() < 2 {
        return Ok(None);
    }
    let n = points.len() as f64;
    let (mt, md) = (
        points.iter().map(|p| p.0).sum::<f64>() / n,
        points.iter().map(|p| p.1).sum::<f64>() / n,
    );
    let sxx: f64 = points.iter().map(|p| (p.0 - mt).powi(2)).sum();
    let sxy: f64 = points.iter().map(|p| (p.0 - mt) * (p.1 - md)).sum();
    let slope = sxy / sxx.max(1e-9);
    let middle = |mut v: Vec<f64>| {
        v.sort_by(f64::total_cmp);
        v[v.len() / 2]
    };
    let spread =
        |o: f64, s: f64| middle(points.iter().map(|p| (p.1 - o - s * p.0).abs()).collect());
    let flat = middle(points.iter().map(|p| p.1).collect());
    let (mut o, mut s) = (md - slope * mt, slope);
    // A clock that is only a hair off is measured noise, not drift.
    if rate == 1. && (spread(flat, 0.) <= spread(o, s) * 1.5 + 3e-6 || s.abs() < 1e-7) {
        (o, s) = (flat, 0.);
    }
    Ok(Some(Line {
        offset: offset + o,
        rate: rate + s,
        hits: points.len(),
        probes,
        sharp: points.iter().map(|p| p.2).sum(),
        wander: spread(o, s),
    }))
}
