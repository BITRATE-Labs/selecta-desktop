use selecta_engine::*;
use std::sync::Arc;

// Powers of two keep the expected stereo sums exact. The four signals have
// separate channel weights, so exchanging any pair changes a channel test.
const SOURCE: [Stereo; 4] = [
    [0.0625, -0.125],
    [-0.03125, 0.0625],
    [0.25, 0.03125],
    [0.125, -0.0625],
];

fn set(m: &mut Mixer, i: usize, op: Op, value: f64) {
    let c = Change::new(i, op, value).on(&m.board.decks[i]);
    m.board.apply(Actor::Solo, c).unwrap();
}

fn four() -> Mixer {
    let mut m = Mixer::default();
    for (i, sample) in SOURCE.into_iter().enumerate() {
        let id = Id([1 + i as u8; 32]);
        let mut marks = demo::marks(i);
        marks.cue = 0.;
        marks.drop = 2000.;
        m.board
            .apply(Actor::Solo, Change::select(i, id, marks, 1))
            .unwrap();
        let change = Change::new(i, Op::Ready, 8192.).on(&m.board.decks[i]);
        m.board.apply(Actor::System, change).unwrap();
        m.clips[i] = Some(Arc::new(Clip::new(id, vec![sample; 8192])));
        set(&mut m, i, Op::Play, 0.);
    }
    m
}

#[test]
fn repeated_shortcuts_work_without_a_screen_update() {
    let mut m = four();
    m.board.decks[2].length = 900_000;
    let view = m.board.decks[2];
    let loop_key = Change::new(2, Op::ToggleLoop, 4.).on(&view);
    let fader_key = Change::new(2, Op::ToggleFader, 0.).on(&view);
    for expected in [true, false, true, false] {
        assert_eq!(
            loop_key.resolve(&m.board).value,
            if expected { 4. } else { 0. }
        );
        assert_eq!(fader_key.resolve(&m.board).op, Op::Fader);
        m.board.apply(Actor::Solo, loop_key).unwrap();
        m.board.apply(Actor::Solo, fader_key).unwrap();
        assert_eq!(m.board.decks[2].looping(), expected);
        assert_eq!(m.board.decks[2].fader > 0., expected);
    }
    let mut stale = fader_key;
    stale.rev = 0;
    assert!(m.board.apply(Actor::Solo, stale).is_err());
    assert_eq!(m.board.decks[2].starts, 1);
}

#[test]
fn input_meters_follow_the_signal_with_every_fader_down() {
    let mut m = four();
    let mut buffer = [Output::default(); 960];
    for i in 0..4 {
        set(&mut m, i, Op::Fader, 0.);
    }
    let peaks = [0.125, 0.0625, 0.25, 0.125, 0., 0., 0., 0.];
    let levels = m.render(&mut buffer);
    assert_eq!(levels.pre_fader, Some(peaks));
    assert_eq!(levels.channels(), [0.; DECKS]);
    assert!(buffer.iter().all(|frame| frame.master == [0.; 2]));
    assert_eq!(std::mem::take(&mut m.pre_fader), peaks);
    assert_eq!(std::mem::take(&mut m.levels).pre_fader, Some(peaks));
    set(&mut m, 1, Op::Fader, 0.5);
    set(&mut m, 2, Op::Pause, 0.);
    let levels = m.render(&mut buffer);
    assert_eq!(
        levels.pre_fader,
        Some([0.125, 0.0625, 0., 0.125, 0., 0., 0., 0.])
    );
    assert_eq!(levels.channels(), [0., 0.03125, 0., 0., 0., 0., 0., 0.]);
    assert_eq!(std::mem::take(&mut m.levels).pre_fader, Some(m.pre_fader));
    let mut old = serde_json::to_value(levels).unwrap();
    old.as_object_mut().unwrap().remove("pre_fader");
    old.as_object_mut().unwrap().remove("pre_rms");
    let old: Levels = serde_json::from_value(old).unwrap();
    assert_eq!(old.pre_fader, None);
    assert_eq!(old.pre_rms, None);
    assert_eq!(old.channels(), levels.channels());
}

