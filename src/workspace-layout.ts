// Desktop acceptance routines. This module is reachable only through an explicit --lab scenario.
import { defaultSides as sides, letter, cssSide, blank } from "./api";
import type { harness } from "./trial";
import { changeChoices } from "./control-choices";

export type Report = Record<string, unknown>;
export type Driver = typeof harness;
export function check(x: unknown, why: string): asserts x {
  if (!x) throw Error(why);
}
export function find<T extends HTMLElement = HTMLButtonElement>(q: string): T {
  const node = document.querySelector<T>(q);
  check(node, "Missing " + q);
  return node;
}
const rect = (q: string) => find(q).getBoundingClientRect();
export const pane = (n: number) => '[data-pane="' + n + '"] ';
const within = (n: number, q: string) => pane(n) + q;
const count = (n: number) =>
  document.querySelectorAll(within(n, ".song")).length;
export const allPanes = () => document.querySelectorAll("[data-pane]").length;
export const byId = (id: string) => '[data-id="' + id + '"]';
const results = () =>
  sides.map((i) => ({
    search: find<HTMLInputElement>(within(i, 'input[aria-label="Search"]'))
      .value,
    row: find(within(i, ".song")).dataset.track,
    count: count(i),
    key: find<HTMLButtonElement>(within(i, 'button[aria-label="Key"]')).value,
    bpm: find<HTMLInputElement>(within(i, 'input[aria-label="Target BPM"]'))
      .value,
    tolerance: find<HTMLSelectElement>(
      within(i, 'select[aria-label="BPM tolerance"]'),
    ).value,
  }));
export function choose(q: string, value: string) {
  const el = find<HTMLSelectElement>(q);
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
export function tap(key: string, shiftKey = false) {
  for (const n of ["keydown", "keyup"])
    window.dispatchEvent(new KeyboardEvent(n, { key, shiftKey }));
}
function arrow(q: string, key: string) {
  find(q).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}
export function geometry() {
  const all = Array.from(
    document.querySelectorAll<HTMLElement>(
      "header,.wave.wideWave,.deck,.deckBody,.instruments,.timingLine,.bank,.bankModes,.bankKeys,.transport,.loopPads,.helpers,.markPads,.bendRow,.tempoToggles,.follow,.tempoRail,.mixer,.channel,.monitor,.crate,.shelf,.filters,.browserTools,footer",
    ),
  );
  const overflow = all.flatMap((el) => {
    const box = el.getBoundingClientRect(),
      w = el.scrollWidth - el.clientWidth,
      h = el.scrollHeight - el.clientHeight;
    return w > 2 ||
      h > 2 ||
      box.bottom > innerHeight + 1 ||
      box.right > innerWidth + 1
      ? [
          {
            node: el.className || el.localName,
            w,
            h,
            x: Math.round(box.x),
            y: Math.round(box.y),
            right: Math.round(box.right),
            bottom: Math.round(box.bottom),
          },
        ]
      : [];
  });
  const rows = Array.from(document.querySelectorAll(".wideWave"), (e) =>
    e.getBoundingClientRect(),
  );
  check(
    rows.length === 4 &&
      rows.every((r, i) => r.height >= 20 && (!i || r.y >= rows[i - 1].bottom)),
    "Stacked lanes missing or overlapping",
  );
  const [a, b, c, d] = sides.map((i) => rect(".deck." + cssSide(i)));
  check(
    rect("header").bottom <= rows[0].y && rows[3].bottom <= a.y,
    "Menu, waves and decks out of order",
  );
  check(
    a.x === c.x &&
      b.x === d.x &&
      a.y === b.y &&
      c.y === d.y &&
      a.bottom <= c.y &&
      a.right <= b.x,
    "Deck grid",
  );
  check(rect(".crate").y >= d.bottom, "Library covers transport");
  const obscured = Array.from(
    document.querySelectorAll<HTMLElement>(
      ".instruments button,.instruments select,.tempoRail select,.tempoRail input,.channelGain input,.timingLine .markPads button,.channel button,.channel [role=slider],.monitor button,.monitor [role=slider],.filters button,header button,.browserTools button,.browserTools select,footer .zoom button",
    ),
  ).flatMap((el) => {
    const r = el.getBoundingClientRect();
    const container = el.closest(".songs");
    if (container && r.bottom > container.getBoundingClientRect().bottom)
      return [];
    // The menu bar keeps its size while it is folded into Menu.
    if (
      !r.width ||
      !r.height ||
      !el.checkVisibility({ visibilityProperty: true })
    )
      return [];
    const hit = document.elementFromPoint(
      r.x + r.width / 2,
      r.y + r.height / 2,
    );
    return hit && el.contains(hit)
      ? []
      : [el.getAttribute("aria-label") || el.title || el.innerText];
  });
  const meter = rect(".masterScale .vu");
  const fill = rect(".masterScale .vu canvas");
  check(
    meter.height > 9 &&
      Math.abs(fill.top - meter.top) < 0.6 &&
      Math.abs(fill.bottom - meter.bottom) < 0.6,
    "master scale shifted relative to dB labels",
  );
  return {
    viewport: [innerWidth, innerHeight],
    overflow,
    obscured,
    masterPixels: meter.height,
    fillOffset: fill.top - meter.top,
  };
}
const terms = ["orchard", "wire", "rain", "apricot"];
export function verifyPanes(ids: string[]) {
  check(allPanes() === 4, "four panes");
  const state = results();
  for (const i of sides) {
    const x = state[i];
    check(
      x.count === 1 &&
        x.row === ids[i] &&
        x.search === terms[i] &&
        x.key === (i % 2 ? "7A" : "") &&
        x.bpm === String(171 + i) &&
        x.tolerance === String(3 + i),
      "pane " + (i + 1) + " changed another pane " + JSON.stringify(x),
    );
  }
  return state;
}

export async function prepareWorkspace(notes: Report, h: Driver) {
  const { lib, sleep, layoutCheck, click, wait } = h;
  const list = await lib(),
    ids = list.demos;
  const charts: Record<string, unknown> = {};
  const tag = async (label: string, delay = 720) => {
    await sleep(delay);
    charts[label] = { at: Date.now(), boxes: layoutCheck() };
    await sleep(520);
  };
  notes.charts = charts;
  const checkZoom = async (start: number) => {
    const value = () => Number(find("footer .zoomCount").textContent);
    const verify = (beats: number) => {
      check(
        !document.querySelector(".performance .zoom") &&
          document.querySelectorAll('.wave.detail[data-beats="' + beats + '"]')
            .length === 4 &&
          rect("footer .zoom").top >= rect(".performance").bottom &&
          value() === beats,
        "Zoom must change all four lanes from the footer",
      );
    };
    verify(start);
    for (const direction of ["zoom-in", "zoom-out", "zoom-out", "zoom-in"]) {
      const next = value() * (direction === "zoom-in" ? 0.5 : 2);
      await click(direction);
      verify(next);
    }
    return value();
  };
  const context = async (selector: string, panel: string) => {
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
    });
    find(selector).dispatchEvent(event);
    check(event.defaultPrevented, "missing section menu for " + panel);
    await wait(
      () =>
        document.querySelector(
          byId("options-" + panel) + '[aria-pressed="true"]',
        ),
      "Layout " + panel,
    );
  };
  return { notes, h, list, ids, tag, context, checkZoom };
}
export type Workspace = Awaited<ReturnType<typeof prepareWorkspace>>;

