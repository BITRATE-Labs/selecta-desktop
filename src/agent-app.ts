import { send } from "./api";

type Command = {
  route: "ui" | "click" | "act" | "dialog" | "visuals" | "scene" | "prefs";
  input: Record<string, unknown>;
};
type VisualHandler = (
  input: Command["input"] | null,
  agentRequest?: number,
) => Promise<unknown>;
let visuals: VisualHandler | undefined;
export function registerVisualActions(handler: VisualHandler) {
  visuals = handler;
  return () => {
    if (visuals === handler) visuals = undefined;
  };
}

/** Window preferences by `view.<key>`: rows to list, and a checked write
 * through the same state the menus use. */
export type PrefRow = {
  key: string;
  /** From the Settings registry or the Layout panel. */
  label?: string;
  section: string;
  level: "play" | "full";
  type: string;
  value: unknown;
  values?: readonly unknown[];
  min?: number;
  max?: number;
};
type Prefs = {
  read: () => PrefRow[];
  /** Throws, changing nothing, when any value does not fit. */
  write: (values: Record<string, unknown>) => void;
};
let prefs: Prefs | undefined;
export const windowPrefs = () => prefs;
export function registerPrefs(handler: Prefs) {
  prefs = handler;
  return () => {
    if (prefs === handler) prefs = undefined;
  };
}

// Every visible, enabled control, named without hand-tagging. Never page
// text beyond a control's label and value, never evaluation, never secrets.
const interactive = [
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "a[href]",
  "[data-agent]",
  '[draggable="true"]',
  ...[
    "button",
    "checkbox",
    "switch",
    "radio",
    "slider",
    "spinbutton",
    "combobox",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "tab",
    "option",
    "row",
  ].map((r) => `[role="${r}"]`),
].join(",");
const secret =
  'input[type="password"],[autocomplete*="password"],[autocomplete="one-time-code"]';

