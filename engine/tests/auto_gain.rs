//! Auto gain follows program changes without delaying sound.
use selecta_engine::*;
use std::{f32::consts::TAU, sync::Arc};

#[path = "fixtures/output.rs"]
mod fixture;
use fixture::{close, playing};

const SECOND: usize = RATE as usize;
const STEP: usize = SECOND / 100;
const ENTRY: usize = 1400;
const RETURN: usize = 2200;

fn track(loud: f32, duration: usize) -> Mixer {
    let data = (0..STEP * 2500)
        .map(|i| {
            let a = if (ENTRY..ENTRY + duration).contains(&(i / STEP)) {
                loud
            } else {
                0.052
            };
            let sample = a * (TAU * 100. * (i % SECOND) as f32 / SECOND as f32).sin();
            [sample; 2]
        })
        .collect();
    let clip = Arc::new(Clip::new(Id([71; 32]), data));
    let mut m = Mixer::default();
    m.board.master = 1.;
    m.board.output = MasterBus {
        rider_max: 6.,
        ..MasterBus::performance()
    };
    m.board.decks[0] = Deck {
        id: clip.id,
        playing: true,
        length: clip.frames(),
        ..Deck::default()
    };
    m.clips[0] = Some(clip);
    m
}

fn read(m: &mut Mixer, count: usize) -> Vec<(Levels, f32)> {
    let mut block = vec![Output::default(); STEP];
    (0..count)
        .map(|_| {
            let levels = m.render(&mut block);
            let power = block.iter().map(|x| x.master[0] * x.master[0]).sum::<f32>() / STEP as f32;
            (levels, 10. * power.max(1e-10).log10())
        })
        .collect()
}

#[test]
fn a_sustained_return_arrives_without_the_breakdowns_boost() {
    for loud in [0.255, 0.82, 1.32] {
        let v = read(&mut track(loud, RETURN - ENTRY), RETURN + 155);
        assert!(v[ENTRY - 60].0.rider < -4.);
        assert!(
            (-0.05..=2.5).contains(&v[ENTRY - 1].0.rider),
            "gain reduction just before {loud} was {} dB",
            v[ENTRY - 1].0.rider
        );
        let settled = v[RETURN - 10].1;
        let start = v[ENTRY..ENTRY + 20].iter().map(|(_, db)| *db).sum::<f32>() / 20.;
        assert!(
            (start - settled).abs() < 1.0,
            "opening {start}, settled {settled}"
        );
        assert!(
            v[RETURN + 120].0.rider < -3.5,
            "the quiet section stayed down"
        );
        assert!(
            v.iter()
                .all(|(l, _)| l.master <= 10f32.powf(-1.5 / 20.) + 1e-6)
        );
    }
}
#[test]
fn an_isolated_hit_never_ducks_the_preceding_music() {
    let v = read(&mut track(0.94, 3), ENTRY);
    assert!(v[ENTRY - 1].0.rider < -5.);
}

#[test]
fn a_reset_reaches_the_defaults_through_the_strip_that_0_8_8_knows() {
    let mut bus = MasterBus {
        ceiling: -3.,
        ..MasterBus::default()
    };
    bus.set(Op::ResetOutput, 0.).unwrap();
    // Recordings and rooms from 0.8.8 hold this one move alone.
    assert_eq!(bus, MasterBus::banded());
    for (op, value) in MasterBus::RESET {
        bus.set(op, value).unwrap();
    }
    assert_eq!(bus, MasterBus::performance());
}

