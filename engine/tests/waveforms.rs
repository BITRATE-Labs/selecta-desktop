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

#[test]
fn partial_pages_preserve_the_position_of_each_outline_bin() {
    for frames in [1, PAGE * 13 + 101, PAGE * 1200 + 1] {
        for groups in [0, 1, 51, 8192] {
            let sample = |i: usize| [i as u8, (i >> 8) as u8, 48, 55];
            let room =
                Clip::paged(Id::default(), frames, (0..groups).map(sample).collect()).unwrap();
            let bins = frames.div_ceil(Clip::peak_stride(frames));
            let expected: Vec<_> = (0..bins)
                .map(|i| {
                    if groups == 0 {
                        [0; 4]
                    } else {
                        sample(i * groups / bins)
                    }
                })
                .collect();
            let picture = room.picture();
            assert_eq!(&*picture.peaks, expected);
            let mut bytes = expected.as_flattened().to_vec();
            bytes.extend(Clip::even_swings(&expected).as_flattened());
            bytes.push(0);
            assert!(room.wave() == bytes);
        }
    }
}

#[test]
#[ignore = "timing probe for release builds"]
fn measure_waveform_refresh() {
    use std::{hint::black_box, time::Instant};
    let frames = PAGE * 1200;
    let own = track(frames);
    let outline = own.peaks.iter().step_by(8).copied().collect();
    let remote = Clip::paged(own.id, frames, outline).unwrap();
    let measure = |stage: &str, n: usize, wave: &dyn Fn() -> Vec<u8>| {
        let bytes = wave().len();
        let mut samples = Vec::new();
        for _ in 0..n {
            let start = Instant::now();
            black_box(wave());
            samples.push(start.elapsed().as_nanos());
        }
        samples.sort_unstable();
        println!(
            "{stage}: {bytes} bytes, median {} ns, p95 {} ns",
            samples[n / 2],
            samples[95 * n / 100]
        );
    };
    measure("local", 120, &|| own.wave());
    measure("magnified", 24, &|| own.display_wave());
    measure("remote outline", 120, &|| remote.wave());
    for i in 0..600 {
        remote.publish(i, own.page(i).unwrap().into()).unwrap();
        remote.measure(i);
    }
    measure("remote half", 120, &|| remote.wave());
}

#[test]
fn a_waveform_sent_ahead_replaces_the_outline_part_by_part() {
    // Long enough for several parts, with bins that straddle pages.
    let frames = 120 * 64000 + 77;
    let whole = track(frames);
    let parts = Clip::wave_parts(frames);
    assert_eq!(parts, whole.peaks.len().div_ceil(8000));
    let room = Clip::paged(whole.id, frames, vec![[200, 90, 40, 20]; 512]).unwrap();
    assert!(whole.wave_part(parts).is_none() && room.wave_part(0).is_none());
    let at = |part: usize| part * 8000..((part + 1) * 8000).min(whole.peaks.len());
    for part in [parts / 2, 0] {
        room.publish_wave(part, &whole.wave_part(part).unwrap())
            .unwrap();
        let drawn = room.picture();
        assert_eq!(drawn.peaks[at(part)], whole.peaks[at(part)]);
        assert_eq!(drawn.swings[at(part)], whole.swings[at(part)]);
        assert!(!drawn.whole);
    }
    // Nothing changes where only the outline is known.
    assert_eq!(room.picture().peaks[at(1)][0], [200, 90, 40, 20]);
    let mut wave = room.wave();
    assert_eq!(wave.len() % 6, 1);
    // The sound itself still draws what has not come.
    let page = at(1).start * Clip::peak_stride(frames) / PAGE + 2;
    for i in page - 1..=page + 1 {
        room.publish(i, whole.page(i).unwrap().into()).unwrap();
    }
    room.measure(page);
    let bin = page * PAGE / Clip::peak_stride(frames) + 1;
    assert_eq!(room.picture().peaks[bin], whole.peaks[bin]);
    for part in 0..parts {
        room.publish_wave(part, &whole.wave_part(part).unwrap())
            .unwrap();
    }
    wave = room.wave();
    assert_eq!(wave, whole.wave());
    assert!(room.picture().whole && room.arriving());
    // The window goes on asking: an own copy has a finer trace.
    assert_eq!(room.display_wave(), [whole.wave(), vec![1]].concat());
    // A DJ who has it can pass it on.
    assert_eq!(room.wave_part(1), whole.wave_part(1));
    for (part, bytes) in [
        (0, vec![0; 7]),
        (parts, vec![]),
        (usize::MAX, vec![0; 48000]),
    ] {
        assert!(room.publish_wave(part, &bytes).is_err());
    }
    let own = Arc::new(track(frames));
    room.adopt(own.clone()).unwrap();
    assert!(room.display_wave() == own.display_wave());
    assert_eq!(Clip::wave_part_at(frames, 0), 0);
    assert_eq!(Clip::wave_part_at(frames, usize::MAX), parts - 1);
}
