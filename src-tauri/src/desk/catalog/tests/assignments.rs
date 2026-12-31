//! Simulated controllers, local profiles and a real desk/audio command queue.
use super::*;
use std::time::{Duration, Instant};

fn eight() -> Result<Arc<Desk>> {
    let desk = flx_decks(480_000)?;
    let live = desk.mode.lock().session()?.live.clone();
    {
        let mut l = live.lock();
        for i in 4..DECKS {
            l.mix.clips[i] = l.mix.clips[0].clone();
            l.mix.board.decks[i] = l.mix.board.decks[0];
        }
    }
    Ok(desk)
}

#[test]
fn a_loaded_track_follows_only_its_assigned_side_and_respects_a_manual_change() -> Result<()> {
    let desk = assigned_flx4(&[8, 2, 6], &[5, 3, 6])?;
    let follow = |side, from, deck| {
        desk.dispatch(
            json!({"cmd":"midi_decks","action":"follow","side":side,"from":from,"deck":deck}),
        )
    };
    assert_eq!(
        desk.snapshot(false)["midi_layout"]["left"],
        json!([8, 2, 6])
    );
    follow(0, 8, 2)?;
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([1, 4]));
    follow(0, 8, 8)?;
    follow(1, 5, 6)?;
    follow(1, 5, 8)?;
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([1, 4]));
    desk.midi
        .test_message(&desk, "lab-alt", vec![[0x90, 11, 127]])?;
    let b = wait_for_midi(&desk, 1);
    assert!(b.decks[1].playing && !b.decks[7].playing);
    next(&desk, 1)?;
    follow(1, 5, 5)?;
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([1, 2]));
    Ok(())
}

#[test]
fn az_channel_travel_reaches_the_mixer_without_reversing_master_or_cross() -> Result<()> {
    let desk = eight()?;
    connect(&desk, "XDJ-AZ")?;
    desk.dispatch(json!({"cmd":"midi_pickup","mode":"instant","overrides":{}}))?;
    let mut moves = 0;
    for level in [16, 100, 127, 0] {
        let expected = f32::from(level) / 127.;
        for cc in [17, 18, 19, 20, 24, 11] {
            desk.midi
                .test_message(&desk, "lab-alt", vec![[0xb4, cc, level]])?;
            moves += 1;
            let board = wait_for_midi(&desk, moves);
            let (actual, target) = match cc {
                24 => (board.master, expected * 1.5),
                11 => (
                    board.cross,
                    crate::midi::bipolar(f64::from(level) / 127.) as f32,
                ),
                _ => (board.decks[usize::from(cc - 17)].fader, expected),
            };
            assert!(
                (actual - target).abs() < 1e-5,
                "CC {cc} at {level}: {actual} instead of {target}"
            );
        }
    }
    Ok(())
}

#[test]
fn az_hardware_can_switch_from_jump_to_hot_cues_and_back_on_both_layers() -> Result<()> {
    let desk = eight()?;
    connect(&desk, "XDJ-AZ")?;
    for i in 0..4 {
        for (n, expected) in [(37, "jump"), (34, "hot"), (37, "jump"), (34, "hot")] {
            desk.midi
                .test_message(&desk, "lab-alt", vec![[0x90 + i as u8, n, 127]])?;
            assert_eq!(desk.snapshot(false)["pads"]["banks"][i], expected);
        }
    }
    Ok(())
}
pub(super) fn connect(desk: &Arc<Desk>, model: &str) -> Result<Value> {
    let ports = desk.dispatch(json!({"cmd":"midi_ports"}))?;
    desk.dispatch(json!({"cmd":"midi_patch","patch":{
        "model":model,"input":ports["inputs"][1],"output":ports["outputs"][0]
    }}))?;
    Ok(desk.midi.report()["device"].clone())
}
fn assign(desk: &Arc<Desk>, left: &[u8], right: &[u8]) -> Result<Value> {
    desk.dispatch(json!({"cmd":"midi_decks","action":"assign","device":desk.midi.report()["device"],"layout":{"left":left,"right":right}}))
}
fn next(desk: &Arc<Desk>, side: usize) -> Result<Value> {
    desk.dispatch(json!({"cmd":"midi_decks","action":"next","side":side}))
}

fn assigned_flx4(left: &[u8], right: &[u8]) -> Result<Arc<Desk>> {
    let desk = eight()?;
    connect(&desk, "FLX4")?;
    assign(&desk, left, right)?;
    Ok(desk)
}

