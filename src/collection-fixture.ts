import type { harness } from "./trial";

export function check(x: unknown, why: string): asserts x {
  if (!x) throw Error(why);
}
export function find<T extends HTMLElement = HTMLButtonElement>(q: string): T {
  const el = document.querySelector<T>(q);
  check(el, "missing " + q);
  return el;
}
export function right(q: string) {
  const e = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
  });
  find(q).dispatchEvent(e);
  check(e.defaultPrevented, "context not handled " + q);
}
export function choose(q: string, v: string) {
  const el = find<HTMLSelectElement>(q);
  el.value = v;
  check(el.value === v, "missing choice " + v);
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
export function findAll<T extends HTMLElement = HTMLElement>(q: string) {
  return [...document.querySelectorAll<T>(q)];
}

export const first = '[data-pane="0"] ';

export async function prepareCollection(
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { click, sleep, wait, until, loadRow, lib, live } = h;
  const charts: Record<string, unknown> = {};
  notes.charts = charts;
  async function tag(label: string) {
    await sleep(480);
    charts[label] = { at: Date.now(), boxes: h.layoutCheck() };
    await sleep(510);
  }
  const close = async () => {
    find('dialog[open] button[aria-label="Close"]').click();
    await wait(() => !document.querySelector("dialog[open]"), "closed");
  };
  const data = await lib();
  if (!document.querySelector(first + '[data-id="sort-plays"]')) {
    find(first + '[data-id="columns"]').click();
    await click("field-plays");
    await click("close-columns");
  }
  const pad = (slot: number, shift = false) => click("pad-0-" + slot, shift);
  const seek = async (pos: number) => {
    await live(0, "seek", pos);
    await until(
      "seek " + pos,
      (s) => Math.abs(s.view.board.decks[0].pos - pos) < 0.05,
    );
  };
  const mode = async (bank: string) => {
    await click("mode-0-" + bank);
    await wait(
      () => document.querySelector(".deck.a .bank." + bank),
      "mode " + bank,
    );
  };
  const loaded = async (id: string) => {
    await loadRow(0, id, first);
    await until(
      "loaded",
      (s) => s.view.board.decks[0].id === id && s.view.board.decks[0].length,
    );
    await wait(
      () => document.querySelector(first + '.song.loaded[data-loaded="1"]'),
      "highlight",
    );
  };
  return { h, notes, tag, close, data, pad, seek, mode, loaded };
}

export type Trial = Awaited<ReturnType<typeof prepareCollection>>;
