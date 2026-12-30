use selecta_engine::{
    take::{Live, MasterSend},
    *,
};
use std::sync::{Arc, atomic::AtomicU64};

fn setup() -> (Live, Arc<Clip>, DropRequest) {
    let mut live = Live::default();
    let source = Arc::new(Clip::new(Id([44; 32]), vec![[0.25, 0.]; 144000]));
    let next = Arc::new(Clip::new(Id([45; 32]), vec![[0., 0.5]; 144000]));
    let d = &mut live.mix.board.decks[0];
    d.id = source.id;
    d.rev = 3;
    d.length = source.frames();
    d.pos = 2311.;
    d.playing = true;
    live.mix.phones.level = 1.;
    live.mix.phones.cue[0] = true;
    let request = DropRequest {
        token: 42,
        side: 0,
        rev: 3,
        reference: DropPoint {
            id: source.id,
            at: 48000.,
            bpm: 120.,
        },
        candidate: DropPoint {
            id: next.id,
            at: 60000.,
            bpm: 120.,
        },
        tempo: 120.,
        lead: 4.,
        gain: 1.,
        blend: 1.,
        offset: 0,
    };
    live.mix.clips[0] = Some(source);
    (live, next, request)
}

#[test]
fn worklet_and_native_auditions_match_across_small_render_blocks() {
    let (mut native, next, mut req) = setup();
    let (mut web, _, _) = setup();
    req.offset = 811;
    req.tempo = 124.;
    req.candidate.bpm = 127.;
    req.blend = 0.65;
    let first = req.reference_clip(&native.mix).unwrap();
    let second = Arc::new(Clip::new(
        next.id,
        (0..next.frames())
            .map(|n| [0., (n % 701) as f32 / 1402.])
            .collect(),
    ));
    native.drop_preview = Some(DropPreview::prepare(req, first.clone(), second.clone()).unwrap());
    web.drop_preview = Some(DropPreview::for_worklet(req, first, second).unwrap());
    let mut audible = false;
    for i in 0..8 {
        let mut a = [Output::default(); 128];
        let mut b = a;
        if i == 3 {
            for d in [&mut web, &mut native] {
                d.drop_preview.as_mut().unwrap().levels(0.8, 0.2).unwrap();
            }
        }
        native.render(&mut a);
        web.render(&mut b);
        assert_eq!(a.map(|x| x.phones), b.map(|x| x.phones));
        audible |= b.iter().any(|x| x.phones[0] > 0. && x.phones[1] > 0.);
    }
    assert!(audible);
}

#[test]
fn preview_is_exclusive_to_headphones_and_never_moves_a_live_deck() {
    let (mut live, next, req) = setup();
    let (mut control, _, _) = setup();
    let phones = live.mix.phones;
    let (tx, rx) = crossbeam_channel::bounded(2);
    live.master_send = Some(MasterSend::new(tx, Arc::new(AtomicU64::new(0))));
    let reference = req.reference_clip(&live.mix).unwrap();
    let preview = DropPreview::prepare(req, reference, next).unwrap();
    assert_eq!(preview.plan.lead, 48000);
    assert_eq!(preview.plan.reference_start, 0.);
    assert_eq!(preview.plan.candidate_start, 12000.);
    live.drop_preview = Some(preview);
    let mut out = [Output::default(); BLOCK];
    let mut regular = out;
    live.render(&mut out);
    control.render(&mut regular);
    assert_eq!(live.mix.board, control.mix.board);
    assert_eq!(live.mix.phones, phones);
    assert_eq!(rx.try_recv().unwrap(), regular.map(|f| f.master));
    assert!(
        out.iter()
            .zip(regular)
            .all(|(a, b)| a.master == b.master && a.booth == b.booth)
    );
    assert_eq!(out[400].phones[0], 0.);
    assert!(out[400].phones[1] > 0.1);
    live.drop_preview.as_mut().unwrap().levels(1., 0.).unwrap();
    live.render(&mut out);
    assert!(out[400].phones[0] > 0.05);
    assert!(out[400].phones[1].abs() < 0.001);
    live.mix.board.decks[0].rev += 1;
    live.render(&mut out);
    assert!(live.drop_preview.as_ref().unwrap().position().is_none());
    assert!(out.iter().all(|s| s.phones[1] == 0.));
}

