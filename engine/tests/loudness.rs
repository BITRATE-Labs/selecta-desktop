//! Any track played alone reaches Master equally loud.
use anyhow::Result;
use selecta_engine::*;
use serde_json::json;
use std::sync::Arc;

const SECONDS: usize = 40;

/// The same music, mastered at different levels and with different peaks.
fn releases() -> Vec<Arc<Clip>> {
    let mut music = vec![];
    demo::synth(1, SECONDS * RATE as usize, |s| {
        music.push(s.map(|x| f32::from(x) / 32768.));
        Ok(())
    })
    .unwrap();
    let peak = music.iter().flatten().fold(0f32, |a, x| a.max(x.abs()));
    // The gain into a soft clipper at full scale, then the level it is sold at.
    [
        (8., 1.),
        (10., 0.7),
        (16., 1.),
        (16., 0.5),
        (40., 1.),
        (40., 0.6),
    ]
    .into_iter()
    .enumerate()
    .map(|(i, (drive, level))| {
        let master = |x: f32| (x / peak * drive).tanh() * level;
        let data = music.iter().map(|s| s.map(master)).collect();
        Arc::new(Clip::new(Id([i as u8 + 1; 32]), data))
    })
    .collect()
}

fn load(clip: &Arc<Clip>, matched: bool) -> Result<Mixer> {
    let mut m = Mixer::default();
    m.board.output = MasterBus::performance();
    let mut select = Change::select(0, clip.id, Marks::default(), 1);
    select.load.match_loudness = matched;
    m.board.apply(Actor::Solo, select)?;
    let mut ready = Change::new(0, Op::Ready, clip.frames() as f64).on(&m.board.decks[0]);
    ready.match_gain = clip.find_loudness(None).map(loudness::gain);
    m.board.apply(Actor::System, ready)?;
    m.clips[0] = Some(clip.clone());
    Ok(m)
}

fn on_master(clip: &Arc<Clip>, matched: bool) -> Result<f32> {
    let mut m = load(clip, matched)?;
    let play = Change::new(0, Op::Play, 0.).on(&m.board.decks[0]);
    m.board.apply(Actor::Solo, play)?;
    let mut out = vec![Output::default(); clip.frames()];
    m.render(&mut out);
    let master: Vec<_> = out.iter().map(|o| o.master).collect();
    Ok(loudness::measure(&master).unwrap())
}

#[test]
fn the_same_music_at_any_level_is_equally_loud_on_master() -> Result<()> {
    let clips = releases();
    let spread = |matched| -> Result<f32> {
        let mut heard = clips
            .iter()
            .map(|c| on_master(c, matched))
            .collect::<Result<Vec<_>>>()?;
        eprintln!("matched {matched}: {heard:?}");
        heard.sort_by(f32::total_cmp);
        Ok(heard[heard.len() - 1] - heard[0])
    };
    let (before, after) = (spread(false)?, spread(true)?);
    assert!(before > 5. && after < 0.5, "{before} LU, then {after} LU");
    Ok(())
}

/// How far the gain of the chain moves, in dB, over 10 ms steps of the music.
fn movement(clip: &Arc<Clip>, output: MasterBus) -> Result<f64> {
    let render = |output| -> Result<Vec<Output>> {
        let mut m = load(clip, true)?;
        m.board.output = output;
        let play = Change::new(0, Op::Play, 0.).on(&m.board.decks[0]);
        m.board.apply(Actor::Solo, play)?;
        let mut out = vec![Output::default(); clip.frames()];
        m.render(&mut out);
        Ok(out)
    };
    let bare = render(MasterBus {
        limiter: false,
        ..MasterBus::default()
    })?;
    let energy = |x: &[Output]| {
        let squares = x.iter().flat_map(|o| o.master).map(|x| f64::from(x * x));
        squares.sum::<f64>()
    };
    let heard = render(output)?;
    let mut gains: Vec<_> = bare
        .chunks(BLOCK)
        .zip(heard.chunks(BLOCK))
        .filter(|(a, _)| energy(a) > 0.01)
        .map(|(a, z)| 10. * (energy(z) / energy(a)).log10())
        .collect();
    gains.sort_by(f64::total_cmp);
    Ok(gains[gains.len() - 1] - gains[0])
}

#[test]
fn a_single_matched_track_keeps_its_groove() -> Result<()> {
    for clip in &releases() {
        let now = movement(clip, MasterBus::performance())?;
        let was = movement(clip, MasterBus::banded())?;
        eprintln!("the gain moves by {now:.2} dB, by {was:.2} dB in 0.8.8");
        assert!(now < 0.1 && was > 0.3);
    }
    Ok(())
}

#[test]
fn the_gain_belongs_to_the_load_and_leaves_the_trim_alone() -> Result<()> {
    let clip = &releases()[4];
    let mut board = load(clip, true)?.board;
    let d = board.decks[0];
    let gain = d.match_gain.unwrap();
    assert!(gain < 0.9 && d.trim == 1.);
    // A double plays at the level of its source.
    let mut copy = Change::new(0, Op::CopyDeck, 0.).on(&d);
    copy.partner = Some(Partner {
        id: Id::default(),
        rev: 0,
    });
    copy.destination = Some(1);
    board.apply(Actor::Solo, copy)?;
    assert_eq!(board.decks[1].match_gain, Some(gain));
    // The next load decides for itself.
    let next = Change::select(0, Id([9; 32]), Marks::default(), 2);
    board.apply(Actor::Solo, next)?;
    assert_eq!(board.decks[0].match_gain, None);
    assert_eq!(load(clip, false)?.board.decks[0].match_gain, None);
    Ok(())
}

#[test]
fn a_recorded_board_without_it_plays_as_it_did() -> Result<()> {
    let old = json!(Board::default());
    assert!(old["decks"][0].get("match_gain").is_none());
    assert!(json!(Change::new(0, Op::Select, 0.)).get("load").is_none());
    let board: Board = serde_json::from_value(old)?;
    assert_eq!(board.decks[0].match_gain, None);
    Ok(())
}
