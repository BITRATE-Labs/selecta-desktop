//! Engine controls, MIDI highlights and the values returned by a move.
use super::*;

/// One row of `/controls`. Ranges come from the engine's `apply_one`.
#[derive(Clone, Copy, Serialize)]
pub(super) struct Row {
    pub(super) name: &'static str,
    /// Per deck (`side` 0-based in the change) or mixer-wide.
    pub(super) deck: bool,
    /// press, toggle (0/1), range, choice, frames, gesture, load
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max: Option<f64>,
    /// clamp: out-of-range values are clamped; reject: refused.
    limit: &'static str,
    pub(super) agents: bool,
    note: &'static str,
}
#[allow(clippy::too_many_arguments)]
const fn r(
    name: &'static str,
    deck: bool,
    kind: &'static str,
    range: Option<(f64, f64)>,
    limit: &'static str,
    agents: bool,
    note: &'static str,
) -> Row {
    let (min, max) = match range {
        Some((a, b)) => (Some(a), Some(b)),
        None => (None, None),
    };
    Row {
        name,
        deck,
        kind,
        min,
        max,
        limit,
        agents,
        note,
    }
}
const D: bool = true;
const G: bool = false;
const BIG: f64 = 512.;

const OUT: Option<(f64, f64)> = Some((f64::NEG_INFINITY, f64::INFINITY));

/// Declare each operation once, in engine order. Adding a new engine operation
/// requires a description here. Both coverage and ordering are checked at build time.
macro_rules! descriptions {
    ($($op:ident => ($row:expr, $target:expr)),+ $(,)?) => {
        pub(super) const OPS: [Op;106] = [$(Op::$op),+];
        const ROWS: [Row; OPS.len()] = [$($row),+];
        const TARGETS: [Option<&str>; OPS.len()] = [$($target),+];
        const _: () = {
            let ($(Op::$op)|+) = OPS[0];
            let mut i = 0;
            while i < OPS.len() {
                assert!(OPS[i] as usize == i);
                i += 1;
            }
        };
    };
}