export async function compact({ h, ids, tag, notes }: Workspace) {
  const { click, sleep, until, live } = h;
  await click("panes-quad");
  for (const i of sides) {
    await h.loadRow(i, ids[i]);
    await sleep(100);
  }
  await until("small window load", (s) =>
    s.view.board.decks.slice(0, 4).every((d) => d.length),
  );
  for (const i of sides) await live(i, "seek", 1075210 + i * 33500);
  await click("play0");
  await click("cue1");
  await tag("Compact", 1000);
  notes.compact = geometry();
  for (const i of sides) {
    for (const kind of ["all", "demo"]) {
      const source = find(within(i, '[data-source="' + kind + '"] span'));
      check(
        source.scrollWidth <= source.clientWidth + 1,
        "truncated source " + kind,
      );
    }
  }
}

async function arrangePanes({ click, input, wait }: Driver) {
  const arrange = async (split: string, picks: number[]) => {
    find(byId("panes-" + split)).dispatchEvent(
      new MouseEvent("click", { bubbles: true, shiftKey: true }),
    );
    for (const pick of picks) await click("arrange-" + pick);
  };
  const searches = () =>
    Array.from(
      document.querySelectorAll<HTMLInputElement>(".shelf .search input"),
      (e) => e.value,
    );
  const original = searches();
  input(find<HTMLInputElement>(within(0, ".search input")), "left pane");
  input(find<HTMLInputElement>(within(1, ".search input")), "right pane");
  await arrange("quad", [3, 0]);
  check(
    searches()[3] === "left pane" && searches()[0] === "right pane",
    "placed panes",
  );
  await arrange("splitX", [3, 0]);
  check(
    searches().join() === "left pane,right pane",
    "kept panes in pick order",
  );
  original.forEach((value, i) =>
    input(find<HTMLInputElement>(within(i, ".search input")), value),
  );
  await click("menu-Library");
  const one = [
    ...document.querySelectorAll<HTMLButtonElement>(".menuList button"),
  ].find((t) => t.textContent?.includes("One pane"))!;
  one.click();
  await wait(() => allPanes() === 1, "Menu switch to one pane");
  for (const mode of ["splitX", "splitY", "quad"]) {
    await click("panes-" + mode);
    const n = mode === "quad" ? 4 : 2;
    check(
      allPanes() === n && document.querySelectorAll(".sourceList").length === n,
      "playlist per pane",
    );
    const first = rect(pane(0)),
      second = rect(pane(1));
    check(
      mode === "splitY" ? second.y >= first.bottom : second.x >= first.right,
      "wrong split",
    );
    if (mode === "quad")
      check(
        rect(pane(2)).y >= first.bottom && rect(pane(3)).x >= first.right,
        "wrong grid",
      );
  }
}

