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

/// Local developer comparison. The input and scratch directory are explicit.
/// Only the aggregated measurements may leave the scratch directory.
#[test]
#[ignore]
fn measure_local_edit() {
    let path = PathBuf::from(env::var_os("SELECTA_DESKTOP_SHAPE_AUDIO").unwrap());
    let root = PathBuf::from(env::var_os("SELECTA_DESKTOP_SHAPE_SCRATCH").unwrap());
    let clip = decode(&scan(&path).unwrap()).unwrap();
    fs::write(root.join("bands.bin"), clip.peaks.as_flattened()).unwrap();
}