type Control = HTMLElement;
function shown(el: Element) {
  return (
    el.getClientRects().length > 0 &&
    !el.closest('[inert],[hidden],[aria-hidden="true"],[data-agent-secret]') &&
    !el.matches(secret) &&
    getComputedStyle(el).visibility === "visible"
  );
}
function controls(): Control[] {
  // The last one opened is on top.
  const root =
    Array.from(document.querySelectorAll("dialog:modal")).at(-1) ?? document;
  return Array.from(root.querySelectorAll<HTMLElement>(interactive)).filter(
    (el) =>
      shown(el) &&
      !disabled(el) &&
      // An input inside a labelled control is listed once, as the control.
      !(el.parentElement?.closest("button,[role=button]") && !el.dataset.agent),
  );
}
function slug(text: string | null | undefined) {
  return (text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
}
/** A control's accessible name: its own label, never surrounding text. */
function label(el: Control) {
  const input = el as HTMLInputElement;
  const wrapping = input.labels?.[0];
  // A label's own words, not the options or values of the control inside it.
  const own =
    wrapping &&
    Array.from(wrapping.childNodes, (n) =>
      n.nodeType === Node.TEXT_NODE ? n.textContent : "",
    ).join(" ");
  return (
    el.getAttribute("aria-label") ||
    own?.trim() ||
    wrapping?.textContent ||
    (el.matches("input,select,textarea") ? "" : el.textContent) ||
    input.placeholder ||
    input.name ||
    ""
  ).trim();
}
function region(el: Control) {
  const named = el.parentElement?.closest<HTMLElement>(
    "[data-agent],[data-id],[aria-label],dialog",
  );
  if (!named) return "";
  return (
    named.dataset.agent ||
    named.dataset.id ||
    slug(named.getAttribute("aria-label")) ||
    slug(named.querySelector("h2,h3")?.textContent) ||
    "dialog"
  );
}
function role(el: Control) {
  const r = el.getAttribute("role");
  if (r) return r;
  if (el.draggable && !el.matches("button,input,select,a")) return "row";
  const tag = el.tagName.toLowerCase();
  if (tag === "input") {
    const t = (el as HTMLInputElement).type;
    return t === "range" ? "slider" : t === "number" ? "spinbutton" : t;
  }
  if (tag === "select") return "combobox";
  if (tag === "a") return "link";
  return tag;
}
function baseName(el: Control) {
  const own = el.dataset.agent || el.dataset.id || el.dataset.midi;
  if (own) return own;
  // A track row by its track, so a sort or scroll cannot swap it.
  if (el.dataset.track) return "track." + el.dataset.track;
  const area = region(el);
  const name = slug(label(el)) || role(el);
  return area ? area + "/" + name : name;
}
/** Leaves a room, changes people or ends the DJ's recording: Full only. */
const fullOnly = (agent: string) => /^(room|host)\./.test(agent);
type Named = { el: Control; selector: string; ambiguous: boolean };
/** Unique names at read time: repeats get #1, #2... and say so. */
export function named(level: unknown): Named[] {
  const full = level === "full";
  const list = controls().filter(
    (el) =>
      full ||
      (el.matches("button[data-agent]") && !fullOnly(el.dataset.agent!)),
  );
  const bases = list.map(baseName);
  const counts = new Map<string, number>();
  for (const b of bases) counts.set(b, (counts.get(b) ?? 0) + 1);
  const seen = new Map<string, number>();
  return list.map((el, i) => {
    const b = bases[i];
    if (counts.get(b) === 1) return { el, selector: b, ambiguous: false };
    const n = (seen.get(b) ?? 0) + 1;
    seen.set(b, n);
    return { el, selector: b + "#" + n, ambiguous: true };
  });
}
function disabled(el: Control) {
  return el.matches(":disabled") || el.getAttribute("aria-disabled") === "true";
}
function describe({ el, selector, ambiguous }: Named) {
  const input = el as HTMLInputElement;
  const out: Record<string, unknown> = {
    selector,
    role: role(el),
    label: label(el).slice(0, 80) || undefined,
    level: el.dataset.agent && !fullOnly(el.dataset.agent) ? "play" : "full",
  };
  if (ambiguous) out.ambiguous = true;
  const pressed = el.getAttribute("aria-pressed");
  if (pressed) out.pressed = pressed;
  const checked = el.getAttribute("aria-checked");
  if (el.matches("input[type=checkbox],input[type=radio]")) {
    out.checked = input.checked;
    out.accepts = [true, false];
  } else if (checked) out.checked = checked;
  if (el.matches("select")) {
    const select = el as HTMLSelectElement;
    out.value = select.value;
    out.accepts = Array.from(select.options, (o) => o.value);
  } else if (el.matches("input:not([type=checkbox],[type=radio]),textarea")) {
    // Read-only fields show addresses and reports, not settings.
    if (!input.readOnly) out.value = input.value.slice(0, 200);
    if (input.type === "range" || input.type === "number")
      out.accepts = {
        min: input.min === "" ? undefined : +input.min,
        max: input.max === "" ? undefined : +input.max,
        step: input.step || undefined,
      };
    else out.accepts = "text";
  }
  const expanded = el.getAttribute("aria-expanded");
  if (expanded) out.expanded = expanded;
  return out;
}
function find(selector: unknown, level: unknown) {
  if (typeof selector !== "string" || !selector)
    throw Error("Expected a selector from GET /ui");
  const all = named(level);
  const hit = all.find((n) => n.selector === selector);
  if (!hit)
    throw Error(
      all.some((n) => n.selector.startsWith(selector + "#"))
        ? "Ambiguous selector. Use the numbered name from GET /ui"
        : "Control unavailable",
    );
  return hit;
}
const frame = () =>
  new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
/** Set a value the way typing or dragging does, so React sees it. */
function setValue(el: Control, value: unknown) {
  if (el.matches("input[type=checkbox],input[type=radio]")) {
    if (typeof value !== "boolean") throw Error("Send true or false");
    if ((el as HTMLInputElement).checked !== value) el.click();
    return;
  }
  if (el.matches("select")) {
    const select = el as HTMLSelectElement;
    const text = String(value);
    if (!Array.from(select.options).some((o) => o.value === text))
      throw Error("Choose one of the listed values");
    setNative(el, HTMLSelectElement.prototype, text);
    return;
  }
  if (!el.matches("input,textarea")) throw Error("Not a value control");
  const input = el as HTMLInputElement;
  if (input.type === "range" || input.type === "number") {
    const n = Number(value);
    if (typeof value !== "number" || !Number.isFinite(n))
      throw Error("Send a number");
    if (
      (input.min !== "" && n < +input.min) ||
      (input.max !== "" && n > +input.max)
    )
      throw Error("Out of range " + input.min + " to " + input.max);
  } else if (typeof value !== "string") throw Error("Send text");
  setNative(
    el,
    el.matches("textarea")
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype,
    String(value),
  );
}
function setNative(el: Control, proto: object, value: string) {
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
const modifiers = {
  ctrl: "ctrlKey",
  shift: "shiftKey",
  alt: "altKey",
  meta: "metaKey",
} as const;
/** "Ctrl+Shift+K": keydown and keyup where the app listens. */
function press(target: Element, combo: unknown) {
  if (typeof combo !== "string" || !combo || combo.length > 40)
    throw Error('Send a key such as "Space" or "Ctrl+Z"');
  const parts = combo.split("+");
  const name = parts.pop()!;
  const init: KeyboardEventInit = { bubbles: true, cancelable: true };
  for (const m of parts) {
    const flag = modifiers[m.toLowerCase() as keyof typeof modifiers];
    if (!flag) throw Error("Unknown modifier " + m);
    init[flag] = true;
  }
  const key =
    name === "Space"
      ? " "
      : name.length === 1
        ? init.shiftKey
          ? name.toUpperCase()
          : name.toLowerCase()
        : name;
  init.key = key;
  init.code =
    name === "Space"
      ? "Space"
      : /^[a-z]$/i.test(name)
        ? "Key" + name.toUpperCase()
        : /^\d$/.test(name)
          ? "Digit" + name
          : name;
  target.dispatchEvent(new KeyboardEvent("keydown", init));
  target.dispatchEvent(new KeyboardEvent("keyup", init));
}
/** A listed control, or a named drop zone such as a deck (`data-id`). */
function dropTarget(to: unknown, level: unknown) {
  const hit = named(level).find((n) => n.selector === to);
  if (hit) return hit.el;
  if (typeof to !== "string" || !to) throw Error("Send to: a selector");
  const q = CSS.escape(to);
  const zone = Array.from(
    document.querySelectorAll<HTMLElement>(
      `[data-agent="${q}"],[data-id="${q}"],[data-midi="${q}"]`,
    ),
  ).filter(shown);
  if (zone.length !== 1)
    throw Error(zone.length ? "Ambiguous target" : "Target unavailable");
  return zone[0];
}
/** Drag one control onto another through the app's own drop handlers. */
function drag(from: Control, to: Control) {
  if (!from.draggable) throw Error("This control cannot be dragged");
  const data = new DataTransfer();
  const at = (el: Element, type: string) =>
    el.dispatchEvent(
      new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        dataTransfer: data,
      }),
    );
  at(from, "dragstart");
  at(to, "dragenter");
  const accepted = !at(to, "dragover");
  if (accepted) at(to, "drop");
  at(from, "dragend");
  if (!accepted) throw Error("The target does not take this");
}