async function filterPanes({ input, wait, click }: Driver) {
  for (const i of sides) {
    const search = find<HTMLInputElement>(
      within(i, 'input[aria-label="Search"]'),
    );
    search.focus();
    input(search, terms[i]);
    await wait(() => count(i) === 1, "filter " + i);
    find(within(i, ".filtersButton")).click();
    await wait(
      () =>
        document.querySelector(
          '.filterCard:popover-open [aria-label="Pane BPM"]',
        ),
      "pane options",
    );
    check(!document.querySelector("dialog[open]"), "filter blocked the decks");
    input(find('input[aria-label="Pane BPM"]'), String(171 + i));
    await wait(
      () => document.querySelector('input[aria-label="Pane tolerance"]'),
      "show range after BPM",
    );
    const tolerance = find<HTMLInputElement>(
      'input[aria-label="Pane tolerance"]',
    );
    tolerance.focus();
    input(tolerance, String(3 + i));
    if (i % 2) {
      find(within(i, 'button[aria-label="Pane key"]')).click();
      find(within(i, '.paneKeyField [data-mode="1"]')).click();
      await wait(
        () =>
          document.querySelector(within(i, '.paneKeyField [data-key="7A"]')),
        "exact key",
      );
      find(within(i, '.paneKeyField [data-key="7A"]')).click();
    }
    if (i === 2) {
      tolerance.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await wait(
        () => !document.querySelector(".filterCard:popover-open"),
        "Enter closes filters",
      );
    } else await click("applyFilters");
    check(count(i) === 1, "pane threshold");
  }
}

async function independentSearch({ h, notes }: Workspace) {
  const { wait, input, snap } = h;
  // A fresh demo profile has no local folders. Tempo ladder excludes the
  // four core tracks so this pane should empty while the others stay put.
  find(within(0, '[data-source="practice-tempo"]')).click();
  await wait(() => count(0) === 0 && count(3) === 1, "practice set filter");
  find(within(0, '[data-source="demo"]')).click();
  await wait(() => count(0) === 1 && count(3) === 1, "demo library filter");
  check(
    find(within(3, '[data-source="all"]')).getAttribute("aria-pressed") ===
      "true",
    "pane source changed elsewhere",
  );
  for (const i of [3, 1, 2, 0]) {
    const field = find<HTMLInputElement>(
      within(i, 'input[aria-label="Search"]'),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: String(1 + i), altKey: true }),
    );
    await wait(
      () => document.activeElement === field && field.closest(".current"),
      "Alt pane " + i,
    );
    for (const key of ["1", "a", "x", "Enter"])
      arrow(within(i, 'input[aria-label="Search"]'), key);
    check(document.activeElement !== field, "Enter didn't close search");
  }
  check(
    (await snap()).view.board.decks.every((d) => d.id === blank),
    "typing executed load",
  );
  notes.switchedPanes = [4, 2, 3, 1];
  input(find(within(2, 'input[aria-label="Target BPM"]')), "90");
  await wait(() => count(2) === 0, "negative tempo control");
  check(
    count(0) === 1 && count(1) === 1 && count(3) === 1,
    "filter leaked across panes",
  );
  input(find(within(2, 'input[aria-label="Target BPM"]')), "173");
  await wait(() => count(2) === 1, "restore tempo");
}

