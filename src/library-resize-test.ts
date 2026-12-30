import { send } from "./api";
import type { harness } from "./trial";
import { metrics } from "./display-test";

function check(ok: unknown, name: string): asserts ok {
  if (!ok) throw Error(name);
}
const select = (q: string) => {
  const el = document.querySelector<HTMLElement>(q);
  check(el, "Missing " + q);
  return el;
};
const id = (n: string) => select('[data-id="' + n + '"]');
const rect = (q: string) => select(q).getBoundingClientRect();
function visible(pane: Element, q: string, items: string, head?: string) {
  const area = pane.querySelector<HTMLElement>(q)!;
  const box = area.getBoundingClientRect();
  const top = head
    ? area.querySelector(head)!.getBoundingClientRect().bottom
    : box.top;
  return Array.from(area.querySelectorAll(items)).filter((el) => {
    const b = el.getBoundingClientRect();
    return (
      b.height > 0 &&
      b.top >= top - 0.2 &&
      b.bottom <= box.top + area.clientHeight + 0.2
    );
  }).length;
}
function snapshot() {
  const panes = Array.from(document.querySelectorAll(".shelf")).map((p) => ({
    rows: visible(p, ".songs", ".song", ".songHead"),
    lists: visible(p, ".sourceList", "button[data-source]"),
    selected: p.querySelector("button[aria-pressed=true][data-source]")
      ?.textContent,
    search: p.querySelector(".search")!.getBoundingClientRect().width,
    filters: p.querySelector(".filters")!.getBoundingClientRect().top,
    count: p.querySelector(".rowCount")?.textContent,
  }));
  return {
    panes,
    desk: rect(".desk").height,
    waves: rect(".stacked").height,
    library: rect(".crate").height,
    screen: [innerWidth, innerHeight],
    checks: metrics(),
  };
}
export async function resizeLibrary(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { sleep, wait, click, lib, until } = h;
  const screen = async (width: number, height: number, scale: number) => {
    await send("qa_screen", { width, height, scale });
    await sleep(330);
  };
  const photo = async (phase: string) => {
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      "screenshot " + phase,
      24000,
    );
  };
  const sections: Record<string, ReturnType<typeof snapshot>> = {};
  notes.sections = sections;
  const readLockedHeight = async () => {
    await click("viewPrefs");
    await click("options-Waves");
    const slider = select('input[aria-label="Waveform height"]');
    check(slider.matches(":disabled"), "Locked slider");
    notes.savedWaveHeight = (slider as HTMLInputElement).valueAsNumber;
    await click("doneView");
  };
  await screen(1920, 1080, 1.25);
  if (name === "resize-review") {
    check(
      !document.querySelector("[role=separator]") &&
        id("layout-lock").getAttribute("aria-pressed") === "true",
      "lock lost at restart",
    );
    sections.persisted = snapshot();
    await readLockedHeight();
    await click("layout-lock");
    check(
      document.querySelectorAll(".divider[role=separator]").length === 2 &&
        document.querySelectorAll(".sourceGrip").length === 2 &&
        !!document.querySelector(".columnGrip"),
      "handles missing after unlock",
    );
    return;
  }
  const pack = await lib();
  check(
    pack.practice?.length === 20 && pack.demos.length === 4,
    "Missing practice crate",
  );
  check(
    new Set([...pack.practice, ...pack.demos]).size === 24,
    "Duplicate practice music",
  );
  await click("demo");
  for (const i of [2, 3] as const) await h.loadRow(i, pack.practice[i - 2]);
  await until("ready", (s) =>
    s.view.board.decks.slice(0, 4).every((d) => d.length),
  );
  for (const i of [0, 1, 2, 3] as const) {
    await h.live(i, "seek", Math.round((5 + i * 7) * 48000));
  }
  await sleep(340);
  const capture = async (tag: string) => {
    const shot = snapshot();
    sections[tag] = shot;
    await photo(tag);
    return shot;
  };
  const base = await capture("desktop");
  check(
    base.panes.length === 2 &&
      base.panes[0].filters === base.panes[1].filters &&
      base.panes.every((p) => p.search <= 300),
    "Independent search row",
  );
  check(
    base.panes[0].count === "24" && base.panes[1].count === "16",
    "Default sources",
  );
  check(
    base.panes.every((p) => p.rows >= 10 && p.lists >= 8),
    "Too few full rows",
  );
  const headerBoxes = () =>
    Array.from(
      document.querySelectorAll(
        ".shelf .filters :is(.search,button,.bpmFilter,.rowCount)",
      ),
      (el) => {
        const { left, top, width, height } = el.getBoundingClientRect();
        return [left, top, width, height];
      },
    );
  const original = select(".shelf.current .shelfNo");
  const other = select(".shelf:not(.current) .shelfNo");
  const beforeFocus = headerBoxes();
  for (const pane of [other, original]) {
    pane.focus();
    await wait(
      () => pane.closest(".shelf")?.classList.contains("current") === true,
      "activate library pane",
    );
    check(
      JSON.stringify(headerBoxes()) === JSON.stringify(beforeFocus),
      "Filter controls moved on pane focus",
    );
  }
  const drag = async (n: string, delta: number) => {
    const bar = id("resize-" + n);
    const y = bar.getBoundingClientRect().top + 3;
    for (const [type, off] of [
      ["pointerdown", 0],
      ["pointermove", delta],
      ["pointerup", delta],
    ] as const)
      bar.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 17,
          pointerType: "mouse",
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientY: y + off,
          bubbles: true,
          cancelable: true,
        }),
      );
    await sleep(180);
  };
  const compare = (
    a: ReturnType<typeof snapshot>,
    b: ReturnType<typeof snapshot>,
    n: number,
    decks = true,
  ) => {
    check(
      Math.abs(b.desk - a.desk - (decks ? n : 0)) < 1.1 &&
        Math.abs(b.waves - a.waves - (decks ? 0 : n)) < 1.1 &&
        Math.abs(b.library - a.library + n) < 1.1,
      "Deck resize leaked " + n,
    );
  };
  await drag("library", 56);
  const taller = snapshot();
  compare(base, taller, 56);
  await drag("library", -56);
  const more = await capture("more-tracks");
  compare(taller, more, -56);
  check(more.panes[0].rows >= taller.panes[0].rows + 2, "No additional rows");
  await drag("waves", 107);
  const lanes = await capture("more-waves");
  compare(more, lanes, 107, false);
  id("resize-library").dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    }),
  );
  await sleep(100);
  compare(lanes, snapshot(), 12);
  id("resize-library").dispatchEvent(
    new MouseEvent("dblclick", { bubbles: true }),
  );
  id("resize-waves").dispatchEvent(
    new MouseEvent("dblclick", { bubbles: true }),
  );
  await sleep(100);
  check(snapshot().waves === base.waves, "reset");
  await click("panes-splitY");
  const tall = await capture("rows");
  check(
    tall.panes.length === 2 && tall.panes[0].filters < tall.panes[1].filters,
    "Vertical layout",
  );
  await click("panes-quad");
  await capture("quad");
  await click("panes-splitX");
  for (const [tag, w, hz, scale] of [
    ["small", 1280, 720, 1],
    ["full-hd", 1920, 1080, 1],
    ["large", 3840, 2160, 1.5],
  ] as const) {
    await screen(w, hz, scale);
    await capture(tag);
  }
  await screen(1920, 1080, 1.25);
  await drag("library", 24);
  await click("layout-lock");
  check(
    !document.querySelector(".divider[role=separator],.grip,.sourceGrip"),
    "Inactive resize handles",
  );
  const locked = await capture("locked");
  compare(base, locked, 24);
  await readLockedHeight();
}
