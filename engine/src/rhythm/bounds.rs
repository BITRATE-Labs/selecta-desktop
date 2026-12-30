//! A DJ can prefer a particular count for newly measured music. Keep the
//! detector, the file tag and live transport independent of that preference.
use super::Analysis;
use crate::{Entry, Marks};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Pair")]
pub struct BpmRange {
    min: Option<u16>,
    max: Option<u16>,
}

impl Default for BpmRange {
    fn default() -> Self {
        Self {
            min: Some(90),
            max: Some(200),
        }
    }
}

// Both fields must be present. Null explicitly removes a bound.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    min: Value,
    max: Value,
}

impl TryFrom<Pair> for BpmRange {
    type Error = &'static str;
    fn try_from(pair: Pair) -> Result<Self, Self::Error> {
        let read = |value: &Value| {
            if value.is_null() {
                Ok(None)
            } else {
                value
                    .as_u64()
                    .filter(|v| (30..=360).contains(v))
                    .map(|v| Some(v as u16))
                    .ok_or("Choose a whole BPM from 30 to 360 or leave the limit blank")
            }
        };
        let min = read(&pair.min)?;
        let max = read(&pair.max)?;
        if min.zip(max).is_some_and(|(a, b)| a > b) {
            return Err("The minimum BPM cannot exceed the maximum");
        }
        Ok(Self { min, max })
    }
}

impl BpmRange {
    // An open limit uses the full range accepted by Marks::validate.
    // A narrow interval can fall entirely between two counts. Choose
    // the nearer valid one, preferring the lower one in an exact tie.
    fn count(self, mut bpm: f64) -> f64 {
        let min = f64::from(self.min.unwrap_or(30));
        let max = f64::from(self.max.unwrap_or(360));
        let nearest = |low: f64, high: f64| {
            if high > 360. || (low >= 30. && min - low <= high - max) {
                low
            } else {
                high
            }
        };
        while bpm < min {
            if bpm * 2. > max {
                return nearest(bpm, bpm * 2.);
            }
            bpm *= 2.;
        }
        while bpm > max {
            if bpm / 2. < min {
                return nearest(bpm / 2., bpm);
            }
            bpm /= 2.;
        }
        bpm
    }

    /// Freeze the preference with each fresh result. A later edit in
    /// Settings cannot reinterpret a cached measurement on its next read.
    pub fn measured(self, raw: Analysis) -> Option<Measured> {
        (raw.bpm.is_finite() && raw.bpm > 0.).then(|| Measured {
            raw: Arc::new(raw),
            range: self,
        })
    }
}

#[derive(Clone)]
pub struct Measured {
    raw: Arc<Analysis>,
    range: BpmRange,
}
impl Measured {
    /// Preserve confidence, tag agreement and grid ownership checks before
    /// choosing the count. A tag may itself have selected half time.
    pub fn grid_on(&self, entry: &Entry) -> Option<Marks> {
        let mut marks = self.raw.grid_on(entry)?;
        if !marks.bpm.is_finite() || marks.bpm <= 0. {
            return None;
        }
        let bpm = self.range.count(marks.bpm);
        if bpm != marks.bpm {
            marks.bpm = bpm;
            marks.grid = self.raw.downbeat_for(bpm);
        }
        Some(marks)
    }
    /// The grid editor's suggested tempo follows the same range while the
    /// cached measurement remains available to check against the file tag.
    pub fn suggestion(mut self) -> Arc<Analysis> {
        let bpm = self.range.count(self.raw.bpm);
        if bpm != self.raw.bpm {
            let grid = self.raw.downbeat_for(bpm);
            let a = Arc::make_mut(&mut self.raw);
            a.three_two = None;
            a.bpm = bpm;
            a.grid = grid.round() as u64;
        }
        self.raw
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn includes_boundaries_and_preserves_an_in_range_count() {
        let range = BpmRange::default();
        for (input, expected) in [
            (87., 174.),
            (174., 174.),
            (90., 90.),
            (200., 200.),
            (89.75, 179.5),
            (200.5, 100.25),
            (43.5, 174.),
            (696., 174.),
            (0.125, 128.),
            (8192., 128.),
        ] {
            assert_eq!(range.count(input), expected);
        }
    }

    #[test]
    fn either_limit_can_be_removed_and_narrow_ranges_are_stable() {
        let range = |min, max| BpmRange { min, max };
        assert_eq!(range(None, Some(200)).count(87.), 87.);
        assert_eq!(range(None, Some(120)).count(348.), 87.);
        assert_eq!(range(Some(180), None).count(52.), 208.);
        assert_eq!(range(Some(90), None).count(240.), 240.);
        for bpm in [30., 87., 174., 200., 360.] {
            assert_eq!(range(None, None).count(bpm), bpm);
        }
        for (a, b, original, expected) in [
            (110, 130, 174., 87.),
            (140, 160, 87., 174.),
            (120, 120, 160., 80.),
            (340, 360, 190., 190.),
            (30, 31, 59., 59.),
        ] {
            let r = range(Some(a), Some(b));
            assert_eq!(r.count(original), expected);
            assert_eq!(r.count(expected), expected);
        }
    }

    #[test]
    fn the_suggested_count_preserves_the_downbeat_of_an_odd_phrase() {
        let a = Analysis {
            bpm: 174.,
            grid: 960,
            recommended: true,
            pulse: 1.,
            downbeat: 1.,
            cues: vec![],
            odd: true,
            three_two: None,
        };
        let range = BpmRange {
            min: None,
            max: Some(125),
        };
        let measured = range.measured(a).unwrap();
        let slow = measured.clone().suggestion();
        assert_eq!(slow.bpm, 87.);
        assert_eq!(slow.grid, 960 + (4. * crate::beat(174.)).round() as u64);
        assert_eq!((measured.raw.bpm, measured.raw.grid), (174., 960));
    }

    #[test]
    fn missing_or_invalid_measurements_cannot_start_a_count() {
        for bpm in [0., -1., f64::NAN, f64::INFINITY] {
            let a = Analysis {
                bpm,
                grid: 0,
                recommended: true,
                pulse: 0.,
                downbeat: 0.,
                cues: vec![],
                odd: false,
                three_two: None,
            };
            assert!(BpmRange::default().measured(a).is_none());
        }
    }

    #[test]
    fn range_is_one_validated_preference() {
        for bad in [
            json!({}),
            json!({"min":120}),
            json!({"min":90,"max":87}),
            json!({"min":29,"max":null}),
            json!({"min":null,"max":361}),
            json!({"min":90.5,"max":180}),
            json!({"min":90,"max":180,"other":false}),
        ] {
            assert!(serde_json::from_value::<BpmRange>(bad).is_err());
        }
    }
}
