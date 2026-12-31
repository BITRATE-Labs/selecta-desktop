//! Platform-independent audio, transport and take format.
pub mod audio_id;
pub mod beat_fx;
pub use beat_fx::BeatFx;
pub mod color;
pub use color::ColorFx;
pub mod demo;
pub mod loudness;
pub mod mix;
pub mod phrases;
pub mod predict;
pub mod rate;
pub mod rhythm;
pub mod same;
pub mod spectrum;
pub mod take;
pub mod tonality;
pub mod track;
pub use mix::*;
pub use track::*;

pub const RATE: u32 = 48000;
pub const HZ: f64 = RATE as f64;
pub const BLOCK: usize = 480;
pub type Stereo = [f32; 2];
pub fn beat(bpm: f64) -> f64 {
    HZ * 60. / bpm
}
pub fn bars(n: f64) -> u64 {
    (beat(174.) * 4. * n).round() as u64
}
