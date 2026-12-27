//! How well every part of two aligned tracks agrees. One filter for the whole
//! track, one loudness that may move over time and one clock are allowed.
//! Whatever is left is compared with what the music around it would hide.
use super::{Current, STOPPED, align::Line, sound::*};
use anyhow::{Result, ensure};

const N: usize = 1024;
const STEP: usize = 512;
const EDGES: [usize; 25] = [
    2, 4, 6, 8, 10, 12, 15, 18, 22, 27, 33, 40, 48, 58, 70, 85, 103, 125, 151, 183, 222, 269, 326,
    390, 427,
];
/// 47 Hz to 10 kHz.
pub(super) const B: usize = EDGES.len() - 1;
const TOP: usize = EDGES[B];
const CELL: usize = 4; // frames, 85 ms
const CELLS: usize = 6;
pub(super) const BLOCK: f64 = (STEP * CELL * CELLS) as f64 / SR; // 0.512 s
type Bands = [f32; B];
/// Middle and side per bin.
type Spectrum = Vec<[C; 2]>;

/// One half second.
pub(super) struct Block {
    pub t: f64,
    /// Either track holds sound here.
    pub active: bool,
    /// What is left over, against what the music hides, in dB.
    pub left: Bands,
    /// How much louder `b` is than expected, in dB.
    pub more: Bands,
    /// Share of the bands whose waveform follows the other track, 0 to 1.
    pub like: f32,
    pub gain: f32,
}
pub(super) struct Check {
    pub blocks: Vec<Block>,
    /// The filter between the tracks per band, in dB.
    pub tone: Bands,
}

fn spectrum(x: &[[f32; 2]], side: f32, w: &[f32]) -> Spectrum {
    let mut z: Vec<C> = x
        .iter()
        .zip(w)
        .map(|(v, w)| C::new(v[0] * w, v[1] * side * w))
        .collect();
    fft(&mut z, false);
    (0..TOP)
        .map(|k| {
            let (p, q) = (z[k], z[(N - k) % N].conj());
            let s = p - q;
            [(p + q) * 0.5, C::new(s.im, -s.re) * 0.5]
        })
        .collect()
}
fn bands(p: impl Fn(usize) -> f32) -> Bands {
    std::array::from_fn(|b| (EDGES[b]..EDGES[b + 1]).map(&p).sum())
}
fn power(x: &Spectrum) -> Bands {
    bands(|k| x[k][0].norm_sqr() + x[k][1].norm_sqr())
}
fn db(x: f32) -> f32 {
    10. * (x + 1e-9).log10()
}
pub(super) fn middle(v: &mut [f32]) -> f32 {
    v.sort_by(f32::total_cmp);
    v.get(v.len() / 2).copied().unwrap_or_default()
}

/// Clock wobble of a turntable or tape: lag against the line every 85 ms.
fn wobble(a: &Sound, b: &Sound, l: &Line, from: usize, len: usize) -> Vec<f32> {
    const W: usize = 4096;
    let w = hann(W);
    let reach = ((l.wander * SR * 4.) as isize + 6).min(48);
    // Each lag, and how sharp it is.
    let raw: Vec<(f32, f32)> = (0..=len.saturating_sub(W) / (W / 2))
        .map(|j| {
            let s = from + j * W / 2;
            let mut z: Vec<C> = (s..s + W)
                .zip(&w)
                .map(|(i, w)| {
                    let there = sample(&b.ms, l.at(i as f64 / SR) * SR);
                    C::new(a.ms[i][0] * w, there[0] * w)
                })
                .collect();
            fft(&mut z, false);
            let mut g = vec![C::default(); W];
            let mut total = 1e-20;
            for k in 12..1024 {
                let (p, q) = (z[k], z[W - k].conj());
                let d = p - q;
                let c = (p + q).conj() * C::new(d.im, -d.re);
                let m = c.norm();
                if m > 1e-20 {
                    g[k] = c * m.powf(-0.6);
                    total += m.powf(0.4);
                }
            }
            fft(&mut g, true);
            let at = |i: isize| g[i.rem_euclid(W as isize) as usize].re;
            let mut i = -reach;
            for j in -reach..=reach {
                if at(j) > at(i) {
                    i = j;
                }
            }
            let (p, q, r) = (at(i - 1), at(i), at(i + 1));
            let part = (p - r) / (2. * (p - 2. * q + r)).min(-1e-20);
            (i as f32 + part.clamp(-0.5, 0.5), q / total)
        })
        .collect();
    // Where the sound says little about time, join the moments that do.
    let n = raw.len();
    let enough = 0.4 * middle(&mut raw.iter().map(|r| r.1).collect::<Vec<_>>());
    let near = |i: usize| i.saturating_sub(3)..(i + 4).min(n);
    let sure: Vec<usize> = (0..n)
        .filter(|&i| {
            let usual = middle(&mut raw[near(i)].iter().map(|r| r.0).collect::<Vec<_>>());
            raw[i].1 >= enough && (raw[i].0 - usual).abs() < 5.
        })
        .collect();
    if sure.len() < 2 {
        return vec![0.; n];
    }
    let joined: Vec<f32> = (0..n)
        .map(|i| {
            let k = sure.partition_point(|&x| x < i);
            let (p, q) = (sure[k.saturating_sub(1)], sure[k.min(sure.len() - 1)]);
            if p >= q || i <= p || i >= q {
                return raw[if i >= q { q } else { p }].0;
            }
            raw[p].0 + (raw[q].0 - raw[p].0) * (i - p) as f32 / (q - p) as f32
        })
        .collect();
    (0..n)
        .map(|i| {
            let v = &joined[i.saturating_sub(1)..(i + 2).min(n)];
            v.iter().sum::<f32>() / v.len() as f32
        })
        .collect()
}

