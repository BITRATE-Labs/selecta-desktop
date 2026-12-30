//! Independent fixture times. No labels or metadata enter the detector.
use selecta_engine::{
    Entry, HZ, Marks, beat,
    rhythm::{Analysis, Kind, ThreeTwo, cues_for_grid, detect},
};

const STEP: usize = 180;

// Half-beat hats, a short snare on beats two and four, and the most
// pronounced kick on beat one. Bass can hold back after a section change.
fn signal(bpm: f64, lead: f64, bars: usize, late: usize, offset: usize) -> Vec<[u8; 4]> {
    let duration = lead + bars as f64 * 240. / bpm;
    (0..(duration * HZ / STEP as f64).ceil() as usize)
        .map(|i| {
            let t = (i as f64 + 0.5) * STEP as f64 / HZ - lead;
            if t < 0. {
                return [0; 4];
            }
            let p = t * bpm / 60.;
            let beat = p as usize;
            let bar = beat / 4;
            let dt = p.fract();
            let bank = bar.saturating_sub(offset) / 16;
            let has_sub = bank % 2 == 1 && (bank != 1 || beat >= 64 + offset * 4 + late);
            let top = if dt < 0.035 {
                128
            } else if (0.5..0.572).contains(&dt) {
                172
            } else {
                20
            };
            let low = if dt < 0.115 && beat.is_multiple_of(4) {
                230
            } else if dt < 0.102 && beat.is_multiple_of(2) {
                154
            } else if has_sub && (0.15..0.94).contains(&dt) {
                185
            } else {
                23
            };
            let mid = if beat % 2 == 1 && dt < 0.072 {
                199
            } else if bank % 2 == 1 {
                92
            } else if bank % 4 == 2 {
                129
            } else {
                33
            };
            [top.max(mid).max(low), low, mid, top]
        })
        .collect()
}
fn run(data: &[[u8; 4]]) -> Analysis {
    detect(data, STEP, data.len() * STEP).expect("generated pulse missing")
}
fn near(frame: u64, expected: f64) -> bool {
    (frame as f64 - expected).abs() < HZ * 0.015
}

#[test]
fn tempo_and_downbeat_work_with_pickups_and_fractional_tempo() {
    for (bpm, lead) in [(128., 0.256), (174., 0.), (175., 0.466), (172.5, 0.781)] {
        let a = run(&signal(bpm, lead, 96, 0, 0));
        assert!((a.bpm - bpm).abs() < 0.015, "{a:?}");
        assert!(near(a.grid, lead * HZ) && a.recommended, "{a:?}");
        let original = Marks {
            cue: 21_000.,
            drop: 81_000.,
            ..Default::default()
        };
        let grid = a.grid_for(original);
        assert_eq!((grid.cue, grid.drop), (original.cue, original.drop));
        assert_eq!(a.cues.iter().map(|c| c.at).collect::<Vec<_>>(), {
            let mut v: Vec<_> = a.cues.iter().map(|c| c.at).collect();
            v.sort_unstable();
            v.dedup();
            v
        });
    }
}

#[test]
fn phrase_marks_stay_at_the_boundary_when_bass_is_delayed() {
    for lag in [0, 4, 8] {
        let a = run(&signal(174., 0.117, 128, lag, 0));
        let at = 0.117 * HZ + 64. * 60. * HZ / 174.;
        let cue = a
            .cues
            .iter()
            .find(|c| near(c.at, at) && c.kind == Kind::Drop)
            .unwrap_or_else(|| panic!("lead {lag}, {a:?}"));
        if lag == 0 {
            assert!(cue.bass_at.is_none());
        } else {
            assert!(
                cue.bass_at
                    .is_some_and(|t| near(t, at + lag as f64 * 60. * HZ / 174.)),
                "{a:?}"
            );
        }
    }
}

#[test]
fn a_quiet_start_can_shorten_one_drop_without_shifting_the_next_one() {
    const BAR: usize = 400;
    let mut bins = signal(160., 0., 112, 0, 0);
    // Keep the opening groove going for two extra bars. Unlike delayed
    // bass, the mids and the low end enter together on the later beat.
    bins.copy_within(0..2 * BAR, 16 * BAR);
    let a = run(&bins);
    let first = a.cues.iter().find(|p| p.kind == Kind::Drop).unwrap();
    assert!(near(first.at, 72. * beat(a.bpm)), "{a:?}");
    assert!(first.bass_at.is_none());
    assert!(
        a.cues
            .iter()
            .any(|p| p.kind == Kind::Drop && near(p.at, 192. * beat(a.bpm)))
    );
}