async function act(input: Command["input"]) {
  const level = input.level;
  const action = input.action ?? "click";
  // Keys reach shortcuts that edit the library, so only Full sends them.
  if (action === "key" && level !== "full") throw Error("Keys need Full");
  if (action === "key" && !input.selector) {
    press(document.activeElement ?? document.body, input.value);
    return { pressed: input.value };
  }
  const hit = find(input.selector, level);
  if (action === "key" && hit.ambiguous)
    throw Error("Keys need a unique selector. Read GET /ui again");
  const { el } = hit;
  switch (action) {
    case "click":
      el.click();
      break;
    case "set":
      setValue(el, input.value);
      break;
    case "type":
      if (typeof input.value !== "string") throw Error("Send text");
      el.focus();
      setValue(el, ((el as HTMLInputElement).value ?? "") + input.value);
      break;
    case "key":
      el.focus();
      press(el, input.value);
      break;
    case "choose": {
      el.click();
      await frame();
      const want = String(input.value ?? "").toLowerCase();
      const item = named(level).find(
        (n) =>
          n.el !== el &&
          (n.selector.toLowerCase() === want ||
            label(n.el).toLowerCase() === want),
      );
      if (!item) throw Error("No item named " + JSON.stringify(input.value));
      if (disabled(item.el)) throw Error("Item disabled");
      item.el.click();
      await frame();
      return { chosen: item.selector };
    }
    case "drag":
      drag(el, dropTarget(input.to, level));
      break;
    default:
      throw Error("action is click, set, type, key, choose or drag");
  }
  await frame();
  const now = named(level).find((n) => n.el === el);
  return now ? describe(now) : { done: hit.selector };
}