#[test]
fn four_printed_channels_keep_their_transport_mixer_and_lights_across_layer_changes() -> Result<()>
{
    for model in ["FLX6", "FLX10"] {
        let desk = eight()?;
        connect(&desk, model)?;
        let send = |msg| desk.midi.test_message(&desk, "lab-alt", vec![msg]);
        send([0x92, 60, 127])?;
        let slots = assign(&desk, &[5, 1], &[8, 4])?;
        assert_eq!(slots["slots"], json!([4, 7, 0, 3]));
        let mut count = 0;
        let live = desk.mode.lock().session()?.live.clone();
        for (p, deck) in [4, 7, 0, 3].into_iter().enumerate() {
            let note = 0x90 + p as u8;
            send([note, 60, 127])?;
            send([note, 11, 127])?;
            count += 1;
            let b = wait_for_midi(&desk, count);
            assert!(b.decks[deck].playing);
            let lights = desk.midi.test_packets(desk.feedback_panel());
            assert!(lights.contains(&[note, 11, 127]));
            live.lock().mix.board.decks[deck].fader = 0.5;
            // Channel 4 kept its original assignment and is already live.
            if p != 3 {
                send([0xb0 + p as u8, 19, 10])?;
                send([0xb0 + p as u8, 51, 0])?;
            }
            send([0xb0 + p as u8, 19, 83])?;
            send([0xb0 + p as u8, 51, 0])?;
            count += 1;
            assert!(wait_for_midi(&desk, count).decks[deck].fader > 0.6);
        }
    }
    Ok(())
}

#[test]
fn reversed_sides_route_transport_load_feedback_and_fader_pickup() -> Result<()> {
    let desk = eight()?;
    connect(&desk, "FLX4")?;
    let send = |msg| desk.midi.test_message(&desk, "lab-alt", vec![msg]);
    let r = assign(&desk, &[4, 8], &[3, 7])?;
    assert_eq!(r["slots"], json!([3, 2, 7, 6]));
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([3, 2]));
    send([0x90, 11, 127])?;
    send([0x90, 11, 0])?;
    let b = wait_for_midi(&desk, 1);
    assert!(b.decks[3].playing && !b.decks[0].playing);
    send([0x96, 0x47, 127])?;
    let nav = desk.midi.drain(true);
    assert_eq!(nav.len(), 1);
    assert_eq!(nav[0].side, 2);
    let lights = desk.midi.test_packets(desk.feedback_panel());
    assert!(lights.contains(&[0x90, 11, 127]));
    assert!(lights.contains(&[0x91, 11, 0]));
    let live = desk.mode.lock().session()?.live.clone();
    live.lock().mix.board.decks[7].fader = 0.5;
    send([0xb0, 19, 127])?;
    next(&desk, 0)?;
    send([0xb0, 51, 0])?;
    assert!(desk.snapshot(false)["midi_positions"]["h.fader"].is_null());
    let fader = |v| {
        send([0xb0, 19, v])?;
        send([0xb0, 51, 0])
    };
    fader(10)?;
    fader(11)?;
    assert_eq!(live.lock().mix.board.decks[7].fader, 0.5);
    let snap = desk.snapshot(false);
    assert_eq!(snap["midi_positions"]["h.fader"]["waiting"], true);
    assert_eq!(snap["midi_sides"], json!([7, 2]));
    fader(80)?;
    assert!(wait_for_midi(&desk, 2).decks[7].fader > 0.6);
    let lights = desk.midi.test_packets(desk.feedback_panel());
    assert!(lights.contains(&[0x90, 11, 0]));
    Ok(())
}

#[test]
fn switching_while_touching_a_platter_or_cue_releases_only_the_old_side() -> Result<()> {
    let desk = assigned_flx4(&[3, 5], &[4, 6])?;
    let send = |msg| desk.midi.test_message(&desk, "lab-alt", vec![msg]);
    send([0x90, 12, 127])?;
    send([0x91, 54, 127])?;
    let b = wait_for_midi(&desk, 2);
    assert!(b.decks[2].holding && b.decks[3].jog.touch);
    next(&desk, 0)?;
    let b = wait_for_midi(&desk, 3);
    assert!(!b.decks[2].holding && b.decks[3].jog.touch);
    send([0x90, 12, 90])?;
    send([0x90, 12, 0])?;
    next(&desk, 1)?;
    assert!(!wait_for_midi(&desk, 4).decks[3].jog.touch);
    send([0xb1, 0x22, 60])?;
    send([0x91, 54, 0])?;
    send([0x90, 12, 127])?;
    let b = wait_for_midi(&desk, 5);
    assert!(b.decks[4].holding && !b.decks[5].jog.touch);
    send([0x90, 12, 0])?;
    assert!(!wait_for_midi(&desk, 6).decks[4].holding);
    Ok(())
}