#[test]
fn different_tempos_land_together_and_resume_without_changing_the_plan() {
    let (live, next, mut req) = setup();
    req.candidate.bpm = 150.;
    req.tempo = 135.;
    req.offset = 1200;
    let preview = DropPreview::prepare(req, req.reference_clip(&live.mix).unwrap(), next).unwrap();
    let plan = &preview.plan;
    assert_eq!(preview.position(), Some(1200));
    assert!((plan.reference_start + plan.lead as f64 * 135. / 120. - 48000.).abs() < 1e-6);
    assert!((plan.candidate_start + plan.lead as f64 * 135. / 150. - 60000.).abs() < 1e-6);
}

#[test]
fn bad_edits_or_invalid_controls_cannot_arm_preview() {
    let (live, next, req) = setup();
    assert!(
        DropRequest { rev: 1, ..req }
            .reference_clip(&live.mix)
            .is_err()
    );
    for bad in [
        DropRequest { tempo: 0., ..req },
        DropRequest {
            offset: u32::MAX,
            ..req
        },
        DropRequest {
            gain: f32::NAN,
            ..req
        },
        DropRequest { blend: 1.1, ..req },
        DropRequest { lead: -1., ..req },
    ] {
        assert!(
            DropPreview::prepare(bad, req.reference_clip(&live.mix).unwrap(), next.clone())
                .is_err()
        );
    }
}

#[test]
fn drop_preview_never_enters_the_recorded_master() {
    let (mut live, next, req) = setup();
    let (mut control, _, _) = setup();
    let path = std::env::temp_dir().join(format!(
        "selecta-preview-test-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    live.recorder =
        Some(take::Recorder::start(path.clone(), false, true, Actor::Solo, &live.mix).unwrap());
    live.drop_preview =
        Some(DropPreview::prepare(req, req.reference_clip(&live.mix).unwrap(), next).unwrap());
    let mut actual = [Output::default(); BLOCK];
    let mut expected = actual;
    live.render(&mut actual);
    control.render(&mut expected);
    assert!(actual.iter().any(|s| s.phones[1] > 0.1));
    live.recorder.take().unwrap().close().unwrap();
    let wav: Vec<f32> = hound::WavReader::open(path.join("master.wav"))
        .unwrap()
        .samples()
        .map(Result::unwrap)
        .collect();
    assert_eq!(
        wav,
        expected.iter().flat_map(|f| f.master).collect::<Vec<_>>()
    );
    std::fs::remove_dir_all(path).unwrap();
}

#[test]
fn preview_gain_tracks_the_headphone_eq_and_stop_restores_cue() {
    let (mut live, next, req) = setup();
    live.mix.phones.eq.low = -12.;
    let mut preview =
        DropPreview::prepare(req, req.reference_clip(&live.mix).unwrap(), next).unwrap();
    assert!(preview.levels(1., f32::INFINITY).is_err());
    live.drop_preview = Some(preview);
    let mut out = [Output::default(); BLOCK];
    live.render(&mut out);
    assert!(out[460].phones[1].abs() < 0.2);
    live.drop_preview.as_mut().unwrap().levels(0., 1.).unwrap();
    live.render(&mut out);
    assert!(out[460].phones[1].abs() < 0.02);
    let p = live.drop_preview.as_mut().unwrap();
    p.stop();
    p.heartbeat();
    assert_eq!(p.position(), None);
    live.render(&mut out);
    assert!(out.iter().any(|f| f.phones[0].abs() > 0.01));
    assert!(out.iter().all(|f| f.phones[1] == 0.));
}
