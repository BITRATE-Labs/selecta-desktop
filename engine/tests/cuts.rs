use selecta_engine::{
    take::{Audition, CuePreview, History, Live, MasterSend, Player, Recorder, RoomClock},
    *,
};
use std::sync::Arc;

fn source() -> (Arc<Clip>, SampleCut) {
    let id = Id([42; 32]);
    let clip = Arc::new(Clip::new(
        id,
        (0..120_000).map(|i| [i as f32 / 300000., -0.3]).collect(),
    ));
    (
        clip,
        SampleCut {
            source: id,
            start: 12345,
            end: 100_003,
        },
    )
}
fn hit(m: &mut Mixer, slot: usize, cut: Option<SampleCut>, at: u64) -> anyhow::Result<()> {
    let (prev, seq, mut board, clips) = m.forecast();
    let mut change = Change::new(0, Op::Sample, slot as f64);
    change.cut = cut;
    board.advance(at - prev);
    board.apply(Actor::Solo, change)?;
    m.queue(Prepared {
        event: Event {
            at,
            seq: seq + 1,
            who: Actor::Solo,
            change,
            board,
        },
        clips,
    })
}
#[test]
fn sample_bounds_identity_and_generated_compatibility() {
    let (clip, cut) = source();
    for (a, b) in [(5, 4), (4, 4), (1, 120001), (0, SampleCut::LIMIT + 1)] {
        assert!(
            SampleCut {
                start: a,
                end: b,
                ..cut
            }
            .extract(&clip)
            .is_err()
        );
    }
    assert!(
        SampleCut {
            source: Id([43; 32]),
            ..cut
        }
        .check(&clip)
        .is_err()
    );
    let short = cut.extract(&clip).unwrap();
    assert_eq!(short.data, clip.data[12345..100003]);
    assert_ne!(
        cut.id(),
        SampleCut {
            start: 12346,
            ..cut
        }
        .id()
    );
    let old = serde_json::to_value(Sampler::default()).unwrap();
    assert!(old.get("cuts").is_none());
    assert!(serde_json::from_value::<Sampler>(old).unwrap().valid());
}

#[test]
fn a_recording_with_a_pad_hit_but_no_cut_reopens_silently() -> anyhow::Result<()> {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos();
    let folder = std::env::temp_dir().join(format!("selecta-old-hit-{nonce}"));
    let mut live = Live::default();
    live.recorder = Some(Recorder::start(
        folder.clone(),
        true,
        false,
        Actor::Solo,
        &live.mix,
    )?);
    hit(&mut live.mix, 9, None, 12)?;
    let mut out = vec![Output::default(); 4096];
    live.render(&mut out);
    assert_eq!(live.mix.board.sampler.mask, 1 << 8);
    assert!(live.mix.board.sampler.valid());
    live.recorder.take().unwrap().close()?;
    let history = Arc::new(History::open(&folder)?);
    assert!(history.events.iter().any(|e| e.change.op == Op::Sample
        && e.change.cut.is_none()
        && e.board.sampler.mask == 1 << 8));
    let mut replay = Player::new(history, Default::default());
    replay.playing = true;
    replay.render(&mut out);
    assert!(
        out.iter()
            .all(|f| f.master == [0.; 2] && f.sampler == [0.; 2])
    );
    std::fs::remove_dir_all(folder)?;
    Ok(())
}