#[test]
fn channel_meters_separate_energy_from_brief_peaks_without_opening_a_fader() {
    let mut m = four();
    let mut sparse = vec![[0.; 2]; 8192];
    sparse[240] = [1., -1.];
    let id = m.board.decks[0].id;
    m.clips[0] = Some(Arc::new(Clip::new(id, sparse)));
    for i in 0..4 {
        set(&mut m, i, Op::Fader, 0.);
    }
    let mut out = [Output::default(); 480];
    let level = m.render(&mut out);
    assert_eq!(level.pre_fader.unwrap()[0], 1.);
    let rms = level.pre_rms.unwrap();
    assert!(
        (0.012..0.018).contains(&rms[0]),
        "single full scale click {}",
        rms[0]
    );
    let power = (SOURCE[2][0].powi(2) + SOURCE[2][1].powi(2)) / 2.;
    let expected = (power * (1. - (-0.010_f32 / 0.080).exp())).sqrt();
    assert!(
        (rms[2] - expected).abs() < 0.00001,
        "stereo power {}",
        rms[2]
    );
    assert_eq!(level.master, 0.);
    assert_eq!(level.channels(), [0.; DECKS]);
    assert!(out.iter().all(|f| f.master == [0.; 2]));
    let tail = m.render(&mut out);
    assert!(tail.pre_rms.unwrap()[0] < rms[0]);
    assert_eq!(m.levels.pre_rms, tail.pre_rms);
    assert_eq!(m.levels.pre_fader.unwrap()[0], 1.);
    set(&mut m, 2, Op::Pause, 0.);
    assert_eq!(m.render(&mut out).pre_rms.unwrap()[2], 0.);
}

#[test]
fn metering_closed_decks_preserves_the_recording_and_audible_history() -> anyhow::Result<()> {
    use selecta_engine::take::{History, Live, Recorder};
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("work");
    std::fs::create_dir_all(&root)?;
    let dir = root.join(format!(
        "channel-meter-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos()
    ));
    let mut live = Live::default();
    live.mix = four();
    set(&mut live.mix, 0, Op::Master, 0.5);
    live.mix.phones.cue[..4].copy_from_slice(&[false, true, true, true]);
    live.recorder = Some(Recorder::start(
        dir.clone(),
        true,
        true,
        Actor::Solo,
        &live.mix,
    )?);
    let mut buffer = vec![Output::default(); 1920];
    live.render(&mut buffer);
    live.recorder.take().unwrap().close()?;
    let history = History::open(&dir)?;
    assert_eq!(history.entries.len(), 1);
    assert_eq!(history.entries[0].side, 0);
    assert_eq!(history.entries[0].end, 1920);
    for row in history.rows {
        assert_eq!(
            row.levels.pre_fader,
            Some([0.125, 0.0625, 0.25, 0.125, 0., 0., 0., 0.])
        );
        assert_eq!(row.levels.channels(), [0.125, 0., 0., 0., 0., 0., 0., 0.]);
    }
    let pcm = hound::WavReader::open(dir.join("master.wav"))?
        .samples::<f32>()
        .collect::<Result<Vec<_>, _>>()?;
    assert_eq!(pcm.len(), 3840);
    for pair in pcm.as_chunks::<2>().0 {
        assert_eq!(*pair, [0.03125, -0.0625]);
    }
    Ok(())
}