#[test]
fn a_false_start_does_not_move_the_rest_of_the_arrangement_back_two_bars() {
    const BAR: usize = 400;
    let mut bins = signal(160., 0., 128, 0, 2);
    // A one-bar accent on the earlier grid precedes the real drop.
    // Every sustained change, including the breaks, follows the later grid.
    let early = signal(160., 0., 128, 0, 0);
    let accent = 16 * BAR..17 * BAR;
    bins[accent.clone()].copy_from_slice(&early[accent]);
    let a = run(&bins);
    for section in 1..=7 {
        let kind = if section % 2 == 1 {
            Kind::Drop
        } else {
            Kind::Break
        };
        let at = f64::from(section * 64 + 8) * beat(a.bpm);
        assert!(
            a.cues
                .iter()
                .any(|p| near(p.at, at) && p.kind == kind && p.bass_at.is_none()),
            "section {section}, {a:?}"
        );
    }
}

#[test]
fn a_steady_fractional_pulse_stays_on_beat_to_the_end() {
    // A tiny adjustment matters over several minutes.
    for tempo in [123.98, 128.01, 170.03, 174.0, 174.02, 174.12, 175.99] {
        let bars = 112;
        let lead = 0.275;
        let detected = run(&signal(tempo, lead, bars, 0, 0));
        let end = |bpm| lead * HZ + (bars * 4) as f64 * beat(bpm);
        let drift = (end(tempo) - end(detected.bpm)).abs() / HZ;
        assert!(drift < 0.008, "{tempo} became {} ({drift} s)", detected.bpm);
    }
}

#[test]
fn a_tag_keeps_its_count_unless_it_is_wrong() {
    let a = run(&signal(174., 0.31, 128, 0, 7));
    let row = |bpm| Entry {
        id: Default::default(),
        path: Default::default(),
        title: String::new(),
        artist: String::new(),
        key: String::new(),
        marks: Marks {
            bpm,
            ..Default::default()
        },
        tagged: true,
        has_grid: false,
        meta: Default::default(),
    };
    let bar = 4. * beat(174.);
    let same = a.grid_on(&row(174.)).unwrap();
    assert_eq!(same.bpm, 174.);
    // Seven bars before the phrase: the slow count starts one bar later.
    let slow = a.grid_on(&row(87.)).unwrap();
    assert_eq!(slow.bpm, 87.);
    assert!((slow.grid - same.grid - bar).abs() < 1.);
    // 87 is what is left of 87.5 in a tag without decimals.
    let cut = run(&signal(175., 0.31, 128, 0, 0));
    assert_eq!(cut.grid_on(&row(87.)).unwrap().bpm, 87.5);
    assert!(a.grid_on(&row(116.)).is_none());
    let mut confirmed = a.clone();
    confirmed.three_two = Some(ThreeTwo::Faster);
    assert_eq!(confirmed.grid_on(&row(116.)).unwrap(), same);
    assert!(confirmed.grid_on(&row(130.5)).is_none());
    confirmed.three_two = Some(ThreeTwo::Slower { grid: 2_700 });
    let tagged = confirmed.grid_on(&row(116.)).unwrap();
    assert_eq!((tagged.bpm, tagged.grid), (116., 2_700.));
    confirmed.recommended = false;
    assert!(confirmed.grid_on(&row(116.)).is_none());
    assert_eq!(a.grid_on(&row(109.)).unwrap().bpm, 174.);
    let precise = Analysis {
        bpm: 174.02,
        ..a.clone()
    };
    assert_eq!(precise.grid_on(&row(174.)).unwrap().bpm, 174.02);
    assert_eq!(precise.grid_on(&row(87.)).unwrap().bpm, 87.01);
    let mut gridded = row(174.);
    gridded.has_grid = true;
    assert!(a.grid_on(&gridded).is_none());
}

#[test]
fn silence_short_constant_and_invalid_envelopes_get_no_grid() {
    for bin in [[0u8; 4], [215, 80, 170, 201]] {
        let x = vec![bin; 48000];
        assert!(detect(&x, STEP, x.len() * STEP).is_none());
        assert!(detect(&x, 0, 0).is_none());
        assert!(detect(&x, STEP, x.len() * STEP + 1).is_none());
    }
    let x = signal(174., 0., 4, 0, 0);
    assert!(detect(&x, STEP, x.len() * STEP).is_none());
}

#[test]
fn unrelated_tempos_in_one_edit_are_never_recommended_as_steady() {
    let data = [
        signal(174., 0.3, 30, 0, 0),
        signal(128., 0.202, 23, 0, 0),
        signal(142., 0.3, 26, 0, 0),
    ]
    .concat();
    let result = detect(&data, STEP, data.len() * STEP);
    assert!(
        !result.as_ref().is_some_and(|x| x.recommended),
        "{result:?}"
    );
}

