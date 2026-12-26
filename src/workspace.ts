// Desktop acceptance routines. This module is reachable only through an explicit --lab scenario.
import {
  type Snapshot,
  defaultSides as sides,
  letter,
  cssSide,
  send,
  blank,
} from "./api";
import type { harness } from "./trial";

type Report = Record<string, unknown>;
type Driver = typeof harness;
function check(x: unknown, why: string): asserts x {
  if (!x) throw Error(why);
}
function find<T extends HTMLElement = HTMLButtonElement>(q: string): T {
  const node = document.querySelector<T>(q);
  check(node, "Missing " + q);
  return node;
}
const rect = (q: string) => find(q).getBoundingClientRect();
const pane = (n: number) => '[data-pane="' + n + '"] ';
const within = (n: number, q: string) => pane(n) + q;
const count = (n: number) =>
  document.querySelectorAll(within(n, ".song")).length;
const allPanes = () => document.querySelectorAll("[data-pane]").length;
const byId = (id: string) => '[data-id="' + id + '"]';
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
function choose(q: string, value: string) {
  const el = find<HTMLSelectElement>(q);
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
function tap(key: string, shiftKey = false) {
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
function verifyPanes(ids: string[]) {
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

export async function workspace(name: string, notes: Report, h: Driver) {
  const {
    lib,
    snap,
    until,
    click,
    sleep,
    wait,
    input,
    takes,
    live,
    layoutCheck,
  } = h;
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
  if (name === "restore") {
    notes.restored = verifyPanes(ids);
    check(
      find(".grip").getAttribute("aria-valuenow") === "53",
      "split position reset",
    );
    check(
      getComputedStyle(find("main"))
        .getPropertyValue("--d")
        .trim()
        .toUpperCase() === "#FFD265",
      "D accent lost",
    );
    check(find("main").classList.contains("stack"), "lost stacked layout");
    choose('select[aria-label="Decks to link"]', "1");
    await sleep(200);
    choose('select[aria-label="Saved pairs"]', "0");
    const recalled = await until("C and D recalled", (s) => {
      const [a, b, c, d] = s.view.board.decks;
      return (
        a.id === blank &&
        b.id === blank &&
        c.id === ids[2] &&
        d.id === ids[3] &&
        c.length &&
        d.length
      );
    });
    check(
      recalled.view.board.decks
        .slice(2)
        .every((d) => d.pos === d.marks.cue && !d.playing),
      "recalled decks moved",
    );
    notes.cueCD = recalled.view.board.decks.slice(2, 4).map((d) => d.pos);
    const saved = (await takes()).find((t) => t.name !== "example");
    check(saved, "take missing after restart");
    await click("takes");
    await click("open-" + saved.name);
    await until("read-only", (s) => s.review);
    for (const i of sides) {
      await click("entries" + i);
      await click("entry0");
      const shot = await until(
        "audible " + letter(i),
        (s) =>
          s.review?.inspect.sound.decks[i].id === ids[i] &&
          s.review.inspect.row.levels[cssSide(i) as "a" | "b" | "c" | "d"] > 0,
      );
      check(
        !find(byId("play" + i)).matches(":enabled"),
        "Live play active during review",
      );
      let blocked = false;
      try {
        await live(i, "play");
      } catch {
        blocked = true;
      }
      check(blocked, "Live input escaped review");
      notes["first" + letter(i)] = shot.review!.cursor;
    }
    await click("entries2");
    await click("entry0");
    await until("first moment", (s) => s.review?.cursor === notes.first3);
    await click("favorite");
    await click("notes");
    input(
      find<HTMLInputElement>(byId("noteText")),
      "Keep the bass on 1 for the first kick.",
    );
    await click("saveNote");
    await wait(() => !document.querySelector(byId("noteText")), "note closed");
    await click("entry1");
    const later = await until(
      "second moment",
      (s) => s.review && s.review.cursor > Number(notes.first3),
    );
    await click("favorite");
    await wait(
      () => document.querySelectorAll(".savedPoint").length === 2,
      "two favorites",
    );
    await tag("FourReplay");
    await click("notes");
    input(
      find<HTMLInputElement>(byId("noteText")),
      "Bring 3 back under the hats.",
    );
    await click("saveNote");
    await wait(
      () => !document.querySelector(byId("noteText")),
      "second note closed",
    );
    await click("notes");
    const savedTexts = Array.from(
      document.querySelectorAll(".noteJump span"),
    ).map((el) => el.textContent);
    check(
      savedTexts[0] === "Keep the bass on 1 for the first kick." &&
        savedTexts[1] === "Bring 3 back under the hats.",
      "notes overwritten",
    );
    await tag("ReplayNotes");
    await click("moment0");
    await until("note jump", (s) => s.review?.cursor === notes.first3);
    await click("favorite");
    await wait(
      () => document.querySelectorAll(".savedPoint.hasNote").length === 1,
      "note kept when unmarked",
    );
    await click("favorite");
    await wait(
      () => document.querySelectorAll(".savedPoint:not(.hasNote)").length === 2,
      "restored favorite",
    );
    await click("notes");
    await click("moment1");
    await until(
      "second favorite",
      (s) => s.review?.cursor === later.review!.cursor,
    );
    notes.moments = [notes.first3, later.review!.cursor];
    await context(".timeline", "Review");
    await click("doneView");
    notes.export = await send("export");
    await click("retry");
    const retry = await until(
      "new offline practice",
      (s) => !s.review && s.record && s.room?.role === "solo",
    );
    check(
      retry.view.board.decks
        .slice(0, 4)
        .every(
          (d, i) => d.id === ids[i] && d.pos === d.marks.cue && !d.playing,
        ),
      "retry cues wrong",
    );
    await sleep(350);
    await click("capture");
    await wait(
      async () =>
        (await takes()).filter((t) => t.name !== "example").length === 2,
      "separate take",
    );
    notes.original = saved.name;
    return;
  }
  check(allPanes() === 2, "opening panes");
  await tag("Empty", 350);
  notes.opening = geometry();
  if (name === "small") {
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
    return;
  }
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
    input(find('input[aria-label="Pane tolerance"]'), String(3 + i));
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
    await click("applyFilters");
    check(count(i) === 1, "pane threshold");
  }
  const before = verifyPanes(ids);
  find(within(0, '[data-source="local"]')).click();
  await wait(() => count(0) === 0 && count(3) === 1, "local library filter");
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
  const channel = (i: number, v: number) =>
    input(find('[data-signal="' + i + '.fader"] input'), String(v));
  for (let p = 1; p <= 100; p++) channel(3, p / 100);
  tap("m", true);
  // The last drag sample should precede the key and the next drag.
  channel(3, 0.65);
  await until(
    "rapid fader motion",
    (s) => Math.abs(s.view.board.decks[3].fader - 0.65) < 1e-5,
  );
  channel(3, 0);
  await until("fader closed", (s) => s.view.board.decks[3].fader === 0);
  notes.dragUpdates = 102;
  // Tests/four.mjs compares the unprocessed sum against the original WAVs.
  // Set up that reference mix explicitly in this isolated lab profile.
  for (const control of [
    "rider",
    "upward",
    "compressor",
    "limiter",
    "multiband",
    "clip",
    "headroom",
  ])
    await live(0, control, 0);
  // The independent PCM comparison starts at the authored cues. Smart
  // preparation may have parked a paused deck at a later phrase.
  for (const i of sides)
    await live(i, "seek", list.songs.find((t) => t.id === ids[i])!.marks.cue);
  await until("four authored cues", (s) =>
    s.view.board.decks
      .slice(0, 4)
      .every(
        (d, i) => d.pos === list.songs.find((t) => t.id === ids[i])!.marks.cue,
      ),
  );
  await click("record");
  await until("recording", (s) => s.record?.[1] && s.record[2]);
  // No intervening paints. D and C must both be selected and D must toggle back off.
  tap("j", true);
  tap("d", true);
  await until("both cues", (s) => s.view.phones.cue[2] && s.view.phones.cue[3]);
  tap("j", true);
  await until("only C", (s) => s.view.phones.cue[2] && !s.view.phones.cue[3]);
  notes.cueBurst = true;
  await click("play0");
  await click("play1");
  tap("a", true);
  await until("C keyboard", (s) => s.view.board.decks[2].playing);
  tap("l", true);
  const ready = await until("four playing", (s) =>
    s.view.board.decks.slice(0, 4).every((d) => d.playing),
  );
  check(ready.view.phones.cue[2], "C cue off");
  await sleep(1100);
  const checkClosed = (s: Snapshot) =>
    s.view.levels.a > 0 &&
    s.view.levels.phones > 0 &&
    s.view.levels.c === 0 &&
    s.view.levels.d === 0;
  await until("isolated C", checkClosed);
  channel(1, 0.5);
  channel(2, 0.75);
  channel(3, 0.25);
  await until("four audible", (s) =>
    [
      s.view.levels.a,
      s.view.levels.b,
      s.view.levels.c,
      s.view.levels.d,
      s.view.levels.master,
      s.view.levels.phones,
    ].every((x) => x > 0),
  );
  notes.stackedZoom = await checkZoom(16);
  await tag("FourPlaying", 1100);
  channel(2, 0);
  await sleep(650);
  channel(2, 0.75);
  await sleep(800);
  const done = await snap();
  check(
    done.view.board.decks
      .slice(0, 4)
      .every((d, i) => d.starts === 1 && d.id === ids[i]),
    "duplicate start",
  );
  for (const i of sides) await click("play" + i);
  await until("paused", (s) => s.view.board.decks.every((d) => !d.playing));
  await click("capture");
  const record = await wait(
    async () => (await takes()).find((t) => t.name !== "example"),
    "four channel save",
  );
  notes.take = record.name;
  check(record.info.wav && record.info.replay, "missing capture");
  await click("viewPrefs");
  await click("view-mix");
  await click("doneView");
  notes.splitZoom = await checkZoom(8);
  await tag("Split");
  await click("viewPrefs");
  await click("view-browse");
  await click("doneView");
  check(!document.querySelector(".zoom"), "Zoom without a detail waveform");
  await tag("Browse");
  await click("viewPrefs");
  await click("view-stack");
  await click("doneView");
  verifyPanes(ids);
  choose('select[aria-label="Decks to link"]', "1");
  await sleep(220);
  await click("link");
  const links = await wait(async () => (await lib()).links[0], "saved C / D");
  check(links.ids.join(" ") === ids.slice(2).join(" "), "wrong pair");
  notes.paired = links.ids;
}

export async function shared(name: string, notes: Report, h: Driver) {
  const host = name === "quad-host";
  const { lib, until, click, sleep, wait, live, snap, input } = h;
  const list = await lib();
  if (host) {
    await send("host", { ip: "127.0.0.1" });
    await send("qa_invite");
  } else
    await wait(
      () =>
        send("qa_join")
          .then(() => true)
          .catch(() => false),
      "friend invitation",
      30000,
    );
  const initial = await until(
    "connected",
    (s) => s.room?.online && s.room.role === (host ? "host" : "friend"),
  );
  check(
    initial.view.board.decks.every((d) => d.id === blank),
    "room inherited decks",
  );
  notes.actor = initial.room?.role;
  const mine = host ? ([0, 2] as const) : ([1, 3] as const);
  await sleep(800);
  for (const i of mine) {
    await h.loadRow(i, list.demos[i]);
    await until("load " + letter(i), (s) => s.view.board.decks[i].length);
  }
  const loaded = await until("four ready", (s) =>
    s.view.board.decks
      .slice(0, 4)
      .every((d, i) => d.id === list.demos[i] && d.length),
  );
  check(
    loaded.view.board.decks
      .slice(0, 4)
      .every((d, i) => d.owner === (i % 2 ? "friend" : "host")),
    "owner mismatch",
  );
  notes.before = loaded.view.board.decks.slice(0, 4).map((d) => d.owner);
  const q = 'input[aria-label="Search"]';
  if (host) input(find(q), "orchard");
  const cued = host ? 2 : 3;
  await click("cue" + cued);
  const ready = await until("local headphones", (s) => s.view.phones.cue[cued]);
  check(ready.view.phones.cue.filter(Boolean).length === 1, "cue shared");
  notes.take = await send<string>("start", { wav: true, replay: true });
  await sleep(2300);
  for (const i of mine) await click("play" + i);
  const playing = await until("four playing", (s) =>
    s.view.board.decks.slice(0, 4).every((d) => d.playing),
  );
  check(
    playing.view.board.decks.slice(0, 4).every((d) => d.starts === 1),
    "duplicate play",
  );
  check(
    find<HTMLInputElement>(q).value === (host ? "orchard" : ""),
    "search left computer",
  );
  check(
    !find(byId(host ? "play3" : "play2")).matches(":enabled"),
    "wrong owner controls active",
  );
  if (host) await live(2, "fader", 0.75);
  else {
    await live(1, "fader", 0.5);
    await live(3, "fader", 0.25);
  }
  const heard = await until(
    "all gains",
    (s) =>
      s.view.board.decks
        .slice(0, 4)
        .every((d, i) => d.fader === [1, 0.5, 0.75, 0.25][i]) &&
      s.view.levels.c > 0 &&
      s.view.levels.d > 0,
  );
  notes.heard = heard.view.levels;
  notes.cue = heard.view.phones.cue;
  await sleep(1100);
  if (!host) await live(3, "offer", 1);
  else {
    await until("live offer", (s) => s.view.board.decks[3].offered);
    await live(3, "claim");
  }
  await until("accepted", (s) => s.view.board.decks[3].owner === "host");
  if (host) await live(3, "fader", 0.625);
  await until("D moved by host", (s) => s.view.board.decks[3].fader === 0.625);
  await sleep(1000);
  const done = await snap();
  check(
    done.view.board.decks
      .slice(0, 4)
      .every(
        (d, i) =>
          d.playing &&
          d.id === list.demos[i] &&
          d.starts === 1 &&
          d.pos > playing.view.board.decks[i].pos,
      ),
    "deck interrupted by handoff",
  );
  check(done.room?.missed === 0, "missed move");
  notes.late = done.late;
  notes.rtt = done.room.rtt_ms;
  notes.after = done.view.board.decks.slice(0, 4).map((d) => d.owner);
  notes.starts = done.view.board.decks.slice(0, 4).map((d) => d.starts);
  notes.ids = done.view.board.decks.slice(0, 4).map((d) => d.id);
  await send("stop");
  await sleep(1000);
  // Keep all transports running while switching sound and arming a fresh take.
  const selector = byId("color-fx");
  function pickColor(value: string) {
    find(selector).click();
    find('[data-color-choice="' + value + '"]').click();
  }
  if (host) pickColor("dub_echo");
  await until("shared echo", (s) => s.view.board.fx === "dub_echo");
  if (!host) await live(1, "color", -0.68);
  await until(
    "deck 2 echo",
    (s) => Math.abs(s.view.board.decks[1].color + 0.68) < 0.0001,
  );
  await wait(
    () => find<HTMLButtonElement>(selector).disabled === host,
    "protect live Color",
  );
  await sleep(1100);
  notes.fxTake = await send<string>("start", { wav: true, replay: true });
  await sleep(1600);
  if (!host) pickColor("pitch");
  await until("friend changes effect", (s) => s.view.board.fx === "pitch");
  if (host) await live(2, "color", 0.25);
  const fx = await until(
    "both pitch controls",
    (s) => s.view.board.decks[2].color === 0.25,
  );
  check(
    fx.view.board.decks.slice(0, 4).every((d) => d.playing && d.starts === 1),
    "FX interrupted transport",
  );
  await wait(
    () => find<HTMLButtonElement>(selector).disabled,
    "both DJs using Color",
  );
  notes.activeColor = fx.view.board.decks.slice(0, 4).map((d) => d.color);
  await sleep(3750);
  await live(host ? 2 : 1, "color", 0);
  await until("both dry", (s) =>
    s.view.board.decks.every((d) => d.color === 0),
  );
  await wait(
    () => !find<HTMLButtonElement>(selector).disabled,
    "selector unlocked",
  );
  if (host) pickColor("filter");
  await until("dry filter restored", (s) => s.view.board.fx === "filter");
  await sleep(600);
  const end = await snap();
  check(
    !end.room?.missed &&
      end.view.board.decks.slice(0, 4).every((d) => d.starts === 1),
    "missed FX move or double start",
  );
  await send("stop");
  await sleep(900);
}
