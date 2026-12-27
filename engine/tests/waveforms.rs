use selecta_engine::{Clip, Id, PAGE, detail::WaveRegion};
use std::sync::Arc;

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
}

/// Noise with a kick, so that every band and every bin differs.
fn track(frames: usize) -> Clip {
    let mut seed = 1u32;
    let data = (0..frames)
        .map(|n| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let hiss = (seed >> 8) as f32 / 16777216. - 0.5;
            let beat = n % 16552;
            let kick = (beat as f32 * 0.0072).sin() * (-(beat as f32) / 3000.).exp();
            [0.7 * kick + 0.2 * hiss, 0.7 * kick - 0.1 * hiss]
        })
        .collect();
    Clip::new(Id([9; 32]), data)
}

#[test]
fn a_room_track_looks_like_the_file_once_its_sound_is_here() {
    // Bins that line up with pages, bins that do not, and a last page that is
    // shorter than one bin.
    for frames in [PAGE * 9 + 777, PAGE * 800 + 5, PAGE * 11] {
        let own = track(frames);
        let outline = vec![[200, 90, 80, 70]; 50];
        let room = Clip::paged(own.id, frames, outline).unwrap();
        let bins = own.peaks.len();
        let stride = Clip::peak_stride(frames);
        let start = room.wave();
        assert_eq!(start.len(), 6 * bins + 1);
        assert_eq!(
            start[4 * bins - 4..4 * bins + 2],
            [200, 90, 80, 70, 227, 29]
        );

        // The middle arrives first, then the rest from the end.
        let last = frames.div_ceil(PAGE) - 1;
        let (from, until) = (last / 2 - 1, last / 2 + 2);
        let order = (from..until).chain((0..from).chain(until..=last).rev());
        for (n, i) in order.enumerate() {
            room.publish(i, own.page(i).unwrap().into()).unwrap();
            room.measure(i);
            if n == 2 {
                let now = room.picture();
                let here = ((from + 1) * PAGE).div_ceil(stride)..(until - 1) * PAGE / stride;
                assert!(!now.whole && !here.is_empty());
                assert_eq!(now.peaks[here.clone()], own.peaks[here.clone()]);
                assert_eq!(now.swings[here.clone()], own.swings[here.clone()]);
                assert_eq!(now.peaks[0], [200, 90, 80, 70]);
                assert_eq!(now.peaks[bins - 1], [200, 90, 80, 70]);
            }
        }
        assert!(room.wave() == own.wave(), "{frames} frames");
        assert_eq!(room.misses(), 0);
        // Stems are measured alike on both sides.
        let stem = WaveRegion {
            id: own.id,
            mask: 1,
            detail: None,
            offset: 40,
            count: 60,
            gain: [1.; 3],
        };
        assert!(stem.measure(&room).unwrap() == stem.measure(&own).unwrap());
    }
}

#[test]
fn a_room_track_played_from_the_own_copy_needs_no_pages() {
    let own = Arc::new(track(PAGE * 3));
    let room = Clip::paged(own.id, own.frames(), vec![]).unwrap();
    room.adopt(own.clone()).unwrap();
    assert!(room.wave() == own.wave());
}

#[test]
fn a_whole_picture_sent_first_stays_while_the_sound_arrives() {
    let own = track(PAGE * 3);
    let mut sent = Clip::paged(own.id, own.frames(), own.peaks.clone()).unwrap();
    sent.swings = own.swings.clone();
    assert!(sent.wave() == own.wave());
}
