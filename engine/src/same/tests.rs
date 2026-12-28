//! Made music, so that every place, cut and added part is known.
use super::*;
use crate::{RATE, Stereo};
mod music;

const SECOND: usize = RATE as usize;

/// Drums and changing chords, never twice the same.
fn song(seconds: usize, seed: u32) -> Vec<Stereo> {
    music::samples(seconds, SECOND, seed, true).collect()
}
fn judge(a: &[Stereo], b: &[Stereo]) -> Verdict {
    compare(&Sound::new(a), &Sound::new(b), &|| true).unwrap()
}
fn gain(x: &[Stereo], g: f32) -> Vec<Stereo> {
    x.iter().map(|v| v.map(|v| v * g)).collect()
}
/// Plays `rate` times as fast from `from` on.
fn played(x: &[Stereo], from: f64, rate: f64) -> Vec<Stereo> {
    let n = ((x.len() as f64 - from) / rate) as usize;
    (0..n)
        .map(|i| sound::sample(x, from + i as f64 * rate))
        .collect()
}
/// `v` names what must differ, and where.
#[track_caller]
fn differs(v: &Verdict, what: What) -> &Difference {
    assert_eq!(v.level, Level::C, "{v:?}");
    let found = v.differs.iter().find(|d| d.what == what);
    found.unwrap_or_else(|| panic!("{v:?}"))
}
#[track_caller]
fn copy(a: &[Stereo], b: &[Stereo], offset: f64, rate: f64) {
    let v = judge(a, b);
    assert_eq!(v.level, Level::B, "{:?}", v.differs);
    for t in [5., 30., 55.] {
        let miss = v.carry(t).unwrap() - offset - rate * t;
        assert!(miss.abs() < 50e-6, "{miss} s off at {t}");
    }
}

#[test]
fn the_same_samples_are_level_a() {
    let a = song(60, 7);
    let v = judge(&a, &a.clone());
    assert_eq!((v.level, v.carry(12.5)), (Level::A, Some(12.5)));
}

#[test]
fn another_copy_is_level_b_and_says_where_every_moment_is() {
    let a = song(60, 7);
    // Half as loud, after silence.
    let mut b = vec![[0.; 2]; 24_691];
    b.extend(gain(&a, 0.5));
    copy(&a, &b, 24_691. / 48000., 1.);
    // Starts late, but only by a moment, and between two samples.
    copy(&a, &played(&a, 12_000.4, 1.), -12_000.4 / 48000., 1.);
    // A turntable or recorder that runs a little fast.
    copy(&a, &played(&a, 0., 1.004), 0., 1. / 1.004);
    // A soft limiter, and eleven bits.
    let bent = |v: f32| ((v * 1.6).tanh() / 1.6 * 1024.).round() / 1024.;
    copy(
        &a,
        &a.iter().map(|v| v.map(bent)).collect::<Vec<_>>(),
        0.,
        1.,
    );
    // Mono.
    let mono = |v: &Stereo| [(v[0] + v[1]) / 2.; 2];
    copy(&a, &a.iter().map(mono).collect::<Vec<_>>(), 0., 1.);
}

#[test]
fn another_version_is_level_c_and_says_what_differs() {
    let a = song(80, 7);
    // Ten seconds cut out: cues move along before and after, never inside.
    let cut = [&a[..30 * SECOND], &a[40 * SECOND..]].concat();
    let v = judge(&a, &cut);
    let d = differs(&v, What::Cut);
    assert!(
        (d.by + 10.).abs() < 0.001 && (d.from - 30.).abs() < 1.,
        "{d:?}"
    );
    assert!((v.carry(20.).unwrap() - 20.).abs() < 1e-4 && v.carry(35.).is_none());
    assert!((v.carry(60.).unwrap() - 50.).abs() < 1e-4);
    // The same seen from the edit.
    let back = v.turned();
    let d = differs(&back, What::Cut);
    assert!(
        (d.by - 10.).abs() < 0.001 && (d.from - 30.).abs() < 1.,
        "{d:?}"
    );
    assert!((back.carry(50.).unwrap() - 60.).abs() < 1e-4);

    // An extended version that holds the whole of this one.
    let long = [song(20, 9), a.clone()].concat();
    let d = judge(&a, &long);
    let d = differs(&d, What::Start);
    assert!((d.by - 20.).abs() < 0.5, "{d:?}");
    // And a copy that lost its last ten seconds.
    let d = judge(&a, &a[..70 * SECOND]);
    let d = differs(&d, What::End);
    assert!((d.by + 10.).abs() < 0.5, "{d:?}");

    // A quiet voice for four seconds.
    let mut sung = a.clone();
    for (i, v) in sung[40 * SECOND..44 * SECOND].iter_mut().enumerate() {
        let voice = 0.03 * (i as f32 * 0.105).sin();
        *v = [v[0] + voice, v[1] + voice];
    }
    let v = judge(&a, &sung);
    let d = differs(&v, What::Middle);
    assert!((39. ..41.).contains(&d.from) && (43. ..45.).contains(&d.to) && d.by > 0.);
    // Two seconds exchanged.
    let mut other = a.clone();
    other[40 * SECOND..42 * SECOND].copy_from_slice(&song(2, 3));
    assert_eq!(judge(&a, &other).level, Level::C);
    // Pitched up by three percent.
    let v = judge(&a, &played(&a, 0., 1.03));
    assert!((differs(&v, What::Speed).by - 3.).abs() < 0.01, "{v:?}");
    assert_eq!(v.carry(20.), None);
}