#[test]
fn performance_leaves_dynamics_off_and_preserves_saved_ones() {
    let mut full = MasterBus::performance();
    assert!(full.valid() && full.limiter && full.clip && full.rider);
    assert!(!full.compressor && !full.multiband && !full.upward);
    assert_eq!((full.rider_max, full.lift_max, full.makeup), (0., 2., 0.));
    assert_eq!((full.lift_threshold, full.lift_ratio), (-22., 1.5));
    assert_eq!(
        (full.lift_attack_ms, full.lift_release_ms, full.lift_makeup),
        (300., 4., 0.)
    );
    assert_eq!((full.threshold, full.headroom), (-6., 4.));
    assert!(!MasterBus::default().upward && !MasterBus::default().multiband);
    for enabled in [true, false] {
        full.set(Op::Multiband, f64::from(enabled)).unwrap();
        full.set(Op::Upward, f64::from(enabled)).unwrap();
        full.set(Op::RiderMax, 6.).unwrap();
        let saved = serde_json::to_string(&full).unwrap();
        assert_eq!(serde_json::from_str::<MasterBus>(&saved).unwrap(), full);
    }
    full.set(Op::Threshold, 6.).unwrap();
    assert_eq!(full.threshold, 0.);
    full.threshold = 0.01;
    assert!(!full.valid());
}

fn audition(levels: &[f32], master: f32) -> Mixer {
    let mut m = Mixer::default();
    m.board.output = MasterBus::banded();
    m.board.master = master;
    for (i, &level) in levels.iter().enumerate() {
        let data = (0..(SECOND * 6))
            .map(|n| {
                let amplitude = if n < SECOND * 4 { 0.04 * level } else { level };
                let x = amplitude * (TAU * 80. * (n % SECOND) as f32 / SECOND as f32).sin();
                [x, x]
            })
            .collect();
        let c = Arc::new(Clip::new(Id([i as u8 + 1; 32]), data));
        m.board.decks[i] = Deck {
            id: c.id,
            playing: true,
            assign: 0,
            length: c.frames(),
            ..Deck::default()
        };
        m.clips[i] = Some(c);
    }
    m
}

#[test]
fn full_scale_solo_and_quiet_pairs_keep_their_original_dynamics() {
    for (gains, master) in [(&[1.][..], 1.), (&[1.], 0.8), (&[0.4, 0.55], 1.)] {
        let mut m = audition(gains, master);
        // A saved full-mix strip with no boost must still pass this unchanged.
        m.board.output.multiband = false;
        m.board.output.upward = false;
        m.board.output.rider_max = 0.;
        m.board.output.threshold = -1.;
        let fixed = 10f32.powf(-m.board.output.headroom / 20.) * master;
        let mut block = [Output::default(); STEP];
        for _ in 0..600 {
            let meters = m.render(&mut block);
            assert!(
                meters.compression.abs() < 1e-5
                    && meters.boost == 0.
                    && meters.rider == 0.
                    && meters.limiting == 0.,
                "{meters:?}"
            );
            for frame in block {
                let expected = (frame.a[0] + frame.b[0]) * fixed;
                assert!((frame.master[0] - expected).abs() < 2e-6);
            }
        }
    }
}

#[test]
fn a_hot_input_and_an_equally_loud_overlap_are_controlled_the_same_way() {
    let mut solo = audition(&[2.], 1.);
    let mut pair = audition(&[1., 1.], 1.);
    let mut peak = 0f32;
    let mut a = [Output::default(); STEP];
    let mut b = a;
    for _ in 0..600 {
        let left = solo.render(&mut a);
        let right = pair.render(&mut b);
        peak = peak.max(right.compression);
        assert_eq!(left.compression, right.compression);
        for (x, y) in a.iter().zip(b) {
            assert_eq!(x.master, y.master);
            assert!(y.master[0].abs() <= 10f32.powf(-1.5 / 20.) + 1e-6);
        }
    }
    assert!(peak > 0.25, "compressor did not respond to overlap: {peak}");
}

