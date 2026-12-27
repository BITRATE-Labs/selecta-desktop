//! Check actual processor use as well as the audible result. A unity
//! time stretch could sound identical while still doing all the FFT work.
use super::*;

fn source() -> Arc<Clip> {
    let pcm = (0..detail::CHUNK)
        .map(|i| {
            let x = (i as f32 * 0.1).sin() * 0.25;
            let hit = if i % 151 == 0 { 0.5 } else { 0. };
            [x + hit, -x + hit]
        })
        .collect();
    let clip = Clip::new(Id([77; 32]), pcm);
    // The prepared drum stem is deliberately distinct from the live split.
    let page = [0, 8, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0].repeat(detail::SAMPLES);
    clip.detail_publish(0, &page).unwrap();
    Arc::new(clip)
}

fn check_processor(mix: &Mixer, needed: bool) {
    let voice = &mix.voices[0];
    assert!(voice.active);
    // Only Bank::read advances a spectral head. Recording v2 advances
    // a grain offset instead. Check both so a fallback cannot go unnoticed.
    let legacy = mix.readers[0].legacy;
    assert_eq!(voice.spectral.is_some(), needed && !legacy);
    assert_eq!(voice.offset != 0, needed && legacy);
}

fn play(mix: &mut Mixer, pitch: f64, shift: i8, needed: bool) -> Vec<[u32; 2]> {
    mix.board.decks[0].pitch = pitch;
    mix.board.decks[0].key_shift = shift;
    let mut frames = vec![Output::default(); 1024];
    mix.render(&mut frames[..1]);
    check_processor(mix, needed);
    mix.render(&mut frames[1..]);
    check_processor(mix, needed);
    frames.iter().map(|f| f.a.map(f32::to_bits)).collect()
}

fn check_lock(clip: &Arc<Clip>, mask: u8, span: Option<detail::Span>, version: Option<u32>) {
    let mut mix = Mixer::default();
    if let Some(version) = version {
        mix.replay_version(version);
    }
    mix.clips[0] = Some(clip.clone());
    mix.board.decks[0] = Deck {
        id: clip.id,
        length: clip.frames(),
        playing: true,
        parts: mask,
        detail: span,
        pos: 10000.25,
        ..Deck::default()
    };
    let raw = play(&mut mix, 0., 0, false);
    assert!(
        raw.iter()
            .flatten()
            .any(|&x| f32::from_bits(x).abs() > 0.0001)
    );
    if span.is_some() {
        assert_eq!(raw[0], [0.125_f32.to_bits(); 2]);
    }
    mix.board.decks[0].pos = 10000.25;
    mix.board.decks[0].lock = true;
    assert_eq!(play(&mut mix, 0., 0, false), raw);
    play(&mut mix, 6., 0, true);
    play(&mut mix, 0., 0, false);
    play(&mut mix, 0., 2, true);
    play(&mut mix, 0., 0, false);
}

#[test]
fn key_lock_only_stretches_changed_speed_or_pitch_with_and_without_stems() {
    let clip = source();
    check_lock(&clip, parts::ALL, None, None);
    check_lock(&clip, parts::DRUMS, None, None);
    let studio = detail::Span { from: 0, until: 1 };
    check_lock(&clip, parts::DRUMS, Some(studio), None);
}

#[test]
fn older_recordings_also_bypass_key_lock_at_native_speed() {
    let clip = source();
    for version in [2, 3, 4] {
        check_lock(&clip, parts::ALL, None, Some(version));
    }
}
