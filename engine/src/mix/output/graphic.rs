//! Eight parametric sections. Coefficients follow the W3C Audio EQ Cookbook,
//! normalized by a0. The default three-band processor remains independent.
use super::*;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Shape {
    LowShelf,
    Bell,
    HighShelf,
}

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
pub struct Point {
    pub hz: f32,
    pub gain: f32,
    pub q: f32,
    pub shape: Shape,
}
pub fn defaults() -> [Point; 8] {
    [63., 125., 250., 500., 1000., 2000., 4000., 8000.].map(|hz| Point {
        hz,
        gain: 0.,
        q: 1.4,
        shape: if hz == 63. {
            Shape::LowShelf
        } else if hz == 8000. {
            Shape::HighShelf
        } else {
            Shape::Bell
        },
    })
}
pub fn standard(v: &[Point; 8]) -> bool {
    *v == defaults()
}

impl Point {
    pub fn valid(self) -> bool {
        (25. ..=18000.).contains(&self.hz)
            && (-12. ..=12.).contains(&self.gain)
            && (0.4..=5.).contains(&self.q)
    }
    fn coefficients(self) -> Coefs {
        if self.gain == 0. {
            return Coefs::default();
        }
        let a = 10f64.powf(self.gain as f64 / 40.);
        let (sin, cos) = (std::f64::consts::TAU * self.hz as f64 / RATE as f64).sin_cos();
        let coeff = match self.shape {
            Shape::Bell => {
                let alpha = sin / (2. * self.q as f64);
                [
                    1. + alpha * a,
                    -2. * cos,
                    1. - alpha * a,
                    1. + alpha / a,
                    -2. * cos,
                    1. - alpha / a,
                ]
            }
            Shape::LowShelf | Shape::HighShelf => {
                let dir = if self.shape == Shape::LowShelf {
                    1.
                } else {
                    -1.
                };
                let c = cos * dir;
                let sum = a + 1.;
                let diff = a - 1.;
                let beta = (2. * a).sqrt() * sin;
                [
                    a * (sum - diff * c + beta),
                    2. * dir * a * (diff - sum * c),
                    a * (sum - diff * c - beta),
                    sum + diff * c + beta,
                    -2. * dir * (diff + sum * c),
                    sum + diff * c - beta,
                ]
            }
        };
        let [b0, b1, b2, a0, a1, a2] = coeff;
        Coefs([b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0])
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
struct Coefs([f64; 5]);
impl Default for Coefs {
    fn default() -> Self {
        Self([1., 0., 0., 0., 0.])
    }
}
impl Coefs {
    fn valid(self) -> bool {
        let [_, _, _, a1, a2] = self.0;
        self.0.into_iter().all(|x| x.is_finite() && x.abs() < 16.)
            && a2.abs() < 1.
            && a1.abs() < 1. + a2
    }
}
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
struct Section {
    c: Coefs,
    history: [[f64; 4]; 2],
    remaining: u16,
}
const SMOOTH: u16 = 240;
impl Section {
    fn valid(self) -> bool {
        self.c.valid()
            && self.remaining <= SMOOTH
            && self
                .history
                .into_iter()
                .flatten()
                .all(|v| v.is_finite() && v.abs() <= 1e8)
    }
    // Direct form I retains actual input and output across a coefficient change.
    fn process(&mut self, input: Stereo, target: Coefs) -> Stereo {
        if self.remaining != 0 {
            for (x, y) in self.c.0.iter_mut().zip(target.0) {
                *x += (y - *x) / self.remaining as f64;
            }
            self.remaining -= 1;
            if self.remaining == 0 {
                self.c = target;
            }
        }
        let [b0, b1, b2, a1, a2] = self.c.0;
        let mut frame = input;
        for (x, prev) in frame.iter_mut().zip(&mut self.history) {
            let [x1, x2, y1, y2] = *prev;
            let v = *x as f64;
            let y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
            let y = if y.abs() < 1e-22 { 0. } else { y };
            *prev = [v, x1, y, y1];
            *x = y as f32;
        }
        frame
    }
}

#[derive(Clone, Copy, Default, Debug, Serialize, Deserialize)]
pub(super) struct Bank {
    wet: f32,
    sections: [Section; 8],
    last: Option<[Point; 8]>,
    #[serde(skip)]
    target: Option<[Coefs; 8]>,
}
impl Bank {
    pub(super) fn valid(self) -> bool {
        (0. ..=1.).contains(&self.wet)
            && self.sections.into_iter().all(Section::valid)
            && self.last.is_none_or(|p| p.into_iter().all(Point::valid))
    }
    pub(super) fn idle(&self) -> bool {
        self.last.is_none()
    }
    pub(super) fn prepare(&mut self, tone: &Tone, fresh: bool) {
        if !tone.graphic && self.wet == 0. {
            if self.last.is_some() {
                *self = Self::default();
            }
            return;
        }
        if self.last.as_ref() == Some(&tone.points) {
            if self.target.is_none() {
                self.target = Some(tone.points.map(Point::coefficients));
            }
            return;
        }
        let coefficients = tone.points.map(Point::coefficients);
        for (i, section) in self.sections.iter_mut().enumerate() {
            if let Some(previous) = &self.last {
                if previous[i] != tone.points[i] {
                    section.remaining = SMOOTH;
                }
            } else {
                section.c = coefficients[i];
            }
        }
        if fresh {
            self.wet = if tone.graphic { 1. } else { 0. };
        }
        self.target = Some(coefficients);
        self.last = Some(tone.points);
    }
    #[inline]
    pub(super) fn blend(&mut self, mut x: Stereo, basic: Stereo, graphic: bool) -> Stereo {
        if !graphic && self.wet == 0. {
            return basic;
        }
        if let Some(target) = &self.target {
            for (filter, coef) in self.sections.iter_mut().zip(target) {
                x = filter.process(x, *coef);
            }
        }
        self.wet = (self.wet + if graphic { 1. / 240. } else { -1. / 240. }).clamp(0., 1.);
        if self.wet == 1. {
            return x;
        }
        std::array::from_fn(|i| basic[i] + self.wet * (x[i] - basic[i]))
    }
}