#[test]
fn four_faders_assignments_headphone_isolation_and_sum() {
    let mut m = four();
    let mut buffer = [Output::default(); 64];
    m.phones.level = 1.;
    m.phones.cue[..4].copy_from_slice(&[false, false, true, true]);
    set(&mut m, 0, Op::Master, 0.5);
    let levels = m.render(&mut buffer);
    assert_eq!(levels.channels(), [0.125, 0., 0., 0., 0., 0., 0., 0.]);
    for frame in &buffer {
        assert_eq!(frame.phones, [0.375, -0.03125]);
        assert_eq!(frame.master, [0.03125, -0.0625]);
    }
    for i in 0..4 {
        set(&mut m, i, Op::Fader, 1.);
    }
    let levels = m.render(&mut buffer);
    assert_eq!(
        levels.channels(),
        [0.125, 0.0625, 0.25, 0.125, 0., 0., 0., 0.]
    );
    for frame in &buffer {
        assert_eq!([frame.a, frame.b, frame.c, frame.d], SOURCE);
        assert_eq!(frame.master, [0.203125, -0.046875]);
    }
    set(&mut m, 0, Op::Cross, -1.);
    set(&mut m, 3, Op::Assign, 0.);
    set(&mut m, 2, Op::Assign, 1.);
    set(&mut m, 3, Op::Fader, 0.5);
    let levels = m.render(&mut buffer);
    assert_eq!(levels.channels(), [0.125, 0., 0., 0.0625, 0., 0., 0., 0.]);
    for frame in &buffer {
        assert_eq!(frame.master, [0.0625, -0.078125]);
        assert_eq!(frame.phones, [0.375, -0.03125]);
    }
    m.phones.master = true;
    m.phones.blend = 0.5;
    m.render(&mut buffer);
    for frame in &buffer {
        assert_eq!(frame.phones, [0.21875, -0.0546875]);
    }
    set(&mut m, 0, Op::Cross, 1.);
    let levels = m.render(&mut buffer);
    assert_eq!(
        levels.channels(),
        [0., 0.0625, 0.25, 0.0625, 0., 0., 0., 0.]
    );
    assert_eq!(m.board.decks.map(|d| d.starts), [1, 1, 1, 1, 0, 0, 0, 0]);
}

#[test]
fn three_followers_can_use_c_as_their_tempo_source() {
    let mut m = four();
    set(&mut m, 2, Op::Pitch, 5.);
    for i in [0, 1, 3] {
        set(&mut m, i, Op::Sync, 4.);
        set(&mut m, i, Op::Pitch, -7.5);
        set(&mut m, i, Op::Range, 4.);
        assert_eq!(m.board.decks[i].leader, 2);
        assert_eq!(m.board.decks[i].pitch, -4.);
        assert!((m.board.bpm(i) - 182.7).abs() < 1e-6);
    }
    let feedback = Change::new(2, Op::Sync, 2.).on(&m.board.decks[2]);
    assert!(m.board.apply(Actor::Solo, feedback).is_err());
    set(&mut m, 2, Op::Pitch, 0.);
    for i in 0..4 {
        assert_eq!(m.board.bpm(i), 174.);
    }
    set(&mut m, 2, Op::Pause, 0.);
    let replacement = Change::select(2, Id([55; 32]), demo::marks(2), 2);
    m.board.apply(Actor::Solo, replacement).unwrap();
    assert_eq!(m.board.tempo_master, Some(0));
    for i in [0, 1, 3] {
        assert_eq!(m.board.decks[i].leader, 0);
        assert!(m.board.decks[i].sync);
        assert_eq!(m.board.bpm(i), 174.);
    }
    assert!(!m.board.decks[2].sync);
    assert!(m.board.decks[0].playing && m.board.decks[1].playing && m.board.decks[3].playing);
}

#[test]
fn offering_live_d_does_not_transfer_or_reset_c() {
    let mut m = four();
    let c = m.board.decks[2];
    let claim = Change::new(3, Op::Claim, 0.).on(&m.board.decks[3]);
    assert!(m.board.apply(Actor::Friend, claim).is_err());
    set(&mut m, 3, Op::Offer, 1.);
    // A previously blocked press cannot start a later handoff.
    assert!(m.board.apply(Actor::Friend, claim).is_err());
    let accept = Change::new(3, Op::Claim, 0.).on(&m.board.decks[3]);
    m.board.apply(Actor::Friend, accept).unwrap();
    assert_eq!(m.board.decks[3].owner, Some(Actor::Friend));
    assert_eq!(m.board.decks[2].owner, c.owner);
    let replace = Change::select(3, Id([9; 32]), demo::marks(3), 2);
    assert!(m.board.apply(Actor::Friend, replace).is_err());
    let cut = Change::new(3, Op::Fader, 0.).on(&m.board.decks[3]);
    assert!(m.board.apply(Actor::Solo, cut).is_err());
    m.render(&mut [Output::default(); 32]);
    assert!(
        m.board.decks[..4]
            .iter()
            .all(|d| d.pos == 32. && d.starts == 1)
    );
}
