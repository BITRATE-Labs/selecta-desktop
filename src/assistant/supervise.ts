import { count, only, oneOf, requireThat, seconds } from "./input.ts";
import type { Response } from "./turn";
import type { Directory } from "./library";
import type { Crate, SetLog } from "./live-queue";
import type { Song } from "../library-data";
import { transitions, type Taste } from "./sets.ts";
import type { Options } from "./mix-plan.ts";

// Heartbeats have exactly one possible model action. The selected handle
// must belong to the offer for this particular transition. Text, past tool
// names and any other IDs are never sent to the normal tool dispatcher.
export function offer(
  dir: Directory,
  crate: Crate,
  from: Song,
  position: number,
  taste: Taste,
) {
  const firstFixed = crate.queue.findIndex((p) => p.fixed);
  const count =
    crate.ordered || firstFixed === 0
      ? 1
      : Math.min(5, firstFixed > 0 ? firstFixed : 5);
  return crate.queue.slice(0, count).flatMap((p, index) => {
    const song = dir.read().track(p.id);
    if (!song) return [];
    const marks = transitions(from, song, taste.groups, position);
    const partner = song.recordingId ?? song.id;
    const id = from.recordingId ?? from.id;
    return [
      {
        index,
        ...dir.describe(song),
        reason: p.reason,
        loadDays: p.loadDays,
        playedTogether: taste.history?.livePairs?.get(id)?.get(partner) ?? 0,
        practicedTogether:
          taste.history?.practicePairs?.get(id)?.get(partner) ?? 0,
        ...marks,
      },
    ];
  });
}
type Choices = ReturnType<typeof offer>;
export type PickAdvice = Options & { index: number; why: string };
export function pickRequest(
  dir: Directory,
  crate: Crate,
  log: SetLog,
  desk: unknown,
  at: number,
  changes: string[],
  choices: Choices,
  observeOnly = false,
) {
  const context = JSON.stringify({
    request:
      (observeOnly
        ? "Advise on the next track without changing playback. "
        : "Choose the next transition in the approved live set. ") +
      "Call live_pick once from this shortlist. Prefer a strong saved pairing, a coherent tempo and the requested arc. Skip marks before now or marked off master. Keep the planned style and bars unless a change fits the direction better. Use source seconds. No other actions.",
    direction: {
      theme: crate.theme,
      intent: crate.intent,
      bars: crate.bars,
      transition: crate.transition,
      ordered: crate.ordered,
    },
    progress: {
      elapsed: Math.round(log.elapsed),
      target: crate.minutes * 60,
      heard: log.size,
      last: log.recent(dir),
      remaining: crate.queue.length,
      position: seconds(at),
    },
    changes,
    desk,
    choices,
    tools: {
      live_pick:
        "track:offered id, bars?:2-32, transition?:blend|bass_swap, sourceAt? AND targetAt? only for an offered saved pair or dropSuggestion. Do not output a reply.",
    },
  });
  requireThat(context.length <= 24000, "Reduce the live shortlist.");
  return { context, clips: [] };
}
export function acceptPick(
  result: Response,
  choices: Choices,
  defaults: Options,
): PickAdvice {
  requireThat("tool" in result && result.tool === "live_pick");
  const v = result.args;
  only(v, "track why sourceAt targetAt bars transition");
  const match = choices.find((c) => c.id === v.track);
  requireThat(match);
  const known = [
    ...(match.mixMarks ?? []).filter(
      (p) => !p.sourceOffMaster && !p.targetOffMaster,
    ),
    match.dropSuggestion,
  ];
  const pair = known.find(
    (p) => p && p.source === v.sourceAt && p.target === v.targetAt,
  );
  requireThat(pair || (v.sourceAt == null && v.targetAt == null));
  return {
    index: match.index,
    pair,
    // Keep the displayed evidence local, even if a model invents a reason.
    why: [
      match.reason,
      match.bpm ? Number(match.bpm.toFixed(2)) + " BPM" : "",
      match.key,
      match.playedTogether ? "Played together ×" + match.playedTogether : "",
      match.practicedTogether
        ? "Practiced together ×" + match.practicedTogether
        : "",
    ]
      .filter(Boolean)
      .join(" · "),
    bars: count(v.bars ?? defaults.bars, 2, 32),
    transition: oneOf(v.transition ?? defaults.transition, [
      "blend",
      "bass_swap",
    ]),
  };
}