#[test]
fn custom_pad_exact_attack_tail_retrigger_and_stop() {
    let (clip, cut) = source();
    let mut live = Live::default();
    let mix = &mut live.mix;
    mix.board.master = 1.;
    mix.board.sampler.level = 1.;
    assert!(hit(mix, 16, Some(cut), 0).is_err());
    let mut silent = [Output::default(); 33];
    live.render(&mut silent);
    assert!(silent.iter().all(|o| o.master == [0.; 2]));
    live.mix.prepare_sample(cut, clip.clone()).unwrap();
    let n = cut.frames() as usize;
    hit(&mut live.mix, 16, Some(cut), 34).unwrap();
    hit(&mut live.mix, 16, Some(cut), 411).unwrap();
    hit(&mut live.mix, 0, None, 411 + n as u64 + 2).unwrap();
    live.mix.keep_samples(&[]);
    let mut frames = vec![Output::default(); n + 400];
    live.render(&mut frames);
    assert_eq!(frames[0].master, [0.; 2]);
    for i in 1..378 {
        assert_eq!(frames[i].master, clip.data[12344 + i])
    }
    let actual: Vec<_> = frames[378..378 + n].iter().map(|o| o.master).collect();
    assert_eq!(actual, clip.data[12345..100003]);
    assert!(frames[378 + n..].iter().all(|o| o.master == [0.; 2]));
    assert!(live.mix.board.sampler.valid() && live.mix.board.sampler.mask == 0);
}
fn strike_during_preview(live: &mut Live, clip: Arc<Clip>, cut: SampleCut) {
    live.mix.board.master = 1.;
    live.mix.board.sampler.level = 1.;
    live.mix.prepare_sample(cut, clip.clone()).unwrap();
    let now = live.mix.frame;
    hit(&mut live.mix, 1, Some(cut), now).unwrap();
    let mut out = [Output::default(); 37];
    live.render(&mut out);
    assert!(live.audition.as_ref().unwrap().position().is_none());
    assert_eq!(out[0].master, clip.data[cut.start as usize]);
}

#[test]
fn headphone_preview_is_independent_and_stereo_preview_yields_to_play() {
    let (clip, cut) = source();
    let mut live = Live::default();
    live.mix.phones.level = 1.;
    live.audition = Some(Audition::new(clip.clone(), cut, true).unwrap());
    let mut out = [Output::default(); 37];
    live.render(&mut out);
    assert!(
        out.iter()
            .all(|o| o.master == [0.; 2] && o.phones[1] < -0.1)
    );
    assert_eq!(live.mix.levels.master, 0.);
    live.audition = Some(Audition::new(clip.clone(), cut, false).unwrap());
    live.render(&mut out);
    assert!(out.iter().all(|o| o.master[1] < 0.));
    strike_during_preview(&mut live, clip, cut);
}

#[test]
fn auditioning_a_library_file_stays_local_and_respects_transport_and_output() {
    let (clip, cut) = source();
    assert!(Audition::file(clip.clone(), 0, 123, true).is_err());
    assert!(Audition::file(clip.clone(), 7, 120000, true).is_err());
    let mut live = Live::default();
    live.mix.phones.level = 1.;
    live.audition = Some(Audition::file(clip.clone(), 77, 119488, true).unwrap());
    let mut out = [Output::default(); 600];
    assert_eq!(live.audition.as_ref().unwrap().file_ticket(), Some(77));
    assert_eq!(live.audition.as_ref().unwrap().cue_token(), None);
    live.stop_cue_preview(77);
    live.render(&mut out);
    assert!(out.iter().all(|x| x.master == [0.; 2]));
    assert!(out[256].phones[1] < -0.1);
    assert_eq!(out[0].phones, [0.; 2]);
    assert!(out[511..].iter().all(|x| x.phones == [0.; 2]));
    assert!(live.audition.as_ref().unwrap().position().is_none());
    assert_eq!(live.mix.seq, 0);
    assert!(live.mix.board.decks.iter().all(|d| d.id == Id::default()));
    live.audition = Some(Audition::file(clip.clone(), 78, 100, false).unwrap());
    live.render(&mut out);
    assert!(out[256].master[1] < -0.1);
    strike_during_preview(&mut live, clip, cut);
}