/// Middle and side of `b` as they fall on the clock of `a`.
fn warp(a: &Sound, b: &Sound, l: &Line, from: usize, len: usize) -> Vec<[f32; 2]> {
    // Follow the clock only when it plainly wanders.
    let path = if l.wander > 15e-6 {
        wobble(a, b, l, from, len)
    } else {
        vec![0.]
    };
    (0..len)
        .map(|i| {
            let u = (i as f64 / 2048. - 1.).max(0.);
            let j = (u as usize).min(path.len() - 1);
            let k = (j + 1).min(path.len() - 1);
            let lag = f64::from(path[j]) + (u - j as f64).min(1.) * f64::from(path[k] - path[j]);
            sample(&b.ms, l.at((from + i) as f64 / SR) * SR + lag)
        })
        .collect()
}

/// One filter for the whole track. Frames that do not fit weigh less each
/// round, and near silence says nothing.
fn filter(some: &[(Spectrum, Spectrum)]) -> Spectrum {
    // Start from one plain gain, so that a line that holds for only part of
    // the track finds that part.
    let mut plain: Vec<f32> = some
        .iter()
        .map(|(x, y)| (power(x).iter().sum::<f32>(), power(y).iter().sum::<f32>()))
        .filter(|(x, y)| *x > 1e-6 && *y > 1e-6)
        .map(|(x, y)| (y / x).sqrt())
        .collect();
    let gain = if plain.is_empty() {
        1.
    } else {
        middle(&mut plain)
    };
    let mut h = vec![[C::new(gain, 0.); 2]; TOP];
    let mut quiet = [0f32; B];
    for (x, _) in some {
        for (q, p) in quiet.iter_mut().zip(power(x)) {
            *q += p * 0.03 / some.len() as f32;
        }
    }
    for _ in 0..4 {
        refine_filter(&mut h, &quiet, some);
    }
    h
}

/// Reweight each band using the previous estimate before replacing it.
fn refine_filter(h: &mut Spectrum, quiet: &Bands, some: &[(Spectrum, Spectrum)]) {
    let mut num = vec![[C::default(); 2]; TOP];
    let mut den = vec![[0f32; 2]; TOP];
    for (x, y) in some {
        let (px, py) = (power(x), power(y));
        let left = bands(|k| {
            (0..2)
                .map(|c| (y[k][c] - h[k][c] * x[k][c]).norm_sqr())
                .sum()
        });
        for b in 0..B {
            let w =
                px[b] / (px[b] + quiet[b] + 1e-12).powi(2) / (1. + 20. * left[b] / (py[b] + 1e-9));
            for k in EDGES[b]..EDGES[b + 1] {
                for c in 0..2 {
                    num[k][c] += x[k][c].conj() * y[k][c] * w;
                    den[k][c] += x[k][c].norm_sqr() * w;
                }
            }
        }
    }
    for k in 0..TOP {
        for c in 0..2 {
            h[k][c] = num[k][c] / (den[k][c] + 1e-6);
        }
    }
}

/// What nobody hears beside this: louder neighbours in pitch and in time, and
/// a floor far below the track's own level.
fn mask(cells: &[Bands], floor: &Bands) -> Vec<Bands> {
    let mut m: Vec<Bands> = cells
        .iter()
        .map(|r| {
            std::array::from_fn(|b| {
                (0..B)
                    .map(|q| {
                        let drop = if q < b {
                            0.8 * (b - q) as f32
                        } else {
                            1.5 * (q - b) as f32
                        };
                        r[q] * 10f32.powf(-drop)
                    })
                    .fold(floor[b], f32::max)
            })
        })
        .collect();
    for c in 1..m.len() {
        for b in 0..B {
            m[c][b] = m[c][b].max(m[c - 1][b] * 0.1);
        }
    }
    for c in (1..m.len()).rev() {
        for b in 0..B {
            m[c - 1][b] = m[c - 1][b].max(m[c][b] * 0.03);
        }
    }
    m
}