#[test]
fn a_response_choice_changes_timing_together_and_preserves_the_signal_path() {
    let mut m = Mixer::default();
    let original = MasterBus::banded();
    m.board.output = original;
    for (choice, attack_ms, recovery_db_s, hold_s) in [
        (0., 1500., 0.3, 30.),
        (2., 250., 2., 5.),
        (1., 750., 0.5, 20.),
    ] {
        let change = Change::new(0, Op::RiderResponse, choice).on(&m.board.decks[0]);
        m.board.apply(Actor::Solo, change).unwrap();
        let response = GainResponse {
            attack_ms,
            recovery_db_s,
            hold_s,
        };
        assert_eq!(
            m.board.output,
            MasterBus {
                response,
                ..original
            }
        );
    }
    assert_eq!(
        original.response,
        GainResponse {
            attack_ms: 250.,
            recovery_db_s: 2.,
            hold_s: 5.,
        }
    );
    // A saved strip from before timing controls still plays as recorded.
    let mut saved = serde_json::to_value(original).unwrap();
    saved.as_object_mut().unwrap().remove("response");
    assert_eq!(
        serde_json::from_value::<MasterBus>(saved).unwrap(),
        m.board.output
    );
    m.board.output.set(Op::RiderRecovery, 1.4).unwrap();
    let custom = serde_json::to_value(m.board.output).unwrap();
    assert_eq!(
        serde_json::from_value::<MasterBus>(custom).unwrap(),
        m.board.output
    );
    m.board.output.set(Op::ResetOutput, 0.).unwrap();
    assert_eq!(m.board.output, original);
}

#[test]
fn response_controls_have_bounds_and_reject_unknown_presets() {
    let mut bus = MasterBus::performance();
    for v in [1.5, -1., 3., f64::NAN] {
        assert!(bus.set(Op::RiderResponse, v).is_err());
        assert_eq!(bus, MasterBus::performance());
    }
    for (op, v) in [
        (Op::RiderAttack, 0.),
        (Op::RiderRecovery, 50.),
        (Op::RiderHold, -5.),
    ] {
        assert!(op.output_setting());
        bus.set(op, v).unwrap();
    }
    assert_eq!(
        bus.response,
        GainResponse {
            attack_ms: 100.,
            recovery_db_s: 4.,
            hold_s: 0.
        }
    );
    assert!(bus.valid());
    let stored = serde_json::to_string(&bus).unwrap();
    assert_eq!(serde_json::from_str::<MasterBus>(&stored).unwrap(), bus);
    bus.response.hold_s = 31.;
    assert!(!bus.valid());
    bus.set(Op::ResetOutput, 0.).unwrap();
    assert_eq!(bus, MasterBus::banded());
}

fn cut_and_return(choice: f64) -> (f32, f32) {
    let mut m = playing(SECOND * 5, |i| {
        let amp = if i < SECOND * 2 { 1.65 } else { 0.4 };
        [amp * (TAU * 100. * (i % SECOND) as f32 / SECOND as f32).sin(); 2]
    });
    m.board.output.rider = true;
    m.board.output.set(Op::RiderResponse, choice).unwrap();
    let samples = read(&mut m, 410);
    for (levels, _) in &samples {
        assert!(levels.master <= 10f32.powf(-1.5 / 20.) + 1e-6);
    }
    (
        samples[49].0.rider,
        samples[299].0.rider - samples[399].0.rider,
    )
}

#[test]
fn response_changes_both_rates_with_the_same_peak_ceiling() {
    let values = [0., 1., 2.].map(cut_and_return);
    let [(slow, _), (balanced, _), (fast, _)] = values;
    println!("cut after 500 ms: {slow:.3}, {balanced:.3}, {fast:.3} dB");
    assert!(fast > balanced + 0.5 && balanced > slow + 0.5);
    for ((_, recovery), expected) in values.into_iter().zip([0.3, 0.5, 2.]) {
        assert!(
            (recovery - expected).abs() < 0.1,
            "{recovery} dB/s instead of {expected}"
        );
    }
}

#[test]
fn shortening_the_hold_applies_to_a_break_already_underway() {
    let mut m = playing(
        SECOND * 8,
        |i| if i < SECOND * 2 { [1.6; 2] } else { [0.; 2] },
    );
    let mut block = vec![Output::default(); SECOND * 4];
    m.board.output.rider = true;
    m.render(&mut block);
    let held = m.render(&mut block[..SECOND]).rider;
    assert!(held > 2.);
    assert_eq!(m.render(&mut block[..SECOND]).rider, held);
    m.board.output.set(Op::RiderHold, 1.).unwrap();
    let resumed = m.render(&mut block[..SECOND]).rider;
    assert!((held - resumed - 0.5).abs() < 0.08);
}

/// Copy of the engine's rider release, dB given back per second.
const RIDER_RELEASE: f32 = 0.5;