#[test]
fn listening_to_a_candidate_stops_at_twelve_seconds() {
    let clip = Arc::new(Clip::new(
        Id([82; 32]),
        vec![[0.3, 0.1]; RATE as usize * 14],
    ));
    let mut live = Live::default();
    live.audition = Some(Audition::file(clip, 1, RATE, true).unwrap());
    let mut samples = [Output::default(); 480];
    for _ in 0..1199 {
        live.render(&mut samples);
    }
    assert_eq!(
        live.audition.as_ref().unwrap().position(),
        Some(RATE * 13 - 480)
    );
    live.render(&mut samples);
    assert!(live.audition.as_ref().unwrap().position().is_none());
}

#[test]
fn library_cue_preview_uses_the_selected_file_and_keeps_the_mix_private() {
    let (clip, _) = source();
    let mut live = Live::default();
    live.mix.phones.level = 1.;
    let p = CuePreview {
        side: 0,
        id: clip.id,
        rev: 0,
        at: 30,
        from_cursor: true,
        bpm: 120.,
        token: 8,
        separate: true,
    };
    assert!(live.listen_to_cue(p).is_err());
    for invalid in [
        CuePreview {
            id: Id([99; 32]),
            ..p
        },
        CuePreview {
            at: clip.data.len() as u32,
            ..p
        },
        CuePreview { token: 0, ..p },
    ] {
        assert!(live.listen_to_library_cue(invalid, clip.clone()).is_err());
    }
    live.listen_to_library_cue(p, clip.clone()).unwrap();
    let mut out = [Output::default(); 512];
    live.render(&mut out);
    assert!(out.iter().all(|f| f.master == [0.; 2]));
    assert!(out[300].phones[1] < 0.);
    assert_eq!(live.stop_cue_preview(7), None);
    assert_eq!(live.stop_cue_preview(8), Some(542));
    assert!(live.mix.board.decks.iter().all(|d| !d.ready()));
    live.mix.board.decks[1].playing = true;
    assert!(
        live.listen_to_library_cue(
            CuePreview {
                separate: false,
                ..p
            },
            clip
        )
        .is_err()
    );
}