/** The question on top, if any: a modal, a panel that asks, or a deck's own. */
function openDialog() {
  const modal = Array.from(document.querySelectorAll("dialog:modal")).at(-1);
  const asks = '[role="alertdialog"],[role="dialog"],.liveReplace,.audioNotice';
  return (
    Array.from((modal ?? document).querySelectorAll<HTMLElement>(asks))
      .filter(shown)
      .at(-1) ?? (modal as HTMLElement | undefined)
  );
}
/** Words on screen in a dialog, without its controls or anything secret. */
function words(root: Element) {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out: string[] = [];
  while (walk.nextNode()) {
    const el = walk.currentNode.parentElement;
    const text = walk.currentNode.textContent?.trim();
    if (text && el && shown(el) && !el.closest("button,select,textarea"))
      out.push(text);
  }
  return out.join(" ").slice(0, 2000);
}
/** Reads the open dialog, or presses the button with this label. */
async function dialog(input: Command["input"]) {
  const root = openDialog();
  if (!root) {
    if (input.button) throw Error("No dialog is open");
    return { open: false };
  }
  const labelled = document.getElementById(
    root.getAttribute("aria-labelledby") ?? "",
  );
  const title = (
    root.getAttribute("aria-label") ||
    labelled?.textContent ||
    root.querySelector("h2,h3")?.textContent ||
    ""
  ).trim();
  const buttons = controls().filter(
    (el) =>
      root.contains(el) &&
      !el.closest(".windowTools") &&
      role(el) === "button" &&
      label(el),
  );
  if (!input.button)
    return {
      open: true,
      kind: "app",
      title,
      buttons: buttons.map(label),
      // Can hold a room code or a file name.
      text: input.level === "full" ? words(root) : undefined,
    };
  if (input.title != null && input.title !== title)
    throw Error("Another dialog is open now. Read GET /dialog again");
  const want = String(input.button).trim().toLowerCase();
  const hits = buttons.filter((el) => label(el).toLowerCase() === want);
  if (hits.length !== 1)
    throw Error(
      (hits.length ? "Several buttons say " : "No button ") +
        JSON.stringify(input.button) +
        ". Use GET /ui and POST /act, or one of: " +
        buttons.map(label).join(", "),
    );
  // Its label sounds like leaving things alone, but it changes something.
  if (hits[0].closest("[data-agent-confirm]") && input.confirm !== true)
    throw Error(
      JSON.stringify(label(hits[0])) +
        ' changes something. Send "confirm": true',
    );
  hits[0].click();
  await frame();
  return { answered: label(hits[0]) };
}

export async function appAction(
  { route, input }: Command,
  agentRequest?: number,
) {
  if (route === "scene" || route === "visuals") {
    if (!visuals) throw Error("Visuals unavailable");
    if (route === "scene" && (!input || typeof input !== "object"))
      throw Error("Missing scene command");
    return visuals(route === "visuals" ? null : input, agentRequest);
  }
  if (route === "prefs") {
    if (!prefs) throw Error("Window preferences unavailable");
    const set = input?.set as Record<string, unknown> | undefined;
    if (set) {
      prefs.write(set);
      await frame();
      if (typeof input.tint === "string" || input.tint == null)
        flashSettings(Object.keys(set), input.tint as string | undefined);
    }
    const rows = prefs.read();
    return { settings: set ? rows.filter((r) => r.key in set) : rows };
  }
  const level = input?.level;
  if (route === "ui") return { controls: named(level).map(describe) };
  if (route === "click") {
    const hit = find(input?.selector, level);
    hit.el.click();
    return { clicked: hit.selector };
  }
  if (route === "act") return act(input ?? {});
  if (route === "dialog") return dialog(input ?? {});
  throw Error("Unknown app action");
}

/** Marks a window setting an agent changed, when its control is on screen. */
export const settingFlashes = new EventTarget();
function flashSettings(keys: string[], tint?: string) {
  settingFlashes.dispatchEvent(
    new CustomEvent("flash", { detail: { keys, tint } }),
  );
}

let last = 0;
export async function runAgentRequest(id: number) {
  if (id <= last) return;
  last = id;
  try {
    const command = await send<Command>("agent_bridge", { claim: id });
    const result = await appAction(command, id);
    await send("agent_bridge", { finish: id, result });
  } catch (error) {
    await send("agent_bridge", { finish: id, error: String(error) }).catch(
      () => {
        /* stop or expired */
      },
    );
  }
}