/// A 100 Hz tone `over` dB above the ceiling for `loud` frames, then -20 dBFS.
fn riding(rider: bool, over: f32, loud: usize, blocks: &[usize]) -> (Vec<Output>, Vec<Levels>) {
    let amp = 10f32.powf((-1.5 + over) / 20.);
    let frames: usize = blocks.iter().sum();
    let mut m = playing(frames + 1, |i| {
        let a = if i < loud { amp } else { 0.1 };
        let v = a * (i as f32 * std::f32::consts::TAU * 100. / 48000.).sin();
        [v, v]
    });
    m.board.output.rider = rider;
    let mut out = vec![Output::default(); frames];
    let mut levels = vec![];
    let mut at = 0;
    for &n in blocks {
        levels.push(m.render(&mut out[at..at + n]));
        at += n;
    }
    (out, levels)
}

#[test]
fn rider_takes_sustained_limiting_off_the_limiter() {
    let blocks = [480; 2000];
    let (_, on) = riding(true, 4., usize::MAX, &blocks);
    let (_, off) = riding(false, 4., usize::MAX, &blocks);
    for l in &on[1900..] {
        assert!(l.limiting < 0.5, "{}", l.limiting);
        assert!((l.rider - 3.7).abs() < 0.3, "{}", l.rider);
    }
    for l in &off[1900..] {
        assert!(l.limiting > 3.5 && l.rider == 0.);
    }
}

/// Copy of the engine's freeze: seconds of quiet before the rider gives gain back anyway.
const RIDER_FREEZE: f32 = 20.;

/// A 100 Hz tone in sections of (seconds, dB over the ceiling), `None` for
/// silence, rendered in 10 ms blocks: one `Levels` per 10 ms.
fn sections(rider: bool, parts: &[(usize, Option<f32>)]) -> (Vec<Output>, Vec<Levels>) {
    let mut amps = vec![];
    for &(seconds, over) in parts {
        let a = over.map_or(0., |db| 10f32.powf((-1.5 + db) / 20.));
        amps.extend(std::iter::repeat_n(a, seconds * 48000));
    }
    let frames = amps.len();
    let mut m = playing(frames + 1, |i| {
        let a = amps.get(i).copied().unwrap_or(0.);
        let v = a * (i as f32 * std::f32::consts::TAU * 100. / 48000.).sin();
        [v, v]
    });
    m.board.output.rider = rider;
    let mut out = vec![Output::default(); frames];
    let levels = out.chunks_mut(480).map(|c| m.render(c)).collect();
    (out, levels)
}

/// 10 ms blocks from `from` until the rider is back at exactly unity.
fn back_after(levels: &[Levels], from: usize) -> f32 {
    levels[from..].iter().position(|l| l.rider == 0.).unwrap() as f32 / 100.
}

#[test]
fn rider_returns_to_exactly_unity_at_the_release_rate() {
    // Four loud tracks, then one at full level: within 3 dB of the
    // threshold, so the gain given back is tested and release is immediate.
    let parts = [(10, Some(4.)), (20, Some(-3.))];
    let (on, levels) = sections(true, &parts);
    let (off, _) = sections(false, &parts);
    let taken = levels[999].rider;
    assert!(taken > 3., "{taken}");
    let seconds = back_after(&levels, 1000);
    let expected = taken / RIDER_RELEASE;
    assert!(
        (expected - 0.1..=expected + 0.1).contains(&seconds),
        "{seconds} vs {expected}"
    );
    // Once back at unity, the output is exactly the rider-off output.
    let from = 1001 * 480 + (seconds * 48000.) as usize;
    for (a, b) in on[from..].iter().zip(&off[from..]) {
        assert_eq!(a.master, b.master);
    }
}

