use super::*;
#[test]
fn prediction_favors_explicit_positions_and_keeps_a_short_hype_before_the_drop() {
    let step = beat(120.) as usize;
    let marks = Marks {
        bpm: 120.,
        drop: (160 * step) as f64,
        cue: (10 * step) as f64,
        ..Marks::default()
    };
    let hints = [
        Some(145 * step),
        None,
        Some(145 * step),
        Some(999 * step),
        None,
        None,
        None,
        None,
    ];
    let positions: Vec<_> = landmarks(marks, 256 * step, hints).collect();
    assert_eq!(positions, [145 * step, 160 * step, 64 * step, 0, 10 * step]);
}
#[test]
fn prediction_skips_missing_grid_and_invalid_or_duplicate_positions() {
    let marks = Marks {
        bpm: 0.,
        drop: 120000.,
        cue: 0.,
        ..Marks::default()
    };
    assert_eq!(
        landmarks(marks, 240000, [None; 8]).collect::<Vec<_>>(),
        [120000, 0]
    );
    assert_eq!(landmarks(Marks::default(), 0, [None; 8]).count(), 0);
}
