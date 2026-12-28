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

export const harness = {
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
