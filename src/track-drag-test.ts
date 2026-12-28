import { readMeter } from "./meters-test";
import { openLibraries } from "./tree-test";
import { blank, send } from "./api";
import type { harness } from "./trial";

function check(value: unknown, why: string): asserts value {
  if (!value) throw new Error(why);
}

export async function checkLinkedDrag(
  review: boolean,
  notes: Record<string, unknown>,
  h: typeof harness,
  shot: (name: string) => Promise<void>,
) {
  const { wait, until, live, loadRow, snap, lib, input, click } = h;
  const pane = '[data-pane="0"] ';
  const tree = pane + '[data-source="rk-list-1"]';
  const list = () =>
    Array.from(document.querySelectorAll<HTMLElement>(pane + ".song"));
  const marks = () =>
    list()
      .map((row) => row.dataset.position)
      .join();
  const extras = () =>
    list()
      .filter((row) => row.dataset.addition)
      .map((row) => row.dataset.position)
      .join();
  const actual = () =>
    list()
      .map((row) => row.dataset.track)
      .join();
  await wait(
    () => document.querySelector(pane + '[data-source="xml"]'),
    "linked library",
  );
  await openLibraries();
  const source = await wait(
    () => document.querySelector<HTMLElement>(tree),
    "linked playlist name",
  );
  check(
    (await lib()).catalog?.playlists.length === 0,
    "must not require a local playlist",
  );
  const otherPane = '[data-pane="1"] ';
  const numbered = (which: string) =>
    get(which + ".songHead").firstElementChild?.textContent?.trim() === "#";
  check(
    numbered(pane) && numbered(otherPane) !== review,
    "position column order or saved preference",
  );
  if (review) {
    source.click();
    const id = (await lib()).catalog?.additions?.[0]?.rows[0].id;
    check(id, "local copy missing after restart");
    await wait(
      () => actual() === ["rb:2", "rb:1", id, "rb:2", "rb:4", id].join(),
      "anchored placement after source refresh",
    );
    check(extras() === "3,6", "only local rows should have markers");
    notes.afterRefresh = marks();
    await shot("playlist-restart");
    source.dispatchEvent(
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
      "editable copy",
    );
    await wait(
      () => actual() === copy.ids.join(),
      "independent copy including additions",
    );
    check(
      copy.ids.length === 6 &&
        copy.ids[2] === id &&
        copy.ids[5] === id &&
        copy.ids[0] === copy.ids[3],
      "copy lost a repeat",
    );
    notes.copy = copy.ids;
    for (const i of [2, 4]) {
      const size = list().length;
      list()[i].dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
        }),
      );
      await click("remove-addition");
      await wait(() => list().length === size - 1, "remove exact occurrence");
    }
    check(
      !(await lib()).catalog?.additions?.length &&
        actual() ===
          [copy.ids[0], copy.ids[1], copy.ids[3], copy.ids[4]].join() &&
        (await lib()).catalog?.playlists[0].ids.length === 6,
      "removal changed source rows",
    );
    notes.afterRemoval = actual();
    return;
  }
  get(pane + '[data-source="all"]').click();
  await loadRow(1, "rb:3", pane);
  const ready = await until(
    "resolved third file",
    (s) => s.view.board.decks[1].length,
  );
  const id = ready.view.board.decks[1].id;
  await live(1, "fader", 0);
  await live(1, "play", 1);
  const playing = await until(
    "meter on closed channel",
    (s) =>
      s.view.board.decks[1].playing &&
      (s.view.levels.pre_fader?.[1] ?? 0) > 0.1 &&
      s.view.levels.b === 0 &&
      s.view.levels.master === 0,
  );
  const meter = get(".channel.b .vu");
  await wait(
    () =>
      Number(meter.getAttribute("aria-valuenow")) > 0 &&
      readMeter("b").fill > 0,
    "animated input meter",
  );
  notes.meter = {
    channel: playing.view.levels.pre_fader?.[1],
    post: playing.view.levels.b,
    master: playing.view.levels.master,
    display: readMeter("b"),
  };
  await live(1, "fader", 1);
  await until(
    "audible deck",
    (s) => s.view.levels.b > 0.1 && s.view.levels.master > 0,
  );
  const title = () => get(".deck.b h2");
  const name = get(tree + " span");
  const drag = start(title());
  check(
    drag.ok && drag.over(name) && name.closest(".dropping"),
    "title to linked name",
  );
  await shot("playlist-target");
  drag.drop(name);
  await wait(
    () => document.querySelector(pane + '[data-list="rk-list-1"] .listLocal'),
    "addition indicator",
  );
  get(tree).click();
  await wait(
    () => actual() === ["rb:1", "rb:2", "rb:2", id].join() && extras() === "4",
    "append by name",
  );
  const other = get('[data-pane="1"] [data-source="rk-list-1"]');
  other.click();
  await wait(
    () =>
      document.querySelectorAll('[data-pane="1"] .song[data-addition]')
        .length === 1,
    "second pane",
  );
  const activeDrag = start(title());
  const selected = get(tree);
  const target = selected.closest(".playlistItem.chosen");
  check(
    target && activeDrag.over(selected),
    "selected playlist accepts a track",
  );
  check(
    getComputedStyle(target, "::before").borderLeftStyle === "solid",
    "selected playlist has a visible drop outline",
  );
  selected.dispatchEvent(new DragEvent("dragleave", { bubbles: true }));
  check(!target.classList.contains("dropping"), "drop highlight cleared");
  activeDrag.drop(list()[2], 0.2);
  await click("skip-duplicates");
  check(list().length === 4, "skip added a duplicate");
  start(title()).drop(list()[2], 0.2);
  await click("add-duplicates");
  await wait(
    () =>
      actual() === ["rb:1", "rb:2", id, "rb:2", id].join() &&
      extras() === "3,5",
    "place before duplicate",
  );
  get(pane + '[data-id="sort-title"]').click();
  await wait(() => marks() !== "1,2,3,4,5", "title sort");
  check(extras() === "3,5", "lost positions when sorting");
  const search = get<HTMLInputElement>(pane + 'input[aria-label="Search"]');
  input(search, "Meridian");
  await wait(() => marks() === "3,5", "stable positions when filtered");
  input(search, "");
  get(pane + '[data-id="sort-order"]').click();
  await wait(() => marks() === "1,2,3,4,5", "return to playlist order");
  start(list()[2]).drop(list()[0], 0.1);
  await wait(() => extras() === "1,5", "move local addition");
  start(list()[0]).drop(list()[3], 0.15);
  await wait(() => extras() === "3,5", "move back before second duplicate");
  await live(1, "fader", 0);
  await until(
    "quiet output",
    (s) =>
      s.view.levels.master === 0 && (s.view.levels.pre_fader?.[1] ?? 0) > 0.1,
  );
  await shot("playlist-linked");
  const end = (await snap()).view.board.decks[1];
  check(
    end.id === id &&
      end.playing &&
      end.starts === 1 &&
      end.pos > playing.view.board.decks[1].pos,
    "drop interrupted playback",
  );
  check((await lib()).songs.length === 1, "prepared unused music");
  notes.playing = id;
  notes.starts = end.starts;
  notes.additions = extras();
  notes.runningOrder = marks();
  get(otherPane + '[data-id="columns"]').click();
  await click("field-order");
  await click("close-columns");
  check(
    numbered(pane) &&
      !numbered(otherPane) &&
      document.querySelector(otherPane + ".addedInline"),
    "disabling position in a single pane",
  );
  await live(1, "pause", 0);
}
function get<T extends HTMLElement = HTMLElement>(selector: string) {
  const el = document.querySelector<T>(selector);
  check(el, "Missing " + selector);
  return el;
}

