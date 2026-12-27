import { openLibraries } from "./tree-test";
import { send } from "./api";
import { showMissing } from "./missing-tracks";
import type { harness } from "./trial";
import type { Provider } from "./music";

function check(value: unknown, why: string): asserts value {
  if (!value) throw Error(why);
}
export async function checkCollections(
  reopen: boolean,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { lib, snap, until, click, loadRow, wait } = h;
  showMissing(true);
  const notices: string[] = [];
  window.addEventListener("notice", (e) =>
    notices.push((e as CustomEvent).detail),
  );
  notes.notices = notices;
  const flag = (phase: string) => send("qa_phase", { phase, set: true });
  const seen = (phase: string) =>
    wait(() => send<boolean>("qa_phase", { phase }), phase);
  async function shot(phase: string) {
    await flag(phase);
    await seen("seen-" + phase);
  }
  const pane = '[data-pane="0"] ';
  const dialog = 'dialog[open][aria-label="Music libraries"] ';
  const button = (sel: string) =>
    wait(() => document.querySelector<HTMLButtonElement>(sel), sel);
  const close = async () => {
    (await button(dialog + 'button[aria-label="Close"]')).click();
  };
  const source = async (key: string) => {
    await openLibraries('[data-source="' + key + '"]');
    (await button(pane + '[data-source="' + key + '"]')).click();
  };
  const rows = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(pane + ".song"),
      (row) => row.dataset.track!,
    );
  const ordered = (count: number) =>
    wait(
      () => (rows().length === count ? rows() : undefined),
      "playlist of " + count,
    );
  const pair = async (key: Provider) => {
    const raw = await lib();
    return raw.collections?.[key] && raw.catalog?.collections?.[key];
  };
  const linked = async (key: Provider) =>
    wait(() => pair(key), "connected " + key);
  const tracksReady = async (key: Provider) =>
    wait(() => {
      const status = document.querySelector<HTMLElement>(
        '[data-id="' + key + '-count"]',
      );
      const alert = document.querySelector<HTMLElement>(
        dialog + '[role="alert"]',
      );
      if (alert) throw Error(alert.innerText);
      return status?.innerText.includes("tracks");
    }, key + " ready");
  if (reopen) {
    const s = await linked("serato");
    await linked("virtualdj");
    await linked("itunes");
    await source(s.link.lists[0].key);
    notes.updated = (await ordered(5)).map((id) =>
      id.startsWith("serato:missing:") ? "missing" : id,
    );
    await shot("reopened");
    await click("linked-libraries");
    (await button('[data-id="serato-status"] summary')).click();
    await click("serato-remove");
    await click("serato-confirm");
    await wait(
      async () => !(await lib()).catalog?.collections?.serato,
      "withdraw Serato",
    );
    const saved = await lib();
    check(
      saved.catalog?.linked?.lists.length === 1 &&
        saved.collections?.virtualdj?.records === 3,
      "independent links",
    );
    check(
      saved.catalog.playlists[0].ids.length === 4,
      "offline copy lost on disconnect",
    );
    notes.remaining = ["Rekordbox", "VirtualDJ", "iTunes"];
    await shot("unlinked");
    (await button('[data-id="serato-status"] summary')).click();
    await button('[data-id="serato-folder"]');
    await shot("elsewhere");
    await click("serato-find");
    notes.found = (await linked("serato")).link.lists.map((list) =>
      [...(list.folder ?? []), list.name].join(" / "),
    );
    await tracksReady("serato");
    document
      .querySelector('[data-id="serato-status"]')
      ?.scrollIntoView({ block: "center" });
    await shot("found");
    return;
  }

  // Start from an unlinked profile. The linked-libraries menu is only
  // opened below to inspect the result of normal startup discovery.
  await linked("serato");
  await linked("virtualdj");
  const apple = await linked("itunes");
  notes.discovered = true;
  await send("xml", { method: "choose" });
  const first = (await lib()).songs[0]?.id;
  check(first, "initial edit unavailable");
  await click("linked-libraries");
  await tracksReady("serato");
  await tracksReady("virtualdj");
  await tracksReady("itunes");
  const before = await lib();
  check(before.songs.length === 1, "browsing resolved audio eagerly");
  check(
    before.collections?.serato?.missing === 1 &&
      before.collections.virtualdj?.missing === 1,
    "missing rows",
  );
  await shot("linked");
  await close();
  await source(apple.link.lists[0].key);
  const appleRows = await ordered(3);
  check(
    appleRows[0].startsWith("itunes:") &&
      appleRows[0] === appleRows[2] &&
      appleRows[0] !== appleRows[1],
    "Apple playlist order",
  );
  notes.apple = appleRows;
  const crate = (await linked("serato")).link;
  const vinyl = crate.lists[0];
  await source(vinyl.key);
  const [a, b, missing, repeat] = await ordered(4);
  check(
    a === repeat && a !== b && missing.startsWith("serato:missing:"),
    "lost crate order or duplicate",
  );
  await loadRow(0, a, pane);
  const one = (
    await until("first selection", (s) => s.view.board.decks[0].length > 0)
  ).view.board.decks[0];
  check(!one.playing && one.marks.bpm === 174, "Serato speed or state");
  const cabinet = (await linked("virtualdj")).link.lists[0];
  await source(cabinet.key);
  const [c, , same] = await wait(
    () =>
      rows().length === 4 && rows()[0].startsWith("vdj:") ? rows() : undefined,
    "saved list",
  );
  check(c === same, "repeat lost");
  const old = (await lib()).collections!.virtualdj!.epoch;
  await flag("swap");
  await seen("swapped");
  async function refuse() {
    let message = "";
    try {
      await send("native_resolve", { key: c, epoch: old });
    } catch (e) {
      message = String(e);
    }
    check(message, "a stale file resolved");
    return message;
  }
  const changed = await refuse();
  check(changed.includes("changed"), changed);
  check(
    !(await snap()).view.board.decks[1].length,
    "an edit loaded after rejection",
  );
  await click("linked-libraries");
  await click("virtualdj-refresh");
  await wait(
    async () => (await lib()).collections!.virtualdj!.epoch !== old,
    "refresh",
  );
  await tracksReady("virtualdj");
  const obsolete = await refuse();
  check(obsolete.includes("changed"), obsolete);
  notes.refused = 2;
  await close();
  await source(cabinet.key);
  await loadRow(1, c, pane);
  const two = (await until("new edit", (s) => s.view.board.decks[1].length > 0))
    .view.board.decks[1];
  check(!two.playing && two.marks.bpm === 120, "incorrect VirtualDJ tempo");
  const vdj = (await linked("virtualdj")).link;
  const cues = vdj.items[two.id].cues;
  notes.markers = [cues[0].at, cues[1].at, cues[1].end];
  await source(vinyl.key);
  await loadRow(2, b, pane);
  const three = (
    await until("second same title", (s) => s.view.board.decks[2].length > 0)
  ).view.board.decks[2];
  check(three.id !== one.id && !three.playing, "matched by title");
  notes.ids = [one.id, two.id, three.id];
  await send("playlist", {
    action: "additions",
    key: vinyl.key,
    source: crate.file,
    stamp: crate.stamp,
    rows: [{ id: first, near: { row: a, nth: 0, after: true } }],
  });
  check((await ordered(5))[1] === first, "misplaced local addition");
  await shot("shelves");
  (await button(pane + '[data-source="' + vinyl.key + '"]')).dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
    }),
  );
  await click("duplicate-list");
  await click("save-list");
  const copy = await wait(
    async () => (await lib()).catalog?.playlists[0],
    "copy",
  );
  notes.copy = copy.ids;
}
