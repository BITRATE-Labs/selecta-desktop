// Capture the source while the control handler runs, before a queued command
// can be delayed or replaced by the next point in a fader sweep.
type Source = "mouse" | "touch" | "pen" | "keyboard";
type Params = Record<string, unknown>;
const actions = new Set([
  "control",
  "mix_pair",
  "play_all",
  "stop_all",
  "phones",
  "mixer",
  "pad",
  "bank",
  "cues",
  "dual",
  "edit",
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

export function stamp(cmd: string, params: Params): Params {
  if (!actions.has(cmd) || "via" in params) return params;
  const e = current?.deref();
  if (!e || e.eventPhase === Event.NONE) return params;
  const via = source(e);
  if (!via) return params;
  return { ...params, via };
}