#[test]
fn layer_key_and_matching_indicator_move_once_and_special_fx_stay_global() -> Result<()> {
    let desk = eight()?;
    let send = |msg| desk.midi.test_message(&desk, "lab-flx", vec![msg]);
    assign(&desk, &[8, 5, 3], &[6, 7])?;
    for msg in [
        [0x92, 114, 127],
        [0x90, 60, 0],
        [0x92, 60, 127],
        [0x92, 60, 127],
        [0x92, 114, 0],
    ] {
        send(msg)?;
    }
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([4, 5]));
    send([0x92, 11, 127])?;
    assert!(wait_for_midi(&desk, 1).decks[4].playing);
    send([0x94, 18, 127])?;
    assert_eq!(wait_for_midi(&desk, 2).beat_fx.target, 4);
    send([0x94, 20, 127])?;
    assert_eq!(wait_for_midi(&desk, 3).beat_fx.target, DECKS);
    send([0x94, 22, 127])?;
    assert_eq!(wait_for_midi(&desk, 4).beat_fx.target, SAMPLER);
    send([0x90, 60, 127])?;
    send([0x92, 60, 0])?;
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([2, 5]));
    Ok(())
}

#[test]
fn saved_orders_follow_the_model_and_port_and_a_stale_edit_cannot_overwrite_them() -> Result<()> {
    let desk = eight()?;
    let ten = desk.midi.report()["device"].clone();
    assign(&desk, &[7, 1], &[8, 2])?;
    let four = connect(&desk, "FLX4")?;
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([0, 1]));
    assign(&desk, &[4, 8], &[3, 7])?;
    next(&desk, 1)?;
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([3, 6]));
    desk.midi.test_replug();
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([3, 2]));
    assert!(assign(&desk, &[1, 1], &[2]).is_err());
    assert!(assign(&desk, &[9], &[2]).is_err());
    assert!(
        desk.dispatch(json!({"cmd":"midi_decks","action":"reset","device":ten}))
            .is_err()
    );
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([3, 2]));
    desk.dispatch(json!({"cmd":"midi_decks","action":"reset","device":four}))?;
    desk.midi.test_replug();
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([0, 1]));
    desk.dispatch(json!({"cmd":"midi_patch","patch":{}}))?;
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([6, 7]));
    Ok(())
}

fn learn_buttons(desk: &Arc<Desk>) -> Result<()> {
    let send = |n, v| {
        desk.midi
            .test_message(desk, "lab-spare", vec![[0x9f, n, v]])
    };
    for (n, target) in [
        (41, "mix.nextleft"),
        (42, "left.play"),
        (43, "d.play"),
        (44, "mix.selectleft8"),
        (45, "mix.selectright7"),
        (46, "mix.selectleft4"),
        (47, "mix.nextright"),
    ] {
        let open = desk.midi.binding(desk, &json!({"action":"open"}))?;
        let chosen = desk.midi.binding(
            desk,
            &json!({"action":"select","target":target,"ticket":open["session"]["ticket"]}),
        )?;
        send(n, 127)?;
        send(n, 0)?;
        desk.midi.binding(
            desk,
            &json!({"action":"assign","ticket":chosen["session"]["ticket"]}),
        )?;
        desk.midi.binding(desk, &json!({"action":"close"}))?;
    }
    Ok(())
}

#[test]
fn separate_buttons_select_a_specific_deck_on_either_side() -> Result<()> {
    let desk = assigned_flx4(&[4, 8, 2], &[3, 7])?;
    learn_buttons(&desk)?;
    for (note, decks) in [
        (44, [7, 2]),
        (44, [7, 2]),
        (45, [7, 6]),
        (46, [3, 6]),
        (47, [3, 2]),
        (41, [7, 2]),
    ] {
        desk.midi
            .test_message(&desk, "lab-spare", vec![[0x9f, note, 127], [0x8f, note, 0]])?;
        assert_eq!(desk.snapshot(false)["midi_sides"], json!(decks));
    }
    Ok(())
}

