use selecta_engine::{Clip, Id, Marks, decode, scan};
use std::{env, fs, path::PathBuf};

#[test]
fn display_offsets_do_not_shift_the_audio_grid() {
    let mut m = Marks {
        bpm: 174.,
        grid: 521.,
        ..Marks::default()
    };
    let beat = m.snap(15712.);
    for a in 0..4 {
        for b in 0..4 {
            m.bar_offset = a;
            m.phrase_offset = b;
            m.validate(45000).unwrap();
            assert_eq!(beat, m.snap(15712.));
        }
    }
    m.bar_offset = 4;
    assert!(m.validate(45000).is_err());
    m.bar_offset = 0;
    m.phrase_offset = 4;
    assert!(m.validate(45000).is_err());
}

#[test]
fn loud_hits_do_not_fill_the_long_view() {
    let mut samples = vec![[0.0; 2]; 1_600_000];
    samples[5] = [0.95, -0.95];
    let clip = Clip::new(Id::default(), samples);
    let bins = clip.window_peaks(0, clip.frames()).unwrap();
    assert!(bins[0][0] > 240);
    assert!(bins[0][3] < clip.peaks[0][3]);
    assert!(bins.last().unwrap().iter().all(|&x| x == 0));
}

#[test]
fn swings_follow_the_sound_above_and_below_the_line() {
    // Bins of 120 frames, each seen through its middle 84.
    let mut samples = vec![[0.0; 2]; 1200];
    samples[121] = [-1., -1.];
    samples[140] = [1., 1.];
    samples[200] = [-0.25, -0.25];
    samples[300] = [0.5, -0.5];
    samples[360..480].fill([0.25; 2]);
    let clip = Clip::new(Id::default(), samples);
    assert_eq!(clip.swings.len(), clip.peaks.len());
    assert_eq!(
        clip.swings[..4],
        [[128, 128], [255, 65], [128, 128], [192, 192]]
    );
    let web = Clip::with_peaks(clip.id, clip.data.clone(), clip.peaks.clone()).unwrap();
    assert!(web.swings.is_empty());
}

/// Local developer comparison. The input and scratch directory are explicit.
/// Only the aggregated measurements may leave the scratch directory.
#[test]
#[ignore]
fn measure_local_edit() {
    let path = PathBuf::from(env::var_os("SELECTA_DESKTOP_SHAPE_AUDIO").unwrap());
    let root = PathBuf::from(env::var_os("SELECTA_DESKTOP_SHAPE_SCRATCH").unwrap());
    let clip = decode(&scan(&path).unwrap()).unwrap();
    fs::write(root.join("bands.bin"), clip.peaks.as_flattened()).unwrap();
    fs::write(root.join("swings.bin"), clip.swings.as_flattened()).unwrap();
}