// Name, deck or global, kind, range, limit, Play permission, note, flash target.
descriptions! {
    Select => (r("select", D, "load", None, "reject", true, "Load {id}. Prefer POST /load"), Some("load")),
    Unload => (r("unload", D, "press", Some((0., 1.)), "reject", true,
        "Eject your deck, also in a room; 1 ejects a playing deck if live eject is on and no other DJ is here"), Some("load")),
    Ready => (r("ready", D, "frames", None, "reject", false,
        "Internal: the engine reports a decoded edit"), None),
    Claim => (r("claim", D, "press", None, "reject", false, "Deck handoff between DJs"), None),
    Offer => (r("offer", D, "toggle", None, "reject", false, "Deck handoff between DJs"), None),
    Decline => (r("decline", D, "press", None, "reject", false, "Deck handoff between DJs"), None),
    Release => (r("release", D, "press", None, "reject", false, "Deck handoff between DJs"), None),
    Play => (r("play", D, "press", None, "reject", true, "Start; refused when already playing"), Some("play")),
    Pause => (r("pause", D, "press", None, "reject", true, "Stop"), Some("play")),
    CueOn => (r("cue_on", D, "press", None, "reject", true, "Hold Cue down (paused deck)"), Some("hold")),
    CueOff => (r("cue_off", D, "press", None, "reject", true, "Release Hold Cue"), Some("hold")),
    ReturnCue => (r("return_cue", D, "press", None, "reject", true,
        "Stop and return to the cue"), Some("hold")),
    Seek => (r("seek", D, "frames", Some((0., f64::INFINITY)), "reject", true,
        "Source frames (48 kHz) below the track length"), Some("load")),
    AlignPoint => (r("align_point", D, "frames", None, "reject", true,
        "align identifies the fixed reference deck. side must be controllable and matches its play state"), Some("load")),
    Nudge => (r("nudge", D, "range", Some((-0.25, 0.25)), "clamp", true, "Beats"), Some("load")),
    Wheel => (r("wheel", D, "gesture", Some((-HZ, HZ)), "reject", true,
        "Jog motion in frames, not zero; prefer seek"), Some("load")),
    Scrub => (r("scrub", D, "gesture", Some((-7., 7.)), "reject", true,
        "Waveform drag speed; short lease"), Some("load")),
    ScrubTo => (r("scrub_to", D, "frames", Some((0., f64::INFINITY)), "reject", true,
        "Waveform drag position"), Some("load")),
    EndScrub => (r("end_scrub", D, "press", None, "reject", true, "End a waveform drag"), Some("load")),
    Touch => (r("touch", D, "toggle", None, "reject", true, "Jog touch"), Some("load")),
    LetGo => (r("let_go", D, "press", None, "reject", true, "Cancel jog motion"), Some("load")),
    Reverse => (r("reverse", D, "toggle", None, "reject", true, "Slip reverse; deck must play"), None),
    Slip => (r("slip", D, "toggle", None, "reject", true, "Slip mode"), None),
    LoopIn => (r("loop_in", D, "press", None, "reject", true,
        "Pin loop start; halves an active loop"), Some("loopin")),
    LoopOut => (r("loop_out", D, "press", None, "reject", true,
        "Close the loop; doubles an active loop"), Some("loopout")),
    ResizeLoop => (r("resize_loop", D, "choice", Some((0.5, 2.)), "reject", true, "0.5 or 2"), Some("loop")),
    Parts => (r("parts", D, "choice", Some((0., 19.)), "reject", true,
        "Drums 1, vocal 2, plus one of inst 4, bass 8 or other 16"), Some("load")),
    DetailedParts => (r("detailed_parts", D, "choice", None, "reject", false,
        "Stem quality, set from the deck"), None),
    TogglePart => (r("toggle_part", D, "choice", Some((1., 16.)), "reject", true,
        "1 drums, 2 vocal, 4 inst group, 8 bass, 16 other"), None),
    PartEq => (r("part_eq", D, "toggle", None, "reject", true, "EQ knobs drive stems"), None),
    TogglePartEq => (r("toggle_part_eq", D, "press", None, "reject", true, "Flip Part EQ"), None),
    Split => (r("split", D, "choice", Some((1., 16.)), "reject", true,
        "Move one stem (1, 2, 4, 8, 16) to `destination`; partner filled in"), Some("load")),
    CopyDeck => (r("copy_deck", D, "press", Some((0., 0.)), "reject", true,
        "Copy to the paired deck, paused"), Some("load")),
    FxParts => (r("fx_parts", G, "choice", Some((0., 19.)), "reject", true, "Beat FX stem mask"), None),
    ToggleFxPart => (r("toggle_fx_part", G, "choice", Some((1., 16.)), "reject", true,
        "1, 2, 4, 8 or 16"), None),
    SoloFxPart => (r("solo_fx_part", G, "choice", Some((1., 16.)), "reject", true, "1, 2, 4, 8 or 16"), None),
    BeatSelect => (r("beat_select", G, "choice", Some((0., (beat_fx::NAMES.len() - 1) as f64)), "reject", true,
        "Beat FX number"), None),
    BeatTarget => (r("beat_target", G, "choice", Some((0., MIC as f64)), "reject", true,
        "Deck index (0-based), then master, sampler, mic"), None),
    BeatStep => (r("beat_step", G, "range", OUT, "clamp", true, "Steps added to the beat division"), None),
    BeatTime => (r("beat_time", G, "choice", Some((0., (beat_fx::BEATS.len() - 1) as f64)), "reject", true,
        "Index into 1/16 .. 16 beats"), None),
    BeatDepth => (r("beat_depth", G, "range", Some((0., 1.)), "clamp", true, "Wet amount"), None),
    BeatOn => (r("beat_on", G, "toggle", None, "reject", true, "Beat FX on/off"), None),
    BeatToggle => (r("beat_toggle", G, "press", None, "reject", true, "Flip Beat FX"), None),
    Transpose => (r("transpose", D, "range", Some((-12., 12.)), "reject", true,
        "Whole semitones; turns key lock on"), Some("load")),
    Keyboard => (r("keyboard", D, "choice", Some((-16., 16.)), "reject", true, "Pad n down, -n up"), None),
    PadFx => (r("pad_fx", D, "choice", Some((-32., 32.)), "reject", true, "Pad FX n down, -n up"), None),
    Sample => (r("sample", G, "choice", Some((-16., 16.)), "reject", true,
        "Sampler pad n; needs an assigned pad"), None),
    SampleLevel => (r("sample_level", G, "range", Some((0., 1.)), "clamp", true, "Sampler volume"), None),
    Jump => (r("jump", D, "range", OUT, "clamp", true, "Bars; stops at the start"), None),
    BeatJump => (r("beat_jump", D, "range", Some((-BIG, BIG)), "reject", true,
        "Whole beats, not zero"), Some("load")),
    CueLoop => (r("cue_loop", D, "frames", None, "reject", true,
        "Loop from value to `loop_end` frames"), Some("load")),
    Loop => (r("loop", D, "range", Some((1. / 64., 32.)), "clamp", true, "Bars; 0 exits"), Some("loop")),
    ToggleLoop => (r("toggle_loop", D, "press", None, "reject", true,
        "Loop value bars, or exit"), Some("loop")),
    ToggleFader => (r("toggle_fader", D, "press", None, "reject", true, "Fader 0 <-> 1"), Some("fader")),
    Grid => (r("grid", D, "frames", None, "reject", false, "Beatgrid edit: library data"), None),
    Sync => (r("sync", D, "choice", Some((0., f64::INFINITY)), "reject", true,
        "0 off, 1 master, 2+n follow deck n (0-based)"), Some("sync")),
    TempoMaster => (r("tempo_master", D, "toggle", None, "reject", true,
        "Make this deck the tempo source"), Some("syncmaster")),
    ResetPitch => (r("reset_pitch", D, "press", None, "reject", true, "Own tempo, off Sync"), Some("reset")),
    TempoLock => (r("tempo_lock", D, "toggle", None, "reject", true,
        "Tempo reset: own tempo, off Sync, until turned off"), Some("reset")),
    Lock => (r("lock", D, "toggle", None, "reject", true, "Key lock"), Some("lock")),
    Pitch => (r("pitch", D, "range", Some((-100., 100.)), "clamp", true,
        "Percent, clamped to the deck's range"), Some("pitch")),
    Range => (r("range", D, "range", Some((1., 100.)), "clamp", true,
        "Tempo range in percent"), Some("range")),
    Trim => (r("trim", D, "range", Some((0., 2.)), "clamp", true, "Gain; 1 is unity"), Some("trim")),
    Color => (r("color", D, "range", Some((-1., 1.)), "clamp", true,
        "Color FX knob; 0 is dry"), Some("color")),
    SelectFx => (r("select_fx", G, "choice", Some((0., 6.)), "reject", true,
        "off, filter, space, dub echo, crush, pitch, noise"), None),
    Low => (r("low", D, "range", Some((0., 2.)), "clamp", true, "1 is flat"), Some("low")),
    Mid => (r("mid", D, "range", Some((0., 2.)), "clamp", true, "1 is flat"), Some("mid")),
    High => (r("high", D, "range", Some((0., 2.)), "clamp", true, "1 is flat"), Some("high")),
    Fader => (r("fader", D, "range", Some((0., 1.)), "clamp", true, "Channel fader"), Some("fader")),
    Assign => (r("assign", D, "choice", Some((-1., 1.)), "reject", true, "-1 left, 0 through, 1 right"), None),
    Cross => (r("cross", G, "range", Some((-1., 1.)), "clamp", true, "Crossfader"), None),
    Master => (r("master", G, "range", Some((0., 1.5)), "clamp", true, "Master level"), None),
    MasterLow => (r("master_low", G, "range", Some((-12., 12.)), "clamp", true, "dB; remembered"), None),
    MasterMid => (r("master_mid", G, "range", Some((-12., 12.)), "clamp", true, "dB; remembered"), None),
    MasterHigh => (r("master_high", G, "range", Some((-12., 12.)), "clamp", true, "dB; remembered"), None),
    Graphic => (r("graphic", G, "toggle", None, "reject", true, "Graphic master EQ"), None),
    Equalizer => (r("equalizer", G, "choice", Some((0., 7.)), "reject", true,
        "EQ point index with `point`"), None),
    Multiband => (r("multiband", G, "toggle", None, "reject", true, "Output stage"), None),
    Upward => (r("upward", G, "toggle", None, "reject", true, "Output stage"), None),
    LiftThreshold => (r("lift_threshold", G, "range", Some((-54., 0.)), "clamp", true, "dB"), None),
    LiftMax => (r("lift_max", G, "range", Some((0., 12.)), "clamp", true, "dB"), None),
    Limiter => (r("limiter", G, "toggle", None, "reject", true, "Output stage"), None),
    Compressor => (r("compressor", G, "toggle", None, "reject", true, "Output stage"), None),
    Threshold => (r("threshold", G, "range", Some((-42., 0.)), "clamp", true, "dB"), None),
    Ratio => (r("ratio", G, "range", Some((1., 12.)), "clamp", true, ":1"), None),
    Attack => (r("attack", G, "range", Some((0.5, 100.)), "clamp", true, "ms"), None),
    CompRelease => (r("comp_release", G, "range", Some((25., 1500.)), "clamp", true, "ms"), None),
    Makeup => (r("makeup", G, "range", Some((0., 12.)), "clamp", true, "dB"), None),
    Ceiling => (r("ceiling", G, "range", Some((-9., -0.5)), "clamp", true, "dB"), None),
    Recovery => (r("recovery", G, "range", Some((20., 800.)), "clamp", true, "ms"), None),
    ResetOutput => (r("reset_output", G, "press", None, "reject", true, "Output stage defaults"), None),
    Retry => (r("retry", G, "press", None, "reject", false, "Reserved transition"), None),
    Resume => (r("resume", G, "press", None, "reject", false, "Reserved transition"), None),
    LiftRatio => (r("lift_ratio", G, "range", Some((1., 12.)), "clamp", true, ":1"), None),
    LiftAttack => (r("lift_attack", G, "range", Some((0.5, 1000.)), "clamp", true, "ms"), None),
    LiftRelease => (r("lift_release", G, "range", Some((0.5, 500.)), "clamp", true, "ms"), None),
    LiftMakeup => (r("lift_makeup", G, "range", Some((-12., 12.)), "clamp", true, "dB"), None),
    Headroom => (r("headroom", G, "range", Some((0., 12.)), "clamp", true, "dB"), None),
    Clip => (r("clip", G, "toggle", None, "reject", true, "Output stage"), None),
    Rider => (r("rider", G, "toggle", None, "reject", true, "Gain rider"), None),
    RiderMax => (r("rider_max", G, "range", Some((0., 12.)), "clamp", true, "dB"), None),
    Mic => (r("mic", G, "choice", Some((0., 2.)), "reject", false,
        "A room's audience mic: 0 off, 1 on, 2 talkover"), None),
    RiderResponse => (r("rider_response", G, "choice", Some((0., 2.)), "reject", true, "Auto gain response: 0 gentle, 1 balanced, 2 fast"), None),
    RiderAttack => (r("rider_attack", G, "range", Some((100., 3000.)), "clamp", true, "ms"), None),
    RiderRecovery => (r("rider_recovery", G, "range", Some((0.1, 4.)), "clamp", true, "dB per second"), None),
    RiderHold => (r("rider_hold", G, "range", Some((0., 30.)), "clamp", true, "s"), None),
}

