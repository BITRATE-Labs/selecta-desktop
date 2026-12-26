// Real WebView controls, the live Rust engine and an isolated local library.
import { openLibraries } from "./tree-test";
import { HZ, defaultSides as sides, letter, cssSide, type Song } from "./api";
import type { harness } from "./trial";
import { displayKey } from "./music";
function check(x: unknown, why: string): asserts x {
  if (!x) throw Error(why);
}
function find<T extends HTMLElement = HTMLButtonElement>(q: string): T {
  const el = document.querySelector<T>(q);
  check(el, "missing " + q);
  return el;
}
function right(q: string) {
  const e = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
  });
  find(q).dispatchEvent(e);
  check(e.defaultPrevented, "context not handled " + q);
}
function choose(q: string, v: string) {
  const el = find<HTMLSelectElement>(q);
  el.value = v;
  check(el.value === v, "missing choice " + v);
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
const row = (t: Song) => '.song[data-track="' + t.id + '"]';
const first = '[data-pane="0"] ',
  second = '[data-pane="1"] ';
export async function collection(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { click, sleep, wait, until, loadRow, lib, snap, input, live } = h;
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
  const pad = (slot: number) => click("pad-0-" + slot);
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
  if (name === "fx") {
    const selector = '[data-id="color-fx"]';
    const choices = [
      "off",
      "filter",
      "space",
      "dub_echo",
      "crush",
      "pitch",
      "noise",
    ];
    check(
      find<HTMLButtonElement>(selector).value === "off",
      "Color FX starts bypassed",
    );
    check(
      findAll<HTMLButtonElement>("[data-color-choice]")
        .map((o) => o.value)
        .join() === choices.join(),
      "FX list",
    );
    find(selector).click();
    find('[data-color-choice="filter"]').click();
    await until("select filter", (s) => s.view.board.fx === "filter");
    const control = (i: number) =>
      find('[data-signal="' + i + '.color"] [role="slider"]');
    async function turn(i: number, key: string, value: number) {
      control(i).dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
      await until(
        "turn " + i + " " + key,
        (s) => Math.abs(s.view.board.decks[i].color - value) < 0.001,
      );
    }
    async function reset(i: number) {
      control(i).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await until("return to dry", (s) => s.view.board.decks[i].color === 0);
    }
    const rows = [];
    for (const i of sides) {
      await loadRow(i, data.demos[i], first);
      const elements = findAll(".channel." + cssSide(i) + " .dial");
      const knobs = elements.map((el) => el.getBoundingClientRect());
      check(
        elements.map((el) => el.dataset.signal?.slice(2)).join() ===
          "trim,high,mid,low,color",
        "knob order " + i,
      );
      check(
        knobs.every(
          (r, j) =>
            r.height >= 19 && (!j || r.top >= knobs[j - 1].bottom - 0.5),
        ),
        "overlap " + i,
      );
      rows.push(
        knobs.map(({ x, y, width, height }) => ({ x, y, width, height })),
      );
    }
    notes.rows = rows;
    await until("all tracks ready", (s) =>
      s.view.board.decks.slice(0, 4).every((d) => d.length),
    );
    await click("viewPrefs");
    await click("options-Mixer");
    await click("pref-color");
    check(
      !document.querySelector(selector) &&
        !document.querySelector('[data-signal$=".color"]'),
      "hide color",
    );
    await click("pref-color");
    await click("doneView");
    const skin = (part: string) =>
      getComputedStyle(
        find('.channel.a [data-signal$=".' + part + '"] .rotor > i'),
      ).backgroundImage;
    const surfaces = [skin("trim"), skin("high"), skin("color")];
    check(
      new Set(surfaces).size === 3 &&
        skin("mid") === skin("low") &&
        skin("high") === skin("low"),
      "knob differentiation",
    );
    const labels: Record<string, number[]> = {};
    async function sample(mode: string, name: string, toggle = false) {
      await click("viewPrefs");
      await click("options-Mixer");
      choose('[data-id="channel-labels"]', mode);
      if (toggle) await click("pref-knobs");
      await click("doneView");
      await wait(
        () => document.querySelector('.mixer[data-labels="' + mode + '"]'),
        "label mode " + mode,
      );
      const headings = findAll(".channel .dialTitle").filter(
        (t) =>
          t.clientWidth > 0 && getComputedStyle(t).visibility === "visible",
      );
      const pairs = findAll(".pairLegend").filter((t) => t.clientWidth);
      labels[name] = [headings.length, pairs.length];
      check(
        pairs.length === (mode === "shared" ? 2 : 0),
        "labels between pairs",
      );
      if (mode === "full") check(headings.length === 20, "full channel names");
      if (mode === "quiet") check(headings.length === 0, "hidden until focus");
      if (mode === "shared") {
        const channels = findAll(".mixerColumns .channel");
        pairs.forEach((pair, index) => {
          const controls = channels
            .slice(index * 2, index * 2 + 2)
            .map((ch) => ch.querySelectorAll(".eq .rotor, .eq .railBase"));
          const marks = pair.querySelectorAll("span");
          check(
            marks.length === 5 && controls.every((side) => side.length === 5),
            "missing shared row",
          );
          marks.forEach((el, i) => {
            const [left, right] = controls.map((side) =>
              side[i].getBoundingClientRect(),
            );
            const mark = el.getBoundingClientRect();
            const aligned = (r: DOMRect) =>
              Math.abs((mark.top + mark.bottom - r.top - r.bottom) / 2) < 1;
            check(
              aligned(left) &&
                aligned(right) &&
                mark.left >= left.right - 1 &&
                mark.right <= right.left + 1,
              "label misaligned " +
                JSON.stringify({ name, index, i, left, mark, right }),
            );
          });
        });
      }
      await tag(name);
    }
    const initial = find(".mixer").dataset.labels!;
    await sample("quiet", "QuietKnobs");
    await sample("full", "FullKnobs");
    await sample("shared", "SliderNames", true);
    await sample("shared", "SharedKnobs", true);
    if (initial !== "shared") await sample(initial, "Preferred");
    notes.labels = labels;
    const active = control(0);
    active.focus();
    const dial = find('[data-signal="0.color"]');
    check(
      active.getAttribute("aria-label") === "Color" &&
        active.getAttribute("aria-valuetext"),
      "missing accessible label",
    );
    if (active.matches(":focus-visible")) {
      if (!document.hasFocus())
        active.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await wait(
        () =>
          document.querySelector(".deckHint strong")?.textContent ===
          dial.dataset.hint,
        "keyboard focus must reveal the control",
      );
      await tag("FocusedKnob");
    }
    active.blur();
    dial.dispatchEvent(
      new PointerEvent("pointerover", { pointerType: "mouse", bubbles: true }),
    );
    await wait(
      () =>
        document.querySelector(".deckHint strong")?.textContent ===
        dial.dataset.hint,
      "control hint on dwell",
    );
    dial.dispatchEvent(
      new PointerEvent("pointerdown", { pointerType: "mouse", bubbles: true }),
    );
    await wait(
      () => !document.querySelector(".deckHint"),
      "dismiss control hint on press",
    );
    for (const i of sides) {
      await turn(i, "End", 1);
      await turn(i, "Home", -1);
      await reset(i);
    }
    await live(0, "fader", 0);
    await click("cue0");
    await click("record");
    await until("capture", (s) => s.record?.[1] && s.record?.[2]);
    await turn(0, "Home", -1);
    await click("play0");
    const privateCue = await until(
      "private filtered cue",
      (s) =>
        s.view.levels.phones > 0 &&
        s.view.levels.master === 0 &&
        s.view.board.decks[0].playing,
    );
    notes.privateCue = privateCue.view.levels;
    await sleep(520);
    await live(0, "fader", 1);
    const stages = [];
    for (const [j, fx] of choices.entries()) {
      find(selector).click();
      const option = find('[data-color-choice="' + fx + '"]');
      check(option.closest(":popover-open"), "Color FX picker opened");
      option.click();
      check(!option.closest(":popover-open"), "Color FX picker closed");
      await until("FX " + fx, (s) => s.view.board.fx === fx);
      await turn(0, j % 2 ? "Home" : "End", j % 2 ? -1 : 1);
      if (fx === "dub_echo") {
        await live(0, "color", -0.64);
        await live(1, "color", 0.4);
        await tag("FiveKnobs");
      }
      await sleep(620);
      const state = await until("live " + fx, (s) => s.view.levels.master > 0);
      check(state.view.board.decks[0].starts === 1, "restarted " + fx);
      stages.push({
        fx,
        knob: state.view.board.decks[0].color,
        peak: state.view.levels.master,
      });
      await reset(0);
    }
    notes.stages = stages;
    await live(0, "fader", 0);
    await until(
      "silent",
      (s) => s.view.levels.master === 0 && s.view.levels.phones > 0,
    );
    await click("play0");
    await click("capture");
    const saved = await wait(
      async () => (await h.takes()).find((t) => t.name !== "example"),
      "FX saved",
    );
    notes.take = saved.name;
    await click("takes");
    await click("open-" + saved.name);
    await until("review", (s) => s.review);
    check(
      find<HTMLButtonElement>(selector).disabled &&
        control(0).getAttribute("aria-disabled") === "true",
      "FX controls in review",
    );
    return;
  }
  if (name === "instruments") {
    check(
      !document.querySelector(".song [data-load]"),
      "per-row deck controls remain",
    );
    for (const i of sides) {
      check(
        find(".deck." + cssSide(i) + " .deckNo").textContent === letter(i),
        "numbering",
      );
      const c = findAll(".transport .smartSnapButton")[
          i
        ].getBoundingClientRect(),
        p = findAll(".playRing.play")[i].getBoundingClientRect();
      check(
        c.height > 0 && c.bottom <= p.top && Math.abs(c.left - p.left) < 1,
        "Smart Snap above Play",
      );
      await loadRow(i, data.demos[i], first);
    }
    const ready = await until("all decks", (s) =>
      s.view.board.decks.slice(0, 4).every((d) => d.length),
    );
    check(
      findAll(".timingLine time").every((t) => !t.textContent?.includes(".")),
      "time noise",
    );
    check(findAll(".bankKeys button").length === 32, "pads");
    const jump = [-1, 1, -4, 4, -16, 16, -64, 64],
      beat = (60 * HZ) / 174;
    check(
      findAll(".deck.a .bankKeys span")
        .map((t) => t.textContent)
        .join() === "−1,+1,−4,+4,−16,+16,−64,+64",
      "pad labels",
    );
    const controls = findAll<HTMLButtonElement>(".deck.a .bankKeys button");
    controls[0].focus();
    for (const [key, index] of [
      ["ArrowDown", 4],
      ["ArrowRight", 5],
      ["ArrowUp", 1],
      ["ArrowLeft", 0],
    ] as const) {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
      check(
        document.activeElement === controls[index],
        "navigate pad grid " + key,
      );
    }
    check(
      (await snap()).view.board.decks[0].pos === ready.view.board.decks[0].pos,
      "focus fired pad",
    );
    controls[0].blur();
    const start = 1600000;
    await seek(start);
    const distances = [];
    for (const [slot, value] of jump.entries()) {
      const before = (await snap()).view.board.decks[0].pos;
      await pad(slot);
      const after = (
        await until(
          "jump " + value,
          (s) =>
            Math.abs(s.view.board.decks[0].pos - before - value * beat) < 0.02,
        )
      ).view.board.decks[0];
      check(!after.playing && after.starts === 0, "jump started audio");
      distances.push((after.pos - before) / beat);
    }
    notes.distances = distances;
    const beats = [];
    for (const n of [0, 1, 2, 3, 4]) {
      await seek(
        Math.round(ready.view.board.decks[0].marks.grid + (20 + n) * beat),
      );
      const expected = 1 + (n % 4);
      await wait(
        () => Number(find(".deck.a .phase").dataset.beat) === expected,
        "beat " + expected,
      );
      beats.push(expected);
    }
    notes.beats = beats;
    for (const i of sides) await live(i, "seek", 1059310 + i * 121567);
    await sleep(450);
    const bands = findAll<HTMLCanvasElement>(".wideWave canvas").map((c) => {
      const counts = [0, 0, 0];
      // Read the presented pixels without requesting a second context from
      // the worker-owned canvas.
      const copy = document.createElement("canvas");
      copy.width = c.width;
      copy.height = c.height;
      const painter = copy.getContext("2d")!;
      painter.drawImage(c, 0, 0);
      const rgb = painter.getImageData(0, 0, c.width, c.height).data;
      for (let j = 0; j < rgb.length; j += 4) {
        const [r, g, b] = [rgb[j], rgb[j + 1], rgb[j + 2]];
        if (r < 90 && b > 150 && b > g + 45) counts[0]++;
        if (r > 185 && g > 70 && g < 195 && b < 120) counts[1]++;
        if (r > 208 && g > 205 && b > 207) counts[2]++;
      }
      return counts;
    });
    notes.bands = bands;
    check(
      bands.length === 4 && bands.every((a) => a.every((n) => n > 5)),
      "missing frequency colors " + bands.join(),
    );
    const rail = find(".cross .rail").getBoundingClientRect();
    check(
      rail.width <= 166 && rail.width > 95,
      "crossfader length " + rail.width,
    );
    await live(0, "cross", -0.7);
    await click("centerCross");
    await until("recenter", (s) => s.view.board.cross === 0);
    check(
      getComputedStyle(find(".dialTitle output")).visibility === "hidden",
      "numeric default",
    );
    await click("viewPrefs");
    await click("options-Mixer");
    await click("pref-values");
    check(
      getComputedStyle(find(".dialTitle output")).visibility === "visible",
      "show mixer values",
    );
    await click("pref-values");
    await click("all-settings");
    const notation = 'select[aria-label="Key notation"]';
    check(
      find<HTMLSelectElement>(notation).value === "wheel",
      "Camelot default",
    );
    check(
      displayKey("D minor") === "7A" &&
        displayKey("8B", false) === "C" &&
        displayKey("Db minor") === "12A",
      "key mapping",
    );
    choose(notation, "musical");
    await sleep(200);
    check(find(".deck.b .trackInfo b").textContent === "Dm", "musical key");
    choose(notation, "wheel");
    await click("settings-back");
    check(find(".deck.b .trackInfo b").textContent === "7A", "Camelot deck");
    await tag("FourBanks");
    await mode("loop");
    await pad(2);
    await until(
      "four beat loop",
      (s) =>
        Math.abs(
          s.view.board.decks[0].loop_out -
            s.view.board.decks[0].loop_in -
            4 * beat,
        ) < 0.1,
    );
    await tag("LoopPads");
    await pad(2);
    await until("exit loop", (s) => !s.view.board.decks[0].loop_out);
    await mode("hot");
    await seek(start);
    await pad(0);
    await wait(
      () => document.querySelector(".deck.a .bank .assigned"),
      "set hot cue",
    );
    await seek(0);
    await pad(0);
    await until("go to hot cue", (s) => s.view.board.decks[0].pos === start);
    await mode("jump");
    right(".deck.a .bank");
    await wait(() => document.querySelector(".jumpSetup"), "settings");
    input(find('input[aria-label="Pad 1 beats"]'), "-8");
    await tag("JumpSetup");
    await click("save-pads");
    await wait(
      () => find(".deck.a .bankKeys span").textContent === "−8",
      "save assignment",
    );
    await pad(0);
    await until(
      "custom jump",
      (s) => Math.abs(s.view.board.decks[0].pos - start + 8 * beat) < 0.03,
    );
    await click("play0");
    await until("plays", (s) => s.view.board.decks[0].playing);
    await wait(
      () => find(first + ".song.loaded.a .plays").textContent === "1",
      "first DJ play",
    );
    await wait(
      () => document.querySelector(first + ".song.loaded.a.played"),
      "played title",
    );
    await click("menu-Library");
    await click("reset-play-history");
    await wait(
      () => !document.querySelector(first + ".song.played"),
      "fresh history",
    );
    await live(0, "fader", 0);
    await sleep(150);
    await live(0, "fader", 1);
    await sleep(150);
    check(
      find(first + ".song.loaded.a .plays").textContent === "1",
      "fader reopened twice",
    );
    check(
      !find(first + ".song.loaded.a").classList.contains("played"),
      "old start returned after clearing history",
    );
    await click("play0");
    notes.assignment = (await lib()).catalog?.jumps;
    return;
  }
  const refresh = name === "relink";
  if (refresh)
    check(data.changed && data.catalog?.linked, "changed XML not detected");
  else
    check(
      data.discovery?.files.length && !data.catalog?.linked,
      "discover a local export",
    );
  await click("xml");
  await tag(refresh ? "Refresh" : "ImportXML");
  await click(refresh ? "refresh-xml" : "found-xml-0");
  await wait(
    () =>
      document.querySelector('[data-id="xml-count"]') &&
      !document.querySelector("progress") &&
      !find('[data-id="refresh-xml"]').disabled,
    "linked",
  );
  const after = await lib();
  const linked = after.catalog!.linked!;
  check(
    linked.lists.length === 2 &&
      linked.missing === 1 &&
      linked.skipped_refs === 1,
    "playlist references",
  );
  const song = after.songs.find((t) => t.title === "Echo Glass")!;
  check(
    song &&
      song.artist === (refresh ? "Frost & Light ensemble" : "Frost & Light") &&
      song.key === (refresh ? "Am" : "Dm") &&
      song.marks.bpm === 174 &&
      song.marks.cue === (refresh ? 72000 : 48000),
    "tags, cue and tempo",
  );
  const list = linked.lists[0];
  check(
    list.name === "Night bus" &&
      list.folder.join("/") === "Basement" &&
      list.ids[0] === song.id,
    "nested list",
  );
  notes.link = {
    items: Object.keys(linked.items).length,
    lists: linked.lists,
    unavailable: linked.missing,
  };
  await close();
  if (!refresh) {
    find(first + '[data-source="xml"]').click();
    await sleep(140);
    check(
      findAll(first + ".song").length === 4 &&
        findAll(first + ".song.missing").length === 1,
      "missing file",
    );
    right(first + ".song.missing");
    await wait(() => document.querySelector(".trackOptions .bad"), "reason");
    check(!document.querySelector("[data-load]"), "missing file offered");
    check(!find(".libraryMenu").matches(":modal"), "menu blocks deck controls");
    const sortPlays = find(first + '[data-id="sort-plays"]');
    sortPlays.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    sortPlays.click();
    await wait(() => !document.querySelector(".libraryMenu"), "outside press");
    await sleep(160);
    check(find(first + ".song").dataset.track === song.id, "play count sort");
    right(first + ".songHead");
    await wait(() => document.querySelector(".fieldChoices"), "columns");
    await click("field-local");
    await click("field-source");
    await click("field-album");
    await tag("Columns");
    await click("close-columns");
    check(
      !document.querySelector(second + ".songHead [data-id=sort-album]"),
      "column settings leaked",
    );
    await click("panes-one");
    await loaded(song.id);
    await openLibraries();
    const listButton = first + '.playlistItem [data-source^="xml:"]';
    right(listButton);
    await click("duplicate-list");
    await click("save-list");
    await wait(
      () => document.querySelector(first + '[data-source^="mine-"]'),
      "copied playlist",
    );
    right(first + row(song));
    await wait(() => document.querySelector(".trackOptions"), "playlist menu");
    find(".trackOptions button:last-of-type").click();
    await wait(
      () => document.querySelector('[data-id="playlist-name"]'),
      "playlist edit",
    );
    const newName = find<HTMLInputElement>('[data-id="playlist-name"]');
    check(
      document.activeElement === newName &&
        newName.value.length > 0 &&
        newName.selectionStart === 0 &&
        newName.selectionEnd === newName.value.length,
      "new playlist name should be ready to replace",
    );
    input(newName, "New doubles");
    await click("save-list");
    await wait(async () => {
      const top = (await lib()).catalog?.playlists[0];
      return top?.name === "New doubles" && top.ids[0] === song.id;
    }, "new playlist");
    await click("play0");
    await wait(
      () => find(first + row(song) + " .plays").textContent === "43",
      "DJ count",
    );
    await click("play0");
    await until("paused", (s) => !s.view.board.decks[0].playing);
    await tag("PlayCounts");
    await seek(6 * HZ);
    await click("edit0");
    await click("points0");
    input(find('input[aria-label="Cue name"]'), "My cut");
    choose('select[aria-label="Save as"]', "0");
    await click("store-cue");
    await wait(() => document.querySelector('[data-cue^="mine-"]'), "my cue");
    await click("visibility-hot-1");
    await wait(
      () => document.querySelector('[data-cue="hot-1"].mutedCue'),
      "hidden",
    );
    await tag("CueLayers");
    await close();
    await click("edit0");
    input(find<HTMLInputElement>('input[name="cue"]'), "1.5");
    await click("saveEdit");
    await until(
      "local start cue",
      (s) => s.view.board.decks[0].marks.cue === 72000,
    );
    await wait(() => !document.querySelector("dialog[open]"), "grid closed");
  } else {
    check(!after.changed, "stale profile after refresh");
    check(
      after.catalog?.playlists.length === 2 &&
        after.catalog.playlists[0].name === "New doubles" &&
        after.catalog.local[song.id].hidden.includes("hot-1"),
      "local data lost",
    );
    check(
      findAll(".shelf").length === 1 &&
        find(first + '[data-id="sort-plays"]').dataset.sort === "descending",
      "lost pane layout",
    );
    await wait(
      () => find(first + row(song) + " .plays").textContent === "52",
      "play count after refresh",
    );
    check(
      find(first + row(song) + " .album").textContent === "Ocean floor" &&
        find(first + row(song) + " .local").textContent === "1",
      "separate metadata",
    );
    await loaded(song.id);
    await click("edit0");
    await click("points0");
    await wait(
      () => find(".cueList").textContent?.includes("New point"),
      "new cue",
    );
    check(
      find(".cueList").textContent?.includes("My cut") &&
        find(".cueList").textContent?.includes("local cue on pad"),
      "collision",
    );
    await tag("RefreshedCues");
    await close();
  }
  await mode("hot");
  await pad(0);
  await until(
    "local wins on pad one",
    (s) => s.view.board.decks[0].pos === 6 * HZ,
  );
  check(
    find(".deck.a .bankKeys button:nth-child(2) span").textContent === "+",
    "hidden pad",
  );
  await click("edit0");
  await click("points0");
  await click("go-hot-0");
  await until(
    "imported alternate",
    (s) => s.view.board.decks[0].pos === (refresh ? 4 : 2) * HZ,
  );
  if (refresh) {
    await click("edit0");
    await click("points0");
    await click("visibility-hot-1");
    await wait(() => !document.querySelector(".mutedCue"), "restored");
    await close();
    await pad(1);
    await until(
      "restored latest version",
      (s) => s.view.board.decks[0].pos === 8 * HZ,
    );
    await pad(2);
    await until("new point", (s) => s.view.board.decks[0].pos === 9 * HZ);
    await pad(3);
    await until(
      "loop",
      (s) =>
        s.view.board.decks[0].loop_in === 10 * HZ &&
        s.view.board.decks[0].loop_out === 12 * HZ,
    );
    await tag("LinkedPads");
  }
  const refreshed = await lib();
  const target = refreshed.songs.find((t) => t.id === song.id)!;
  check(
    target.marks.cue === 72000 &&
      refreshed.catalog?.local[song.id].pinned.join() === "cue",
    "local cue affected other fields",
  );
  notes.metadata = {
    artist: target.artist,
    key: target.key,
    cue: target.marks.cue,
  };
  notes.plays = find(first + row(song) + " .plays").textContent;
  notes.cues = linked.items[song.id].cues;
  notes.overlay =
    after.catalog?.local[song.id] ?? (await lib()).catalog?.local[song.id];
}
function findAll<T extends HTMLElement = HTMLElement>(q: string) {
  return [...document.querySelectorAll<T>(q)];
}