// Exercise WebView2's real app handlers without moving the Windows cursor.
// Capture exactly the bitmap handed to setDragImage separately from the
// app window. An OS-composited drag ghost is outside the WebView surface.
function start(target: HTMLElement) {
  const transfer = new DataTransfer();
  let image = "";
  transfer.setDragImage = (el) => {
    check(el instanceof HTMLCanvasElement, "Missing drag image");
    image = el.toDataURL();
  };
  const event = (type: string, node: HTMLElement, fraction = 0.5) => {
    const r = node.getBoundingClientRect();
    return node.dispatchEvent(
      new DragEvent(type, {
        dataTransfer: transfer,
        bubbles: true,
        cancelable: true,
        clientX: r.x + r.width / 2,
        clientY: r.y + r.height * fraction,
      }),
    );
  };
  target.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
  );
  const ok = event("dragstart", target);
  const over = (node: HTMLElement, fraction = 0.5) =>
    !event("dragover", node, fraction);
  return {
    ok,
    image,
    over,
    drop(node: HTMLElement, fraction = 0.5) {
      check(over(node, fraction), "Drop target unavailable " + node.className);
      check(!event("drop", node, fraction), "Drop ignored");
      event("dragend", target);
    },
  };
}
export async function checkDrag(
  notes: Record<string, unknown>,
  h: typeof harness,
  mark: (name: string) => Promise<void>,
) {
  const { lib, click, live, until, wait, input, sleep, snap } = h;
  const deck = (i: number) => '.deck[aria-label="Deck ' + i + '"] ';
  const head = (i: number) => get(deck(i) + ".deckHead");
  const first = '[data-pane="0"] ';
  const listRows = () =>
    Array.from(document.querySelectorAll<HTMLElement>(first + ".song"));
  const chosen = (key: string) => get(first + '[data-source="' + key + '"]');
  const row = (id: string) => get(first + '.song[data-track="' + id + '"]');
  await click("import");
  const file = await wait(
    async () => (await lib()).songs.find((t) => t.title === "Glass Meridian"),
    "tagged import",
  );
  const { demos } = await lib();
  const [a, b, c] = demos;
  await send("playlist", {
    action: "create",
    name: "Night rotation",
    ids: [a, b, c],
  });
  const key = await wait(
    async () =>
      (await lib()).catalog?.playlists.find((l) => l.name === "Night rotation")
        ?.key,
    "new playlist",
  );
  const side = first + '[data-list="' + key + '"]';
  await wait(() => document.querySelector(side), "tree refreshed");
  chosen("all").click();
  await wait(
    () => listRows().some((el) => el.dataset.track === file.id),
    "local row",
  );
  const source = row(file.id);
  source.scrollIntoView({ block: "nearest" });
  const libraryDrag = start(source);
  check(
    libraryDrag.ok && libraryDrag.image.length > 1000,
    "missing title and artist card",
  );
  notes.card = libraryDrag.image;
  check(libraryDrag.over(head(3)), "Could not highlight deck 3");
  await wait(
    () => document.querySelector(deck(3).trim() + ".over"),
    "deck outline",
  );
  const ring = getComputedStyle(get(deck(3)), "::after");
  const widths = [
    ring.borderTopWidth,
    ring.borderBottomWidth,
    ring.borderLeftWidth,
    ring.borderRightWidth,
  ].map(parseFloat);
  const r = get(deck(3)).getBoundingClientRect();
  const scale = window.devicePixelRatio;
  notes.ring = {
    widths,
    scale,
    color: ring.borderTopColor,
    bounds: [r.left, r.top, r.right, r.bottom].map((p) =>
      Math.round(p * scale),
    ),
  };
  await mark("deck-outline");
  check(
    widths.every(
      (v) => v === widths[0] && Math.round(v * scale) >= Math.floor(2 * scale),
    ) &&
      ring.pointerEvents === "none" &&
      ring.position === "absolute",
    "partial outline",
  );
  libraryDrag.drop(head(3));
  await until(
    "drag loaded exact edit",
    (s) => s.view.board.decks[2].id === file.id && s.view.board.decks[2].length,
  );
  await wait(
    () =>
      document.querySelector<HTMLImageElement>(deck(3) + ".deckCover")
        ?.naturalWidth,
    "embedded sleeve",
  );
  check(!document.querySelector(".deck[data-track-hover]"), "ring left behind");
  check(!start(get(deck(3) + ".eject")).ok, "drag started from Eject");
  const title = start(get(deck(3) + "h2"));
  check(
    title.ok && title.image === libraryDrag.image && !title.over(head(3)),
    "title card or same-deck reload",
  );
  get(side).scrollIntoView({ block: "nearest" });
  title.drop(chosen(key));
  const saved = async (expected: string[]) => {
    await wait(
      async () =>
        (await lib()).catalog?.playlists
          .find((l) => l.key === key)
          ?.ids.join() === expected.join(),
      "playlist order " + expected.map((id) => id.slice(0, 4)).join(),
    );
  };
  await saved([a, b, c, file.id]);
  const grabDemo = start(row(a));
  grabDemo.drop(head(1));
  await until(
    "other deck loaded",
    (s) => s.view.board.decks[0].id === a && s.view.board.decks[0].length,
  );
  check(
    !document.querySelector(deck(1) + ".deckCover"),
    "unrelated cover on bare WAV",
  );
  for (const i of [0, 2] as const) {
    await live(i, "lock", 1);
    await live(i, "sync", 1);
  }
  await until("toggles active", (s) =>
    [0, 2].every(
      (i) => s.view.board.decks[i].lock && s.view.board.decks[i].sync,
    ),
  );
  const rail = get<HTMLSelectElement>(deck(3) + ".tempoRail select");
  check(
    Array.from(rail.options, (o) => o.value).join() === "6,10,12,16,100" &&
      rail.value === "6",
    "tempo choices",
  );
  rail.value = "100";
  rail.dispatchEvent(new Event("change", { bubbles: true }));
  await until("wide range", (s) => s.view.board.decks[2].range === 100);
  await live(2, "pitch", -100);
  await live(2, "play", 1);
  await live(0, "play", 1);
  const held = await until(
    "zero speed",
    (s) =>
      s.view.board.decks[2].playing &&
      s.view.board.decks[0].playing &&
      s.view.board.decks[2].pitch === -100,
  );
  await sleep(180);
  const still = await snap();
  // Deck 3 starts with its channel closed. Deck 1 takes over when its
  // open channel starts. Zero must survive that transition in the queue.
  check(
    held.view.board.tempo_master === 0 &&
      held.view.board.decks[0].held_bpm === 0,
    "lost stopped master on handoff",
  );
  for (const i of [0, 2])
    check(
      still.view.board.decks[i].pos === held.view.board.decks[i].pos,
      "moving at zero",
    );
  await live(0, "range", 100);
  await live(0, "pitch", -100);
  await until(
    "pickup at zero speed",
    (s) =>
      s.view.board.decks[0].pitch === -100 &&
      s.view.board.decks[0].held_bpm == null,
  );
  await live(0, "pitch", 100);
  await until(
    "two times",
    (s) => s.view.board.decks[2].pos > held.view.board.decks[2].pos + 4000,
  );
  await live(0, "pitch", 0);
  await live(2, "fader", 1);
  for (const style of [".follow.lit", ".lockSwitch.lit"]) {
    const colors = [1, 3].map(
      (i) => getComputedStyle(get(deck(i) + style)).color,
    );
    check(colors[0] === colors[1], "different toggle colors " + style);
  }
  chosen(key).click();
  const rows = async (order: string[]) => {
    await saved(order);
    await wait(
      () =>
        listRows()
          .map((r) => r.dataset.track)
          .join() === order.join(),
      "view updated",
    );
  };
  await rows([a, b, c, file.id]);
  const headerDrag = start(head(3));
  check(headerDrag.over(row(b), 0.2), "upper position");
  await wait(
    () => document.querySelector(first + ".insertionLine"),
    "insertion marker",
  );
  await mark("playlist-insert");
  headerDrag.drop(row(b), 0.2);
  await click("add-duplicates");
  await rows([a, file.id, b, c, file.id]);
  check(!document.querySelector(".insertionLine"), "marker stayed after drop");
  start(listRows()[4]).drop(row(b), 0.75);
  await rows([a, file.id, b, file.id, c]);
  start(row(a)).drop(chosen(key));
  await rows([file.id, b, file.id, c, a]);
  const search = get<HTMLInputElement>(first + 'input[aria-label="Search"]');
  input(search, "Glass Meridian");
  await wait(() => listRows().length === 2, "duplicate filter");
  start(get(deck(1) + ".tempo")).drop(listRows()[1], 0.25);
  await click("add-duplicates");
  await saved([file.id, b, a, file.id, c, a]);
  input(search, "");
  await rows([file.id, b, a, file.id, c, a]);
  get(first + '[data-id="sort-title"]').click();
  await wait(() => listRows()[0].dataset.track === b, "title sort");
  start(get(deck(3) + "h2")).drop(row(b), 0.75);
  await click("add-duplicates");
  const final = [file.id, b, file.id, a, file.id, c, a];
  await rows(final);
  const end = await snap();
  check(
    end.view.board.decks[0].starts === 1 &&
      end.view.board.decks[2].starts === 1 &&
      end.view.board.decks[1].id === blank &&
      end.view.board.decks[3].id === blank,
    "playlist drag affected transport",
  );
  await mark("deck-art");
  notes.ordered = final;
  listRows()[2].dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
    }),
  );
  await click("remove-from-list");
  const remaining = [file.id, b, a, file.id, c, a];
  await rows(remaining);
  notes.afterRemoval = remaining;
  notes.sleeve = file.id;
  notes.wide = true;
  notes.moves = 6;
  const playing = (await snap()).view.board.decks[0];
  start(row(b)).drop(head(1));
  await wait(
    () => document.querySelector('[data-id="replace-live-0"]'),
    "confirm on live deck",
  );
  const unchanged = (await snap()).view.board.decks[0];
  check(
    unchanged.playing && unchanged.rev === playing.rev,
    "drop stopped the live deck",
  );
  get(deck(1) + '[aria-label="Cancel load"]').click();
  await wait(
    () => !document.querySelector(".liveReplace"),
    "cancel replacement",
  );
  start(row(b)).drop(head(1));
  await click("mute-load-0");
  await until("confirmed muted load", (s) => {
    const d = s.view.board.decks[0];
    return d.id === b && d.length && !d.playing && d.fader === 0;
  });
  await live(2, "pause", 0);
  await send("qa_screen", { width: 1366, height: 768, scale: 1 });
  await sleep(270);
  await mark("deck-compact");
  await click("eject2");
  await wait(
    () => !document.querySelector(deck(3) + ".deckCover"),
    "old cover on cleared deck",
  );
}
