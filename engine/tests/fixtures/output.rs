use selecta_engine::*;
use std::sync::Arc;

pub fn playing(n: usize, waveform: impl Fn(usize) -> Stereo) -> Mixer {
    let clip = Arc::new(Clip::new(Id([91; 32]), (0..n).map(waveform).collect()));
    let mut m = Mixer::default();
    m.board
        .apply(Actor::Solo, Change::select(0, clip.id, Marks::default(), 1))
        .unwrap();
    let change = Change::new(0, Op::Ready, n as f64).on(&m.board.decks[0]);
    m.board.apply(Actor::System, change).unwrap();
    let change = Change::new(0, Op::Play, 0.).on(&m.board.decks[0]);
    m.board.apply(Actor::Solo, change).unwrap();
    m.board.master = 1.;
    m.clips[0] = Some(clip);
    m
}
pub fn close(a: f32, b: f32) {
    assert!((a - b).abs() < 0.00002, "{a} vs {b}");
}