#[test]
fn a_change_in_an_extended_break_can_be_off_the_main_phrase_grid() {
    let bpm = 160.;
    // A 20-bar first section in front of the regular 16-bar phrases.
    // There are exactly 100 envelope samples per beat in this fixture.
    let mut s = signal(bpm, 0., 128, 0, 0);
    let extra = signal(bpm, 0., 4, 0, 0);
    s.splice(6400..6400, extra);
    let a = run(&s);
    assert!(
        a.cues
            .iter()
            .any(|c| c.kind == Kind::Drop && near(c.at, 80. * 60. * HZ / bpm)),
        "{a:?}"
    );
    assert!(
        a.cues
            .iter()
            .any(|c| c.kind == Kind::Break && near(c.at, 144. * 60. * HZ / bpm)),
        "{a:?}"
    );
}

#[test]
fn an_unmetered_intro_does_not_make_a_steady_grid() {
    let mut seed = 459u32;
    let s: Vec<[u8; 4]> = (0..32_000)
        .map(|_| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            seed.to_be_bytes()
        })
        .collect();
    assert!(detect(&s, STEP, s.len() * STEP).is_none());
}

#[test]
fn a_late_first_phrase_keeps_the_earlier_phrase_and_bass() {
    let bpm = 174.;
    let lead = 0.117;
    let bins = signal(bpm, lead, 128, 8, 0);
    let len = bins.len() * STEP;
    let beat = 60. * HZ / bpm;
    let anchor = lead * HZ + 64. * beat;
    let old = run(&bins);
    // The phrase that starts on bar 33 also places the one on bar 17.
    let grid = Marks {
        bpm,
        grid: (lead * HZ + 128. * beat).round(),
        ..Default::default()
    };
    let anchored = cues_for_grid(&bins, STEP, len, grid, true).unwrap();
    let cue = anchored
        .iter()
        .find(|x| x.kind == Kind::Drop && near(x.at, anchor))
        .unwrap_or_else(|| panic!("{anchored:?}"));
    assert!(cue.bass_at.is_some_and(|at| near(at, anchor + 8. * beat)));
    // A second deck carrying the same file can start its phrases elsewhere.
    let second = Marks {
        grid: grid.grid + 4. * beat,
        ..grid
    };
    let shifted = cues_for_grid(&bins, STEP, len, second, true).unwrap();
    let cue2 = shifted
        .iter()
        .find(|x| x.kind == Kind::Drop && near(x.at, anchor + 4. * beat))
        .unwrap_or_else(|| panic!("{shifted:?}"));
    assert_eq!(cue.bass_at, cue2.bass_at);
    assert_eq!(old, run(&bins));
    for wrong in [
        Marks {
            bpm: f64::NAN,
            ..grid
        },
        Marks {
            grid: len as f64,
            ..grid
        },
    ] {
        assert!(cues_for_grid(&bins, STEP, len, wrong, true).is_none());
    }
}

#[test]
fn a_grid_alone_can_never_create_a_phrase_in_silence() {
    let silence = vec![[0; 4]; 64000];
    for pin in [false, true] {
        let cues =
            cues_for_grid(&silence, STEP, silence.len() * STEP, Marks::default(), pin).unwrap();
        assert!(cues.is_empty());
    }
}

#[test]
fn short_fills_inside_a_drop_do_not_start_another_drop_or_half_phrase() {
    const BAR: usize = 400;
    let mut bins = signal(160., 0., 112, 0, 0);
    for bar in [32, 48] {
        bins.copy_within(16 * BAR..32 * BAR, bar * BAR);
    }
    // A change of hats at the half-phrase and a two-bar fill before bar 32.
    for band in &mut bins[24 * BAR..30 * BAR] {
        band[3] = 235;
    }
    bins.copy_within(0..2 * BAR, 30 * BAR);
    let measured = run(&bins);
    let bar = (BAR * STEP) as f64;
    let drops: Vec<_> = measured
        .cues
        .iter()
        .filter(|c| c.kind == Kind::Drop)
        .map(|c| (c.at as f64 / bar).round() as usize)
        .collect();
    assert_eq!(drops, [16, 80], "{measured:?}");
    assert!(
        measured.cues.iter().all(|c| !near(c.at, 24. * bar)),
        "{measured:?}"
    );
    let marks = measured.grid_for(Marks::default());
    let rows = selecta_engine::phrases::resolve(
        &marks,
        (bins.len() * STEP) as u64,
        &measured.cues,
        &[],
        &[],
    );
    let boundaries: Vec<_> = rows
        .iter()
        .map(|p| (p.at as f64 / bar).round() as usize)
        .filter(|&b| (16..=64).contains(&b))
        .collect();
    assert_eq!(boundaries, [16, 32, 48, 64]);

    // A real eight-bar breakdown still needs the second drop.
    bins.copy_within(0..8 * BAR, 24 * BAR);
    let second = run(&bins);
    assert!(
        second
            .cues
            .iter()
            .any(|c| c.kind == Kind::Drop && near(c.at, 32. * bar)),
        "{second:?}"
    );
}