pub(super) fn row(op: Op) -> Row {
    ROWS[op as usize]
}

pub(super) fn controls() -> Value {
    json!({
        "note": "Send these in POST /do as engine changes: {\"op\", \"side\" (0-based), \"value\"}. id and rev are filled in from the deck. Named commands at Play: phones (cue, master, sample, blend, level), midi_view (quant), dual. At Full, any app command in docs/Agent-coverage.md; one that deletes data or ends something in use needs \"confirm\": true. Leave a room with POST /room/leave.",
        "app":{"visuals":"GET /visuals","visual":"POST /visuals {do: a name from actions in GET /visuals}","scene":"POST /scene {action: preview or take, venue: simple or orbit, name, fadeMs?}","selectors":"GET /ui","activate":"POST /click {selector}","act":"POST /act {selector, action: click|set|choose|type|key|drag, value?, to?}"},
        "controls": OPS.iter().map(|&op| row(op)).collect::<Vec<_>>(),
    })
}

fn mixer_effect(value: f64) -> Option<String> {
    let fx = ColorFx::select(value)?;
    let name = match fx {
        ColorFx::Off => "off",
        ColorFx::Filter => "filter",
        ColorFx::Space => "space",
        ColorFx::DubEcho => "dub",
        ColorFx::Crush => "crush",
        ColorFx::Pitch => "pitch",
        ColorFx::Noise => "noise",
    };
    Some(format!("mix.fx{name}"))
}

