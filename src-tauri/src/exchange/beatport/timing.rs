//! The original local copy defines the clock for imported marks. Translate
//! those marks once, while building the read-only view from the raw export.
//! A selected file's own cues and manual grid edits remain on its own clock.
use super::*;

pub(super) fn offset(pick: Option<&matching::Pick>, edit: Option<&Id>) -> i64 {
    pick.filter(|p| {
        p.reason == "audio"
            && p.edit != p.anchor
            && Some(&p.edit) == edit
            && p.offset.unsigned_abs() <= (HZ / 10.) as u32
    })
    .map_or(0, |p| i64::from(p.offset))
}

pub(super) fn cue(mut point: Cue, shift: i64) -> Option<Cue> {
    // A cue in removed encoder silence can start at frame zero. Do not
    // silently shorten a saved loop or wrap a negative time to a large u64.
    if let Some(end) = point.end {
        point.at = point.at.checked_add_signed(shift)?;
        point.end = Some(end.checked_add_signed(shift)?);
    } else {
        point.at = point.at.saturating_add_signed(shift);
    }
    Some(point)
}

pub(in crate::exchange) fn grid(file: &mut Exported, source: &Exported, shift: i64) {
    if !file.tempos.is_empty() {
        return;
    }
    if number(&file.fields, "AverageBpm").is_none_or(|x| x <= 0.)
        && let Some(bpm) = number(&source.fields, "AverageBpm")
        && (30.0..=360.).contains(&bpm)
    {
        file.fields.insert("AverageBpm".into(), bpm.to_string());
    }
    // The mixer currently uses the first straight grid marker. If it falls
    // before the selected file, use the same beat in the following bar.
    let Some(marker) = source.tempos.first() else {
        return;
    };
    let Some(bpm) = number(marker, "Bpm")
        .or_else(|| number(&source.fields, "AverageBpm"))
        .filter(|n| (30.0..=360.).contains(n))
    else {
        return;
    };
    let Some(start) = frame(marker, "Inizio") else {
        return;
    };
    let mut at = start as f64 + shift as f64;
    if at < 0. {
        at += 4. * beat(bpm);
    }
    let mut point = marker.clone();
    point.insert("Inizio".into(), (at / HZ).to_string());
    point.insert("Bpm".into(), bpm.to_string());
    file.tempos.push(point);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_compared_copy_uses_the_measured_clock() {
        let pick = matching::Pick {
            anchor: Id([1; 32]),
            edit: Id([2; 32]),
            reason: "audio".into(),
            offset: -960,
            credit: None,
            other_edits: false,
        };
        assert_eq!(offset(Some(&pick), Some(&pick.edit)), -960);
        assert_eq!(offset(Some(&pick), Some(&pick.anchor)), 0);
        assert_eq!(offset(None, Some(&pick.edit)), 0);
        for other in [
            matching::Pick {
                reason: "details".into(),
                ..pick.clone()
            },
            matching::Pick {
                offset: i32::MIN,
                ..pick.clone()
            },
            matching::Pick::original(pick.edit),
        ] {
            assert_eq!(offset(Some(&other), Some(&pick.edit)), 0);
        }
    }

    #[test]
    fn loop_length_is_fixed_and_no_time_can_wrap() {
        let point = Cue {
            at: 144000,
            end: Some(240000),
            slot: Some(3),
            ..Default::default()
        };
        for shift in [-960, 0, 960] {
            let next = cue(point.clone(), shift).unwrap();
            assert_eq!(next.at, (144000 + shift) as u64);
            assert_eq!(next.end.unwrap() - next.at, 96000);
            assert_eq!(next.slot, Some(3));
        }
        assert_eq!(cue(Cue::default(), -960).unwrap().at, 0);
        assert!(cue(Cue { at: 500, ..point }, -960).is_none());
    }

    #[test]
    fn rebasing_the_first_beat_keeps_the_bar_and_respects_a_local_grid() {
        let reference = Exported {
            tempos: vec![Fields::from([
                ("Bpm".into(), "120".into()),
                ("Battito".into(), "1".into()),
                ("Inizio".into(), "0.01".into()),
            ])],
            ..Default::default()
        };
        let mut file = Exported::default();
        grid(&mut file, &reference, -960);
        assert_eq!(frame(&file.tempos[0], "Inizio"), Some(95520));
        grid(&mut file, &reference, 960);
        assert_eq!(frame(&file.tempos[0], "Inizio"), Some(95520));
        assert_eq!(frame(&reference.tempos[0], "Inizio"), Some(480));
    }
}