#[test]
fn learned_side_and_numbered_actions_survive_a_cycle_and_a_held_button_advances_once() -> Result<()>
{
    let desk = assigned_flx4(&[4, 8, 2], &[3, 7])?;
    learn_buttons(&desk)?;
    let send = |n, v| {
        desk.midi
            .test_message(&desk, "lab-spare", vec![[0x9f, n, v]])
    };
    send(41, 127)?;
    send(41, 127)?;
    send(41, 0)?;
    assert_eq!(desk.snapshot(false)["midi_sides"], json!([7, 2]));
    send(42, 127)?;
    send(42, 0)?;
    assert!(wait_for_midi(&desk, 1).decks[7].playing);
    send(43, 127)?;
    let b = wait_for_midi(&desk, 2);
    assert!(b.decks[3].playing && b.decks[7].playing && !b.decks[0].playing);
    Ok(())
}

#[test]
fn a_new_session_takes_over_where_the_controller_stands_only_while_it_is_silent() -> Result<()> {
    let desk = eight()?;
    let answer = || {
        // Crossfader hard left, deck 1 through. The controller sends this
        // when it is asked, without anybody touching it.
        desk.midi.test_replug();
        desk.midi.test_message(
            &desk,
            "lab-flx",
            vec![[0xb6, 31, 0], [0xb6, 63, 0], [0x90, 29, 127]],
        )
    };
    let until = |what: &str, done: &dyn Fn() -> bool| {
        let end = Instant::now() + Duration::from_secs(10);
        while !done() {
            assert!(Instant::now() < end, "{what}");
            thread::sleep(Duration::from_millis(5));
        }
    };
    let cross = || desk.snapshot(false)["view"]["board"]["cross"].as_f64();
    answer()?;
    until("the practice desk follows", &|| cross() == Some(-1.));
    assert!(!desk.midi.ask_again(&desk), "Nothing new to read");

    // Every way into and out of a room starts a session like this one.
    desk.dispatch(json!({"cmd": "offline"}))?;
    assert_eq!(cross(), Some(0.), "It starts with its own mixer");
    let status = desk.mode.lock().session()?.status.clone();
    status.lock().role = Actor::Dj(1);
    assert!(!desk.midi.ask_again(&desk), "Who is here is not known yet");
    status.lock().group = Some(Default::default());
    until("the controller is asked again", &|| {
        desk.midi.ask_again(&desk)
    });
    assert!(!desk.midi.ask_again(&desk), "Once is enough");
    answer()?;
    until("the new mixer follows", &|| cross() == Some(-1.));

    // Music is already playing: the DJ's next move decides, not the answer.
    let live = desk.mode.lock().session()?.live.clone();
    live.lock().mix.board.decks[0].playing = true;
    desk.midi.new_session();
    assert!(!desk.midi.ask_again(&desk));
    live.lock().mix.board.decks[0].playing = false;
    assert!(!desk.midi.ask_again(&desk), "Never later, in a pause");
    Ok(())
}

#[test]
fn one_press_a_worn_pad_reports_twice_jumps_once() -> Result<()> {
    let desk = eight()?;
    // Jump pads one and two go a beat back and a beat ahead.
    let press = |notes: &[u8]| {
        let packets = notes.iter().flat_map(|&n| [[0x97, n, 127], [0x97, n, 0]]);
        desk.midi
            .test_message(&desk, "lab-flx", packets.collect())?;
        thread::sleep(Duration::from_millis(100));
        anyhow::Ok(desk.mode.lock().session()?.planned().decks[0].pos.round())
    };
    let start = press(&[])?;
    let jump = press(&[0x21])? - start;
    let beats = |pos: f64| ((pos - start) / jump).round();
    assert!(jump > 0., "The pad jumps");
    assert_eq!(beats(press(&[0x21, 0x21])?), 2., "Reported twice");
    assert_eq!(beats(press(&[0x21])?), 3., "A roll by hand counts");
    let last = beats(press(&[0x20, 0x21, 0x20])?);
    assert_eq!(last, 2., "Other pads in between always count");
    Ok(())
}

#[test]
fn a_deck_that_went_on_by_itself_forgives_a_press_by_habit() -> Result<()> {
    let desk = eight()?;
    let deck = || desk.mode.lock().session().unwrap().planned().decks[0];
    let send = |op: &str, by_itself: bool| {
        let d = deck();
        desk.dispatch(json!({"cmd": "control", "goes_on": by_itself,
            "change": {"op": op, "side": 0, "value": 0, "id": d.id, "rev": d.rev}}))?;
        thread::sleep(Duration::from_millis(100));
        anyhow::Ok(deck().playing)
    };
    assert!(send("play", true)?);
    assert!(send("pause", false)?, "The hand was on its way to Play");
    thread::sleep(Duration::from_millis(1000));
    assert!(!send("pause", false)?, "Later it means Pause");
    assert!(send("play", false)?);
    assert!(!send("pause", false)?, "A start by hand stops at once");
    Ok(())
}
