// Capture the source while the control handler runs, before a queued command
// can be delayed or replaced by the next point in a fader sweep.
type Source = "mouse" | "touch" | "pen" | "keyboard";
type Params = Record<string, unknown>;
const actions = new Set([
  "control",
  "phones",
  "mixer",
  "pad",
  "bank",
  "cues",
  "dual",
  "edit",
  "recall",
  "link",
  "speakers",
  "midi_view",
]);

const ranges = new WeakMap<HTMLInputElement, Source>();
let current: WeakRef<Event> | undefined;
function source(e: Event): Source | undefined {
  if (e instanceof KeyboardEvent) return "keyboard";
  if (e instanceof PointerEvent && e.pointerType)
    return e.pointerType === "pen"
      ? "pen"
      : e.pointerType === "touch"
        ? "touch"
        : "mouse";
  if (e instanceof MouseEvent) {
    if (e.type === "click" && !e.detail)
      return e.isTrusted ? "keyboard" : undefined;
    return "mouse";
  }
  if (e.target instanceof HTMLInputElement && e.target.type === "range")
    return ranges.get(e.target);
}

function remember(e: Event) {
  if (e.type === "pointermove" && !(e as PointerEvent).buttons) return;
  current = new WeakRef(e);
  // Range inputs can emit a separate input event with no pointer information.
  if (
    (e.type === "pointerdown" || e.type === "keydown") &&
    e.target instanceof HTMLInputElement &&
    e.target.type === "range"
  ) {
    const via = source(e);
    if (via) ranges.set(e.target, via);
  }
}

if (typeof window !== "undefined")
  for (const type of [
    "pointerdown",
    "pointermove",
    "pointerup",
    "click",
    "dblclick",
    "keydown",
    "keyup",
    "input",
    "change",
    "drop",
    "wheel",
  ])
    window.addEventListener(type, remember, { capture: true, passive: true });

const shortcuts: Record<string, string> = {
  play: "play",
  pause: "play",
  cue_on: "hold",
  toggle_loop: "loop",
  toggle_fader: "fader",
  select: "load",
  cue: "cue",
};
function shortcut(params: Params) {
  const { op, side, value } = (params.change || params) as Params;
  if (op === "cross") return "mix.cross";
  if (op === "low") return "mix.swap";
  const name =
    op === "jump"
      ? Number(value) > 0
        ? "ahead"
        : "back"
      : op === "nudge"
        ? Number(value) > 0
          ? "nudgeahead"
          : "nudgeback"
        : shortcuts[String(op)];
  if (name && typeof side === "number") return "abcdefgh"[side] + "." + name;
}

let lastGesture: WeakRef<Event> | undefined;
export function stamp(cmd: string, params: Params): Params {
  if (!actions.has(cmd) || "via" in params) return params;
  const e = current?.deref();
  if (!e || e.eventPhase === Event.NONE) return params;
  const via = source(e);
  if (!via) return params;
  // A single press can change more than one channel (e.g. a bass swap).
  const control =
    via === "keyboard" && e.type !== "click" ? shortcut(params) : undefined;
  const gesture =
    lastGesture?.deref() === e
      ? undefined
      : control ||
        (e.target instanceof Element
          ? e.target.closest<HTMLElement>("[data-midi]")?.dataset.midi
          : undefined);
  lastGesture = current;
  return { ...params, via, gesture };
}