#[test]
fn rider_holds_through_a_quiet_breakdown_so_the_return_is_not_slammed() {
    // 18 dB under the ceiling for 12 s, then the full stack again.
    let parts = [(10, Some(4.)), (12, Some(-18.)), (8, Some(4.))];
    let (_, levels) = sections(true, &parts);
    let (_, off) = sections(false, &parts);
    let taken = levels[999].rider;
    let held = levels[2199].rider;
    // Only the second or so while the peak falls through the margin.
    assert!(taken - held < 1., "{taken} -> {held}");
    let entry = |l: &[Levels]| l[2200..2300].iter().map(|l| l.limiting).fold(0., f32::max);
    // Rider off, the return hits the limiter by the whole 4 dB.
    assert!(entry(&off) > 3.5, "{}", entry(&off));
    assert!(entry(&levels) < 1.5, "{}", entry(&levels));
    assert!(levels[2900..].iter().all(|l| (l.rider - taken).abs() < 0.3));
}

#[test]
fn rider_gives_gain_back_after_a_long_silence_but_holds_through_a_short_one() {
    let (_, long) = sections(true, &[(10, Some(4.)), (30, None), (5, Some(-3.))]);
    let taken = long[999].rider;
    // Frozen for the freeze time (counted once the peak has fallen below
    // the loud level, about 1.4 s in), then released at the normal rate.
    let freeze = 1000 + (RIDER_FREEZE * 100.) as usize;
    assert!(long[freeze].rider > taken - 0.7, "{}", long[freeze].rider);
    let seconds = back_after(&long, 1000);
    let expected = RIDER_FREEZE + taken / RIDER_RELEASE;
    assert!(
        (expected..=expected + 2.).contains(&seconds),
        "{seconds} vs {expected}"
    );
    // The new track starts at unity.
    assert!(long[4000..].iter().all(|l| l.rider == 0.));
    let (_, short) = sections(true, &[(10, Some(4.)), (5, None), (20, Some(-3.))]);
    let held = short[1499].rider;
    assert!(held > taken - 0.7, "{taken} -> {held}");
    // A new track at full level takes it straight back.
    let seconds = back_after(&short, 1500);
    let expected = held / RIDER_RELEASE;
    assert!(
        (expected - 0.1..=expected + 0.1).contains(&seconds),
        "{seconds} vs {expected}"
    );
}

#[test]
fn rider_tracks_a_quiet_section_and_backs_off_on_the_drop() {
    let parts = [(5, Some(-1.)), (12, Some(-18.)), (5, Some(-1.))];
    let (on, levels) = sections(true, &parts);
    let (off, _) = sections(false, &parts);
    assert!(levels[..500].iter().all(|l| l.rider == 0.));
    // It earned that lift in the breakdown, then saw the louder passage
    // in decoded audio before any of it reached the speakers.
    assert!(levels[1649].rider < -3., "lift {}", -levels[1649].rider);
    assert!(levels[1699].rider >= 0., "still lifted at the transition");
    assert!(levels[1705].rider >= 0., "lift still active after 60 ms");
    assert!(
        levels[1700..]
            .iter()
            .all(|l| l.master <= 10f32.powf(-1.5 / 20.) + 1e-6)
    );
    // Booth bypasses the limiter and must match exactly. On master the
    // limiter's f32 release can settle a fraction of a hundredth of a dB low.
    let tail = &levels[2000..];
    assert!(tail.iter().all(|l| l.rider == 0. && l.limiting < 0.01));
    let tolerance = 10f32.powf(0.01 / 20.) - 1.;
    for (a, b) in on.iter().zip(&off).skip(20 * 48000) {
        assert_eq!(a.booth, b.booth);
        for (x, y) in a.master.into_iter().zip(b.master) {
            assert!((x - y).abs() <= tolerance * y.abs());
        }
    }
}

#[test]
fn rider_is_inert_when_the_limiter_is_not_pushed() {
    let blocks = [480; 500];
    let (on, levels) = riding(true, -1., usize::MAX, &blocks);
    let (off, _) = riding(false, -1., usize::MAX, &blocks);
    assert!(levels.iter().all(|l| l.rider == 0.));
    for (a, b) in on.iter().zip(&off) {
        assert_eq!((a.master, a.booth), (b.master, b.booth));
    }
}