#[test]
fn auto_cue_preview_stays_private_and_expires_with_its_deck() {
    let (clip, _) = source();
    let mut live = Live::default();
    live.mix.phones.level = 1.;
    live.mix.clips[2] = Some(clip.clone());
    let deck = &mut live.mix.board.decks[2];
    deck.id = clip.id;
    deck.length = clip.data.len();
    deck.rev = 17;
    deck.pos = 100.;
    let p = CuePreview {
        side: 2,
        id: clip.id,
        rev: 17,
        at: 96_240,
        from_cursor: false,
        bpm: 120.,
        token: 1,
        separate: true,
    };
    for wrong in [
        CuePreview { rev: 16, ..p },
        CuePreview {
            id: Id([9; 32]),
            ..p
        },
        CuePreview { at: 120000, ..p },
        CuePreview { side: 4, ..p },
        CuePreview { bpm: 0., ..p },
    ] {
        assert!(live.listen_to_cue(wrong).is_err());
        assert!(live.audition.is_none());
    }
    let cursor = CuePreview {
        from_cursor: true,
        ..p
    };
    live.listen_to_cue(cursor).unwrap();
    assert_eq!(live.audition.as_ref().unwrap().position(), Some(p.at));
    let mut block = [Output::default(); 512];
    live.render(&mut block);
    assert!(block.iter().all(|frame| frame.master == [0.; 2]));
    assert_eq!(live.stop_cue_preview(999), None);
    let paused = live.stop_cue_preview(p.token).unwrap();
    assert_eq!(paused, p.at + 512);
    live.listen_to_cue(CuePreview {
        at: paused,
        ..cursor
    })
    .unwrap();
    assert_eq!(live.stop_cue_preview(p.token), Some(paused));
    assert_eq!(live.mix.board.decks[2].pos, 100.);
    live.listen_to_cue(p).unwrap();
    let a = live.audition.as_ref().unwrap();
    assert_eq!(a.position(), Some(240));
    assert_eq!(a.cue_token(), Some(1));
    let mut out = [Output::default(); 512];
    live.render(&mut out);
    assert_eq!(out[0].phones, [0.; 2]);
    assert!(out.iter().all(|frame| frame.master == [0.; 2]));
    assert!(out[300].phones[1] < -0.1);
    assert_eq!(live.mix.board.decks[2].pos, 100.);
    assert_eq!(live.mix.board.decks[2].starts, 0);
    live.listen_to_cue(CuePreview { token: 2, ..p }).unwrap();
    live.stop_cue_preview(1);
    assert_eq!(live.audition.as_ref().unwrap().cue_token(), Some(2));
    live.mix.board.decks[2].rev += 1;
    live.render(&mut out);
    assert!(
        out.iter()
            .all(|f| f.master == [0.; 2] && f.phones == [0.; 2])
    );
    assert!(live.audition.as_ref().unwrap().position().is_none());
    live.stop_cue_preview(2);
    assert!(live.audition.is_none());

    let stereo = CuePreview {
        separate: false,
        rev: 18,
        at: 30,
        ..p
    };
    live.listen_to_cue(stereo).unwrap();
    live.render(&mut out);
    assert!(out[300].master[1] < 0.);
    // A recording left open between plays neither blocks nor hears a preview.
    let folder = std::env::temp_dir().join(format!("selecta-preview-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    live.recorder =
        Some(Recorder::start(folder.clone(), true, true, Actor::Solo, &live.mix).unwrap());
    live.listen_to_cue(stereo).unwrap();
    live.render(&mut out);
    assert!(out[300].master[1] < 0.);
    live.recorder.take().unwrap().close().unwrap();
    let wav = std::fs::read(folder.join("master.wav")).unwrap();
    let data = wav.windows(4).position(|w| w == b"data").unwrap() + 8;
    assert!(wav.len() > data && wav[data..].iter().all(|b| *b == 0));
    std::fs::remove_dir_all(folder).unwrap();
    live.mix.board.decks[2].playing = true;
    live.mix.board.decks[2].fader = 0.;
    assert!(live.listen_to_cue(stereo).is_err());
    live.render(&mut out);
    assert!(live.audition.as_ref().unwrap().position().is_none());
    assert!(out.iter().all(|f| f.master == [0.; 2]));
}

/// Everybody in a room keeps hearing the mix alone. A deck that starts, also
/// from another DJ, ends a preview on the main output.
#[test]
fn a_silent_room_leaves_the_main_output_to_a_preview() {
    let (clip, cut) = source();
    let mut live = Live::default();
    let mut clock = RoomClock::waiting();
    clock.start(u64::MAX / 2, 0);
    live.clock = Some(clock);
    let (tx, sent) = crossbeam_channel::bounded(64);
    live.master_send = Some(MasterSend::new(tx, Default::default()));
    let cue = CuePreview {
        side: 0,
        id: clip.id,
        rev: 0,
        at: 30,
        from_cursor: true,
        bpm: 120.,
        token: 1,
        separate: false,
    };
    let mut out = [Output::default(); 512];
    for sample in [false, true] {
        live.mix.board.decks[1].playing = false;
        if sample {
            live.audition = Some(Audition::new(clip.clone(), cut, false).unwrap());
        } else {
            live.listen_to_library_cue(cue, clip.clone()).unwrap();
        }
        live.render(&mut out);
        assert!(out[300].master[1] < 0., "{sample}");
        live.mix.board.decks[1].playing = true;
        assert!(live.listen_to_library_cue(cue, clip.clone()).is_err());
        live.render(&mut out);
        assert!(out.iter().all(|f| f.master == [0.; 2]), "{sample}");
        assert!(live.audition.as_ref().unwrap().position().is_none());
    }
    assert!(sent.try_iter().flatten().all(|f| f == [0.; 2]));
}
