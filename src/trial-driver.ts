import { send, type Snapshot, type Library, type Take, type Side } from "./api";
export const sleep = (n: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, n));
export const selector = (id: string) => '[data-id="' + id + '"]';
export function check(ok: unknown, msg: string): asserts ok {
  if (!ok) throw Error(msg);
}
export async function wait<T>(
  read: () => T | Promise<T>,
  name: string,
  limit = 12000,
): Promise<NonNullable<T>> {
  const t = performance.now();
  while (performance.now() - t < limit) {
    const x = await read();
    if (x) return x;
    await sleep(45);
  }
  throw Error("Timeout · " + name);
}
export const snap = () => send<Snapshot>("snapshot");
export const until = (name: string, p: (s: Snapshot) => unknown) =>
  wait(async () => {
    const s = await snap();
    return p(s) ? s : null;
  }, name);
export async function click(id: string, shiftKey = false) {
  if (id === "recording-settings" && !document.querySelector(selector(id)))
    await click("menu-Session");
  if (id === "midi-settings" && !document.querySelector(selector(id)))
    await click("menu-File");
  if (
    ["import", "folders", "xml", "linked-libraries"].includes(id) &&
    !document.querySelector(selector(id))
  )
    await click("menu-Library");
  const el = await wait(() => {
    const b = document.querySelector<HTMLButtonElement>(selector(id));
    // An ancestor fieldset can disable a native button even when its own
    // disabled property is false. Wait for the same target as a real press.
    return b?.matches(":enabled") ? b : null;
  }, id);
  if (shiftKey)
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey }));
  else el.click();
  await sleep(120);
}
export function key(k: string) {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: k }));
  window.dispatchEvent(new KeyboardEvent("keyup", { key: k }));
}
export function input(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
export function chooseKey(value: string) {
  const el = document.querySelector<HTMLSelectElement>('select[name="key"]')!;
  Object.getOwnPropertyDescriptor(
    HTMLSelectElement.prototype,
    "value",
  )!.set!.call(el, value);
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
export const lib = () => send<Library>("library");
export const takes = () => send<Take[]>("takes");
export const out = (side: Side, n: number) =>
  document.querySelector(
    '[data-signal="' + side + "." + (n === 1 ? "low" : "fader") + '"] output',
  )?.textContent;
export const ab = (s: Snapshot) => s.view.board.decks.slice(0, 2);
export const area = (selector: string) => {
  const { x, y, width, height } = document
    .querySelector(selector)!
    .getBoundingClientRect();
  return { x, y, width, height };
};
export function layoutCheck() {
  return Object.fromEntries(
    [
      "header",
      ".stacked",
      ".deck.a",
      ".deck.b",
      ".deck.c",
      ".deck.d",
      ".mixer",
      ".crate",
      ".timeline",
      ".channelGain",
      ".instruments",
      ".helpers",
      ".loopPads",
      ".filters",
    ].flatMap((q) => {
      const el = document.querySelector(q);
      return el
        ? [
            [
              q,
              {
                ...area(q),
                extraWidth: el.scrollWidth - el.clientWidth,
                extraHeight: el.scrollHeight - el.clientHeight,
              },
            ],
          ]
        : [];
    }),
  );
}
export async function live(i: Side, k: string, v = 0) {
  const d = (await snap()).view.board.decks[i];
  await send("control", {
    change: { side: i, id: d.id, rev: d.rev, op: k, value: v },
  });
}
// Demo loads may lift a closed channel. Set the headphone route
// explicitly, as a DJ would, before measuring a silent master.
export async function cueSecondDeck() {
  await live(1, "fader", 0);
  if (!(await snap()).view.phones.cue[1]) await click("cue1");
  await until(
    "only headphones",
    (s) => s.view.phones.cue[1] && s.view.board.decks[1].fader === 0,
  );
}
// Compare the original WAV sum and exact stop samples without master
// processing. In a room the host sets the shared bus for both readers.
export async function referenceMix(host = true) {
  const controls = [
    "rider",
    "upward",
    "compressor",
    "limiter",
    "multiband",
    "clip",
    "headroom",
  ] as const;
  if (host) {
    for (const control of controls) await live(0, control, 0);
  }
  await until("unprocessed reference mix", (s) => {
    const bus = s.view.board.output;
    return !!bus && controls.every((k) => !bus[k]);
  });
}
export async function rowMenu(row: Element) {
  row.dispatchEvent(
    new MouseEvent("contextmenu", {
      button: 2,
      cancelable: true,
      bubbles: true,
    }),
  );
  return wait(
    () =>
      document.querySelector<HTMLDialogElement>(
        'dialog[aria-label="Track actions"][open]',
      ),
    "track menu",
  );
}
export async function loadRow(i: Side, id: string, scope = "") {
  const row = await wait(
    () => document.querySelector(scope + '.song[data-track="' + id + '"]'),
    "track row " + i,
  );
  const menu = await rowMenu(row);
  const load = await wait(
    () =>
      menu.querySelector<HTMLButtonElement>('[data-load="' + i + '"]:enabled'),
    "load action " + i,
  );
  load.click();
  await wait(() => !menu.open, "menu closed");
}
// The group room must start its clock before the other window can join.
export async function invitePeer(mode: "pair" | "room" = "pair") {
  if (mode === "room") {
    await send("room", { ip: "127.0.0.1", name: "Host" });
    await until("room clock", (s) => s.room?.online && s.room.role === "dj-1");
  } else await send("host", { ip: "127.0.0.1" });
  await send("qa_invite");
}

// Each trial keeps its own waiting period and diagnostic.
export const joinPeer = () =>
  send("qa_join")
    .then(() => true)
    .catch(() => false);

export async function visitEntry(index: number, side?: Side) {
  const heading = await wait(
    () => document.querySelector<HTMLElement>(selector("entry-details")),
    "entry list",
  );
  if (!heading.closest("details")?.open) heading.click();
  if (side != null) await click("entries" + side);
  const menu = await wait(
    () => {
      const el = document.querySelector<HTMLSelectElement>(
        selector("deck-entry"),
      );
      return el?.querySelector('option[value="' + index + '"]') ? el : null;
    },
    "entry " + (index + 1),
  );
  menu.value = String(index);
  const time = menu.selectedOptions[0].text.split(" · ")[0];
  menu.dispatchEvent(new Event("change", { bubbles: true }));
  // The engine can finish a seek between paints. Wait until the screen shows
  // the selected entry before marking that position as a favorite.
  await wait(
    () =>
      document.querySelector(selector("replay-clock"))?.textContent === time,
    "review clock at " + time,
  );
}

export const harness = {
  visitEntry,
  loadRow,
  lib,
  snap,
  until,
  click,
  sleep,
  wait,
  input,
  takes,
  live,
  referenceMix,
  layoutCheck,
};

export type Report = Record<string, unknown>;