#[test]
fn rider_output_does_not_depend_on_block_size() {
    let loud = 3 * 48000;
    let even = vec![4800; 60];
    let mut odd = vec![];
    let mut left = 288_000;
    for n in [1, 37, 997, 4800, 64].into_iter().cycle() {
        let n = n.min(left);
        odd.push(n);
        left -= n;
        if left == 0 {
            break;
        }
    }
    let (a, la) = riding(true, 6., loud, &even);
    let (b, _) = riding(true, 6., loud, &odd);
    assert!(la[29].rider > 1.);
    for (x, y) in a.iter().zip(&b) {
        assert_eq!((x.master, x.booth), (y.master, y.booth));
    }
    let (a, la) = riding(true, -18., usize::MAX, &even);
    let (b, _) = riding(true, -18., usize::MAX, &odd);
    assert!(la.last().unwrap().rider < -1.);
    for (x, y) in a.iter().zip(&b) {
        assert_eq!((x.master, x.booth), (y.master, y.booth));
    }
}

#[test]
fn rider_resets_with_its_switch_or_the_limiter_and_old_settings_ride() {
    for limiter in [false, true] {
        let mut m = playing(480_000, |i| {
            let v = 1.5 * (i as f32 * std::f32::consts::TAU * 100. / 48000.).sin();
            [v, v]
        });
        m.board.output.rider = true;
        let mut buf = vec![Output::default(); 48000];
        assert!(m.render(&mut buf).rider > 1.);
        if limiter {
            m.board
                .apply(Actor::Solo, Change::new(0, Op::Limiter, 0.))
                .unwrap();
        } else {
            m.board
                .apply(Actor::Solo, Change::new(0, Op::Rider, 0.))
                .unwrap();
        }
        assert_eq!(m.render(&mut buf[..1]).rider, 0.);
        m.board.output.limiter = true;
        m.board.output.rider = true;
        // Starts again from unity, not from the earlier attenuation.
        assert!(m.render(&mut buf[..4800]).rider < 1.);
    }
    let opt: MasterBus = serde_json::from_str(r#"{"limiter":true}"#).unwrap();
    assert!(opt.rider);
    assert!(!MasterBus::default().rider && MasterBus::performance().rider);
    let text = serde_json::to_string(&MasterBus::default()).unwrap();
    assert!(text.contains(r#""rider":false"#));
    let mut opt = MasterBus::default();
    opt.set(Op::Rider, 1.).unwrap();
    assert!(opt.rider && Op::Rider.output_setting());
}

#[test]
fn rider_lifts_sustained_quiet_music_but_not_short_hits_or_silence() {
    let (_, levels) = sections(
        true,
        &[(2, Some(-18.)), (5, None), (17, Some(-24.)), (2, None)],
    );
    assert!(levels[..990].iter().all(|l| l.rider == 0.));
    let gain = -levels[2399].rider;
    assert!((5.95..=6.01).contains(&gain), "lift {gain}");
    assert!(levels.windows(2).all(|w| w[0].rider - w[1].rider < 0.0055));
    assert_eq!(levels.last().unwrap().rider, 0.);
    let (_, dip) = sections(true, &[(5, Some(-9.)), (1, Some(-18.))]);
    assert!(dip.iter().all(|l| l.rider == 0.));
    let (_, isolated) = sections(
        true,
        &[
            (1, None),
            (1, Some(-15.)),
            (1, None),
            (1, Some(-15.)),
            (1, None),
        ],
    );
    assert!(isolated.iter().all(|l| l.rider == 0.));
}

#[test]
fn rider_does_not_chase_master_volume_or_noise() {
    for (amplitude, level, upward) in [(0.9, 0.1, false), (0.9, 0.1, true), (0.0001, 1., false)] {
        let mut m = playing(288001, |_| [amplitude; 2]);
        m.board.master = level;
        m.board.output.rider = true;
        m.board.output.upward = upward;
        let mut buf = vec![Output::default(); 4800];
        for _ in 0..60 {
            assert_eq!(m.render(&mut buf).rider, 0.);
        }
    }
}

// Preserve the response of an existing setup with lift enabled.
fn saved_lift() -> MasterBus {
    MasterBus {
        upward: true,
        multiband: true,
        headroom: 5.,
        makeup: 2.5,
        ratio: 2.,
        threshold: -12.,
        attack_ms: 8.,
        rider_max: 6.,
        lift_max: 2.,
        response: GainResponse::default(),
        ..MasterBus::banded()
    }
}

#[test]
fn rider_and_upward_share_dynamic_lift_in_both_modes() {
    for split in [false, true] {
        let mut m = playing(18 * 48000, |_| [0.03; 2]);
        m.board.output = saved_lift();
        m.board.output.upward = true;
        m.board.output.multiband = split;
        m.board.output.lift_threshold = -14.;
        let mut buf = vec![Output::default(); 480];
        let mut both = false;
        for _ in 0..1700 {
            let l = m.render(&mut buf);
            both |= l.rider < -1. && l.boost > 1.;
            assert!(l.boost - l.rider <= 6.01);
        }
        assert!(both);
        let l = m.render(&mut buf);
        assert!(l.rider < -5.95 && l.boost < 0.01);
    }
}

#[test]
fn rider_can_lift_quiet_beats_with_short_peaks() {
    for split in [false, true] {
        // A 174 BPM beat with a short attack that exceeded the old peak veto.
        let mut m = playing(12 * 48000, |i| {
            let a = if i % 16552 < 240 { 0.58 } else { 0.06 };
            [a * (i as f32 * std::f32::consts::TAU * 100. / 48000.).sin(); 2]
        });
        m.board.output = saved_lift();
        let mut buf = vec![Output::default(); 4800];
        // Isolate the slow rider from fast lift on individual bands.
        m.board.output.upward = false;
        m.board.output.multiband = split;
        let mut saw_lift = false;
        for _ in 0..110 {
            let block = m.render(&mut buf);
            saw_lift |=
                matches!(block.rider_state, Some(RiderState::Lifting)) && block.rider < -0.05;
        }
        assert!(saw_lift);
        let l = m.render(&mut buf);
        // The split detector measures -1.97 dB on this kick, full mix exceeds 2 dB.
        let expected = if split { -1.95 } else { -2. };
        assert!(l.rider < expected, "rider {}", l.rider);
        let report = serde_json::to_value(l).unwrap();
        assert!(report["rider"].as_f64().unwrap() < f64::from(expected));
        // A kick can pause further lift while existing gain remains audible.
        assert_eq!(report["rider_state"], "peak_guard");
    }
}

#[test]
fn combined_audio_stays_inside_lift_limit_sample_by_sample() {
    for response in [GainResponse::default(), MasterBus::performance().response] {
        let mut m = playing(17 * 48000, |_| [0.03; 2]);
        m.board.output.rider = true;
        m.board.output.upward = true;
        m.board.output.lift_threshold = -14.;
        m.board.output.response = response;
        let mut buf = vec![Output::default(); 4800];
        let maximum = 0.03 * 10_f32.powf(6. / 20.);
        for _ in 0..160 {
            m.render(&mut buf);
            assert!(buf.iter().all(|frame| frame.master[0] <= maximum + 1e-6));
        }
        close(buf.last().unwrap().master[0], maximum);
    }
}

#[test]
fn fast_lift_keeps_the_shared_budget_and_never_clips_a_short_kick() {
    for split in [false, true] {
        let mut m = playing(12 * SECOND, |i| {
            let kick = i % 16552 < 240;
            let a = if kick { 0.58 } else { 0.06 };
            [a * (i as f32 * TAU * 100. / RATE as f32).sin(); 2]
        });
        m.board.output = MasterBus {
            multiband: split,
            ..MasterBus::banded()
        };
        let cap = m.board.output.rider_max;
        let ceiling = 10_f32.powf(m.board.output.ceiling / 20.);
        let mut buf = [Output::default(); STEP];
        let mut lift = 0_f32;
        for _ in 0..1100 {
            let levels = m.render(&mut buf);
            lift = lift.max(-levels.rider);
            assert!(levels.rider >= -cap - 1e-4 && levels.boost <= cap + 1e-4);
            assert!(
                buf.iter()
                    .all(|f| f.master.iter().all(|v| v.abs() <= ceiling + 1e-6))
            );
        }
        assert!(lift > 0.9 * cap, "lift {lift}");
    }
}

#[test]
fn rider_cap_round_trips_and_drop_sheds_maximum_lift() {
    let older: MasterBus = serde_json::from_str(r#"{"rider":true}"#).unwrap();
    assert_eq!(older.rider_max, 6.);
    let quiet = 30 * 48000;
    let mut m = playing(quiet + 48001, |i| {
        let a = if i < quiet { 0.025 } else { 1. };
        [a * (i as f32 * std::f32::consts::TAU * 100. / 48000.).sin(); 2]
    });
    m.board.output.rider = true;
    m.board
        .apply(Actor::Solo, Change::new(0, Op::RiderMax, 16.))
        .unwrap();
    assert_eq!(m.board.output.rider_max, 12.);
    let saved = serde_json::to_string(&m.board.output).unwrap();
    let restored: MasterBus = serde_json::from_str(&saved).unwrap();
    assert!(restored.valid() && restored.rider_max == 12.);
    let mut buf = vec![Output::default(); 4800];
    for _ in 0..294 {
        m.render(&mut buf);
    }
    let lift = -m.render(&mut buf).rider;
    assert!((11.95..=12.01).contains(&lift), "lift {lift}");
    for _ in 0..4 {
        m.render(&mut buf);
    }
    let before = m.render(&mut buf);
    assert!(before.rider >= 0., "still lifted {} dB", -before.rider);
    let drop = m.render(&mut buf[..2880]);
    assert!(drop.rider >= 0., "residual lift {}", -drop.rider);
    assert!(drop.master <= 10f32.powf(-1.5 / 20.) + 1e-6);
    m.board.output.set(Op::RiderMax, -1.).unwrap();
    assert_eq!(m.board.output.rider_max, 0.);
    m.board.output.set(Op::RiderMax, 2.).unwrap();
    m.board.output.set(Op::ResetOutput, 0.).unwrap();
    assert_eq!(m.board.output, MasterBus::banded());
}

#[test]
fn lift_enters_gradually_and_backs_off_on_a_loud_return() {
    for output in [MasterBus::banded(), saved_lift()] {
        check_lift_envelope(output);
    }
}

fn check_lift_envelope(output: MasterBus) {
    let mut m = playing(96001, |i| {
        let a = if i < 9600 {
            0.
        } else if i < 72000 {
            0.006
        } else {
            0.45
        };
        [a; 2]
    });
    m.board.output = output;
    let mut buf = [Output::default(); 480];
    for i in 0..200 {
        let l = m.render(&mut buf);
        assert!(l.boost <= output.lift_max + 0.001);
        if i < 20 {
            assert_eq!(l.boost, 0.);
        }
        if i == 24 {
            assert!(l.boost < 0.4);
        }
        if i == 149 {
            assert!(l.bands.unwrap()[0][0] > output.lift_max * 0.9);
        }
        if i == 160 {
            assert!(l.bands.unwrap()[0][0] < 0.01);
        }
    }
}

#[test]
fn rider_zero_cap_keeps_cut_available() {
    let mut m = playing(8 * 48000 + 1, |i| {
        [if i < 6 * 48000 { 0.05 } else { 1.5 }; 2]
    });
    m.board.output.rider = true;
    m.board.output.rider_max = 0.;
    let mut buf = vec![Output::default(); 48000];
    for _ in 0..5 {
        assert_eq!(m.render(&mut buf).rider, 0.);
    }
    // A zero limit forbids positive gain. It still permits preemptive cut.
    let before = m.render(&mut buf).rider;
    assert!(before > 0. && before < 2.5);
    m.render(&mut buf);
    assert!(m.render(&mut buf).rider > 0.);
}

#[test]
fn rider_resumes_lift_from_average_energy_after_loud_music() {
    let (_, levels) = sections(true, &[(2, Some(-6.)), (5, Some(-24.))]);
    assert!(matches!(levels[199].rider_state, Some(RiderState::AtLevel)));
    assert!(matches!(levels[699].rider_state, Some(RiderState::Lifting)));
    assert!(levels[699].rider < -1.);
}