export async function arrangeLibrary(trial: Workspace) {
  const { ids, h, notes, tag } = trial;
  const { click, sleep } = h;
  await arrangePanes(h);
  await filterPanes(h);
  const before = verifyPanes(ids);
  await independentSearch(trial);
  const sortState = () =>
    [0, 1, 3].map((i) => find(within(i, ".songHead")).innerHTML).join("|");
  const otherHeads = sortState();
  find(within(2, byId("sort-title"))).click();
  await sleep(200);
  const desc = within(
    2,
    '.songHead [data-id="sort-title"] span:not(.ascending)',
  );
  check(
    document.querySelector(desc) && sortState() === otherHeads,
    "shared sort",
  );
  check(!!document.querySelector(".rowGrip"), "rows not resizable");
  arrow(".rowGrip", "ArrowDown");
  await sleep(250);
  check(find(".rowGrip").getAttribute("aria-valuenow") === "53", "row resize");
  await tag("Tiled");
  await click("panes-one");
  await click("panes-quad");
  arrow(".grip", "ArrowRight");
  await sleep(250);
  check(
    find(".grip").getAttribute("aria-valuenow") === "53",
    "split did not resize",
  );
  notes.independent = verifyPanes(ids);
  check(
    JSON.stringify(notes.independent) === JSON.stringify(before),
    "lost pane criteria",
  );
}

export async function loadDecks({ h, notes, ids }: Workspace) {
  const { sleep, until } = h;
  // Both four-deck scores start at the cues in the WAV manifest.
  changeChoices({ firstAtZero: false, start: "cue" });
  for (const i of sides) {
    const row = find(within(i, ".song"));
    if (i === 2) {
      const transfer = new DataTransfer();
      const target = find(".deck.c");
      row.dispatchEvent(
        new DragEvent("dragstart", { dataTransfer: transfer, bubbles: true }),
      );
      for (const ev of ["dragover", "drop"])
        target.dispatchEvent(
          new DragEvent(ev, {
            dataTransfer: transfer,
            bubbles: true,
            cancelable: true,
          }),
        );
    } else if (i === 3) {
      const field = find<HTMLInputElement>(
        within(i, 'input[aria-label="Search"]'),
      );
      // Keep the original failure case. In a background window, focus
      // followed by blur used to leave the first pane selected.
      field.focus();
      await sleep(180);
      notes.focus = {
        document: document.hasFocus(),
        active: document.activeElement === field,
        deck: document
          .querySelector(".shelf.current")
          ?.getAttribute("data-pane"),
      };
      field.blur();
      check(
        document.querySelector('[data-pane="3"].current'),
        "fourth pane focus lost",
      );
      check(
        find(within(i, ".song.selected")).dataset.track === ids[i],
        "D selection",
      );
      tap("4");
    } else await h.loadRow(i, ids[i], pane(i));
    const loaded = await until(
      "four local edits " + letter(i),
      (s) => s.view.board.decks[i].length,
    );
    check(
      loaded.view.board.decks[i].id === ids[i],
      "wrong edit on " + letter(i),
    );
  }
}

export async function customize({ h, context, notes, tag }: Workspace) {
  const { click } = h;
  await context(".crate", "Library");
  await context(".wideWave", "Waves");
  await context(".mixer", "Mixer");
  await click("options-Decks");
  await context(".mixer", "Mixer");
  await click("pref-alphabetical");
  check(
    [...document.querySelectorAll(".channel")]
      .map((ch) => ch.classList[1])
      .join("") === "abcd",
    "mixer order",
  );
  await context(".deck.a", "Decks");
  await click("pref-mirror");
  await click("pref-flipRows");
  check(
    rect(".deck.d").x < rect(".deck.a").x &&
      rect(".deck.d").y < rect(".deck.a").y,
    "swap axes",
  );
  await click("pref-sync");
  check(
    !document.querySelector(byId("sync0")) &&
      document.querySelector(byId("lock0")),
    "key lock hidden by sync",
  );
  await click("resetView");
  await click("doneView");
  const reset = geometry();
  notes.reset = reset;
  check(
    !reset.overflow.length &&
      !reset.obscured.length &&
      document.querySelector(byId("sync0")),
    "layout reset",
  );
  notes.custom = [
    "context",
    "mixer order",
    "left / right",
    "top / bottom",
    "individual sync",
    "reset",
    "row size",
  ];
  await click("viewPrefs");
  find('[aria-label="Deck 4 Gold"]').click();
  await click("options-Mixer");
  await click("pref-knobs");
  check(!document.querySelector(".channel .rotor"), "linear EQ unavailable");
  await click("pref-knobs");
  await click("options-Waves");
  await click("pref-overview");
  check(!document.querySelector(".overview"), "overview still visible");
  await click("pref-overview");
  await click("options-Decks");
  await tag("Customize");
  await click("doneView");
  await tag("Panes");
  notes.loaded = geometry();
}