/// None when they share too little sound on this line.
pub(super) fn check(a: &Sound, b: &Sound, l: &Line, current: Current) -> Result<Option<Check>> {
    let from = (((-l.offset / l.rate).max(0.) + 0.002) * SR).ceil() as usize;
    let to = ((a.secs.min((b.secs - l.offset) / l.rate) - 0.002) * SR) as usize;
    let len = to.min(a.ms.len()).saturating_sub(from);
    let frames = len.saturating_sub(N) / STEP + 1;
    if frames < CELL * CELLS * 4 {
        return Ok(None);
    }
    let w = hann(N);
    let warped = warp(a, b, l, from, len);
    // Against a mono file only the middle can be compared.
    let side = f32::from(u8::from(a.mono == b.mono));
    let pair = |f: usize| {
        let s = f * STEP;
        (
            spectrum(&a.ms[from + s..][..N], side, &w),
            spectrum(&warped[s..][..N], side, &w),
        )
    };
    ensure!(current(), STOPPED);
    let some: Vec<_> = (0..frames)
        .step_by((frames / 1200).max(1))
        .map(pair)
        .collect();
    let h = filter(&some);
    drop(some);

    // Per cell: expected power, found power and what is left over.
    let cells = frames / CELL;
    let mut expected = vec![[0f32; B]; cells];
    let mut found = vec![[0f32; B]; cells];
    let mut left = vec![[0f32; B]; cells];
    let mut gains = vec![0f32; cells];
    for c in 0..cells {
        ensure!(current(), STOPPED);
        for f in 0..CELL {
            let (mut x, y) = pair(c * CELL + f);
            for (x, h) in x.iter_mut().zip(&h) {
                x[0] *= h[0];
                x[1] *= h[1];
            }
            let (px, py) = (power(&x), power(&y));
            let xy = bands(|k| (x[k][0].conj() * y[k][0] + x[k][1].conj() * y[k][1]).re);
            let mut g: Bands = std::array::from_fn(|b| xy[b] / (px[b] + 1e-9));
            let g = middle(&mut g).clamp(0.25, 4.);
            let r = bands(|k| (0..2).map(|c| (y[k][c] - x[k][c] * g).norm_sqr()).sum());
            for b in 0..B {
                expected[c][b] += px[b] * g * g;
                found[c][b] += py[b];
                left[c][b] += r[b];
            }
            gains[c] += g / CELL as f32;
        }
    }
    let mean: Bands =
        std::array::from_fn(|b| expected.iter().map(|r| r[b]).sum::<f32>() / cells as f32);
    let floor = mean.iter().sum::<f32>() / B as f32 * 10f32.powf(-5.5);
    // White noise at -78 dB: what 16 bits leave in a quiet copy.
    let still = |b: usize| (EDGES[b + 1] - EDGES[b]) as f32 * CELL as f32 * 384. * 1.6e-8;
    let floors = std::array::from_fn(|b| floor + mean[b] * 1e-4 + still(b));
    let (hidden_a, hidden_b) = (mask(&expected, &floors), mask(&found, &floors));
    let hidden = |c: usize, b: usize| hidden_a[c][b].min(hidden_b[c][b]);
    // A steady hiss is a property of the copy, not of the music.
    for b in 0..B {
        let mut v: Vec<f32> = left.iter().map(|r| r[b]).collect();
        v.sort_by(f32::total_cmp);
        let hiss = (2. * v[(cells as f32 * 0.1) as usize]).min(mean[b] * 1e-3);
        for r in &mut left {
            r[b] = (r[b] - hiss).max(0.);
        }
    }
    let starts = (0..cells / CELLS)
        .map(|j| j * CELLS)
        .chain((!cells.is_multiple_of(CELLS)).then(|| cells - CELLS));
    let blocks = starts
        .map(|start| {
            let part = start..start + CELLS;
            let t = (from + start * CELL * STEP) as f64 / SR;
            let sum = |v: &[Bands], b: usize| v[part.clone()].iter().map(|r| r[b]).sum::<f32>();
            let like = |b: usize| {
                let hidden = sum(&hidden_a, b).min(sum(&hidden_b, b));
                (1. - sum(&left, b) / hidden).clamp(0., 1.)
            };
            let mid = t + BLOCK / 2.;
            Block {
                t,
                active: a.active(mid) || b.active(l.at(mid)),
                left: std::array::from_fn(|b| {
                    let over = part.clone().map(|c| left[c][b] / hidden(c, b));
                    db(over.sum::<f32>() / CELLS as f32)
                }),
                more: std::array::from_fn(|b| {
                    10. * ((sum(&found, b) + floor) / (sum(&expected, b) + floor)).log10()
                }),
                like: (0..B).map(like).sum::<f32>() / B as f32,
                gain: 20. * (gains[part.clone()].iter().sum::<f32>() / CELLS as f32).log10(),
            }
        })
        .collect();
    let tone = bands(|k| h[k][0].norm_sqr());
    Ok(Some(Check {
        blocks,
        tone: std::array::from_fn(|b| db(tone[b] / (EDGES[b + 1] - EDGES[b]) as f32)),
    }))
}