fn deck_target(op: Op, value: f64) -> Option<String> {
    use Op::*;
    let name: String = match op {
        Jump => if value < 0. { "back" } else { "ahead" }.into(),
        Assign => match value as i8 {
            -1 => "routeleft",
            1 => "routeright",
            _ => "routethru",
        }
        .into(),
        TogglePart => match value as u8 {
            1 => "drums",
            2 => "vocal",
            4 => "inst",
            _ => return None,
        }
        .into(),
        Keyboard | PadFx if value > 0. => format!("padhold{}", (value as usize - 1) % 8 + 1),
        _ => TARGETS[op as usize]?.into(),
    };
    Some(name)
}

/// The on-screen control (`data-midi` id) an engine op flashes, if any.
/// One table for the UI: ops without a visible control return None.
pub(super) fn flash_target(op: Op, side: usize, value: f64) -> Option<String> {
    use Op::*;
    match op {
        Cross => Some("mix.cross".into()),
        Master => Some("mix.master".into()),
        SelectFx => mixer_effect(value),
        _ => {
            let name = deck_target(op, value)?;
            (side < 26).then(|| format!("{}.{name}", (b'a' + side as u8) as char))
        }
    }
}

/// The value an action left on the planned board.
pub(super) fn readback(m: &Change, b: &Board) -> Value {
    use Op::*;
    let Some(d) = b.decks.get(m.side) else {
        return Value::Null;
    };
    match m.op {
        Fader | ToggleFader => json!(d.fader),
        Trim => json!(d.trim),
        Low => json!(d.low),
        Mid => json!(d.mid),
        High => json!(d.high),
        Color => json!(d.color),
        Assign => json!(d.assign),
        Pitch | ResetPitch => json!(d.pitch),
        Range => json!(d.range),
        TempoLock => json!(d.tempo_locked(m.side)),
        Lock | Transpose => json!({"key_lock": d.lock, "key_shift": d.semitones()}),
        Sync => json!({"sync": d.sync, "loose": d.loose, "leader": d.leader + 1}),
        TempoMaster => json!(b.tempo_master.map(|i| i + 1)),
        _ => transport(m.op, d, b),
    }
}

