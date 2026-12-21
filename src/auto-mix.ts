import type { Deck, Side } from "./api";

const duration = 8 * 48000;
export function startMix(decks: Deck[], target: Side, id: string) {
  const source = decks.findIndex((d) => d.playing) as Side;
  const a = decks[source],
    b = decks[target];
  if (
    !a ||
    a.fader <= 0 ||
    a.trim <= 0 ||
    decks.filter((d) => d.playing).length !== 1
  )
    throw Error("Play one track with its fader up first.");
  if (b.playing || b.trim <= 0 || a.id === id)
    throw Error("Choose another track or check the incoming deck trim.");
  return {
    source,
    target,
    id,
    from: a.id,
    rev: a.rev,
    before: b.rev,
    level: a.fader,
    initial: b.fader,
    stage: "loading" as "loading" | "ready" | "starting" | "fading",
    progress: 0,
    loaded: undefined as number | undefined,
  };
}
type Mix = ReturnType<typeof startMix>;
export function advanceMix(
  m: Mix,
  decks: Deck[],
  head: string | undefined,
  speed: number,
) {
  const a = decks[m.source],
    b = decks[m.target];
  const end = a.length - a.pos;
  if (
    head !== m.id ||
    a.id !== m.from ||
    a.rev !== m.rev ||
    (!a.playing && (m.stage !== "fading" || end > 2400)) ||
    decks.some((d, i) => d.playing && i !== m.source && i !== m.target) ||
    [a, b].some(
      (d) =>
        d.holding ||
        d.loop_out ||
        d.jog?.touch ||
        d.jog?.reverse ||
        d.jog?.frames ||
        d.trim <= 0,
    )
  )
    throw Error("Deck or queue changed.");
  if (Math.abs(a.fader - m.level * (1 - m.progress)) > 0.005)
    throw Error("Outgoing fader moved.");
  if (m.stage === "loading") {
    if (b.playing || Math.abs(b.fader - m.initial) > 0.005)
      throw Error("Incoming deck changed.");
    if (b.rev === m.before || !b.length) return { op: "wait" } as const;
    m.loaded = b.rev;
    m.stage = "ready";
    if (b.id === m.id && b.fader !== 0) return { op: "mute" } as const;
  }
  if (
    b.id !== m.id ||
    b.rev !== m.loaded ||
    !b.length ||
    Math.abs(b.fader - m.level * m.progress) > 0.005
  )
    throw Error("Incoming deck changed.");
  const remaining = end / speed;
  if (m.stage === "ready") {
    if (b.playing || b.length - b.pos < duration * 1.5)
      throw Error("Check the incoming track.");
    if (remaining > duration) return { op: "wait" } as const;
    m.stage = "starting";
    return { op: "play" } as const;
  }
  if (m.stage === "starting") {
    if (!b.playing) return { op: "wait" } as const;
    m.stage = "fading";
  }
  if (!b.playing) throw Error("Incoming deck stopped.");
  if (m.progress === 1) return { op: "done" } as const;
  const progress = Math.min(1, Math.max(0, 1 - remaining / duration));
  if (progress + 0.02 < m.progress) throw Error("Outgoing track moved.");
  if (progress <= m.progress) return { op: "wait" } as const;
  m.progress = progress;
  return {
    op: "fade",
    level: m.level * progress,
    from: m.level * (1 - progress),
  } as const;
}