#[test]
fn two_seconds_muted_inside_an_otherwise_identical_copy_is_an_edit() {
    let original = song(60, 19);
    let mut other = gain(&original, 0.7);
    other[24 * SECOND..26 * SECOND].fill([0.; 2]);
    let verdict = judge(&original, &other);
    let gap = differs(&verdict, What::Middle);
    assert!(gap.from <= 24.5 && gap.to >= 25.5, "{gap:?}");
    for v in [&verdict, &verdict.turned()] {
        assert_eq!(v.carry(25.), None);
        assert!(v.stretches.iter().all(|s| !(s.from..s.to).contains(&25.)));
        for at in [10., 40.] {
            assert!((v.carry(at).unwrap() - at).abs() < 0.001);
        }
    }
    // The stored result can predate the split into separate matching parts.
    let mut saved = verdict;
    saved.stretches = vec![Stretch {
        from: 0.,
        to: 60.,
        offset: 0.,
        rate: 1.,
    }];
    assert_eq!(saved.carry(25.), None);
}

#[test]
fn a_loop_has_no_one_place_for_a_cue() {
    let bar = song(2, 7);
    let a = bar.repeat(30);
    let v = judge(&gain(&a, 0.5), &bar.repeat(28));
    differs(&v, What::Repeats);
    assert_eq!(v.carry(20.), None);
}

#[test]
fn other_music_is_level_d() {
    let v = judge(&song(60, 7), &song(60, 8));
    assert_eq!((v.level, v.carry(20.)), (Level::D, None));
}

#[test]
fn a_comparison_stops_when_asked() {
    let a = Sound::new(&song(20, 7));
    let b = Sound::new(&song(20, 8));
    assert!(compare(&a, &b, &|| false).is_err());
}

#[test]
fn preparation_stops_partway_and_restarts_with_the_same_cue() -> Result<()> {
    let a = song(40, 7);
    let calls = std::cell::Cell::new(0);
    let stop = || {
        calls.set(calls.get() + 1);
        calls.get() < 12
    };
    assert!(print_while(&a, &stop).is_err());
    assert_eq!(calls.replace(0), 12);
    assert!(Sound::new_while(&a, &stop).is_err());
    assert_eq!(calls.get(), 12);
    assert_eq!(print_while(&a, &|| true)?, print(&a));
    let mut b = vec![[0.; 2]; 24_691];
    b.extend(gain(&a, 0.5));
    let v = compare(
        &Sound::new_while(&a, &|| true)?,
        &Sound::new_while(&b, &|| true)?,
        &|| true,
    )?;
    assert_eq!(v.level, Level::B);
    assert!((v.carry(20.).unwrap() - 20. - 24_691. / 48000.).abs() < 50e-6);
    Ok(())
}

#[test]
fn names_forbid_a_link_but_never_make_one() {
    let entry = |title: &str| Entry {
        id: Default::default(),
        path: Default::default(),
        artist: String::new(),
        title: title.into(),
        key: String::new(),
        marks: Default::default(),
        tagged: false,
        has_grid: false,
        meta: Default::default(),
    };
    let level = |level, a, b| {
        let v = Verdict {
            level,
            stretches: vec![],
            differs: vec![],
        };
        v.heed_names(&entry(a), &entry(b)).level
    };
    assert_eq!(
        level(Level::B, "Made Up", "Made Up (Original Mix)"),
        Level::B
    );
    assert_eq!(
        level(Level::B, "Made Up", "Made Up (2020 Remaster)"),
        Level::C
    );
    assert_eq!(
        level(Level::B, "Made Up (Instrumental)", "Made Up"),
        Level::C
    );
    assert_eq!(
        level(Level::B, "Made Up (Remastered)", "Made Up - Remaster"),
        Level::B
    );
    assert_eq!(level(Level::A, "Made Up", "Made Up (Dub)"), Level::A);
    assert_eq!(level(Level::D, "Made Up", "Made Up"), Level::D);
}

#[test]
fn a_print_finds_copies_and_not_strangers() {
    let a = song(90, 7);
    let mut late = vec![[0.; 2]; 100_001];
    late.extend(gain(&played(&a, 0., 1.003), 0.3));
    let search = Search::new(&print(&a));
    assert!(search.votes(&print(&late)) >= ENOUGH);
    assert!(search.votes(&print(&song(90, 8))) < ENOUGH);
    // Silence and sounds shorter than a fingerprint say nothing.
    let quiet = print(&vec![[0.; 2]; 60 * SECOND]);
    assert!(Search::new(&quiet).votes(&quiet) < ENOUGH);
    assert!(print(&a[..SECOND]).is_empty() && print(&[]).is_empty());
}

#[test]
fn repeating_tracks_count_every_vote_and_pause_inside_a_candidate() {
    let alternating: Vec<u32> = (0..7200).map(|i| i % 2).collect();
    let search = Search::new(&alternating);
    // Half the items at zero lag, and one fewer on either side at two frames.
    assert_eq!(search.votes(&alternating), 3 * 3600 - 2);
    let checks = std::cell::Cell::new(0);
    assert!(
        search
            .votes_while(&alternating, &|| {
                checks.set(checks.get() + 1);
                checks.get() < 3
            })
            .is_err()
    );
    assert_eq!(checks.get(), 3);
}