fn transport(op: Op, d: &Deck, b: &Board) -> Value {
    use Op::*;
    match op {
        Play | Pause | CueOn | CueOff | ReturnCue | Keyboard => {
            json!({"playing": d.playing, "seconds": d.pos / HZ})
        }
        Seek | Jump | BeatJump | Nudge | AlignPoint | ScrubTo | Scrub | Wheel | Touch | LetGo
        | EndScrub | Reverse | Slip => json!({"seconds": d.pos / HZ, "frames": d.pos}),
        Loop | ToggleLoop | LoopIn | LoopOut | ResizeLoop | CueLoop => {
            json!({"looping": d.looping(), "in": d.loop_in / HZ, "out": d.loop_out / HZ})
        }
        Parts | TogglePart | Split | CopyDeck => json!(d.parts),
        PartEq | TogglePartEq => json!(d.part_eq),
        PadFx => json!(d.pad_fx),
        Select | Unload => json!({"id": d.id, "rev": d.rev, "ready": d.ready()}),
        _ => master(op, d, b),
    }
}

fn master(op: Op, d: &Deck, b: &Board) -> Value {
    use Op::*;
    match op {
        Cross => json!(b.cross),
        Master => json!(b.master),
        SelectFx => json!(b.fx),
        BeatSelect | BeatTarget | BeatStep | BeatTime | BeatDepth | BeatOn | BeatToggle
        | FxParts | ToggleFxPart | SoloFxPart => json!(b.beat_fx),
        Sample | SampleLevel => json!(b.sampler),
        Mic => json!(b.mic),
        op if op.output_setting() => json!(b.output),
        _ => json!(d),
    }
}
