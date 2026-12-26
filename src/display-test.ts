import { send, defaultSides as sides } from "./api";
import { measureRails } from "./fader-test";
import { geometry } from "./workspace";
import type { harness } from "./trial";
import cases from "../Tests/display-cases.json";
const query = (q: string) => document.querySelector<HTMLElement>(q)!;
const items = (q: string) =>
  Array.from(document.querySelectorAll<HTMLElement>(q));
function check(b: unknown, label: string): asserts b {
  if (!b) throw Error(label);
}
const box = (q: string) => query(q).getBoundingClientRect();
const font = (q: string) => parseFloat(getComputedStyle(query(q)).fontSize);
export const metrics = () => {
  const name = (el: HTMLElement) =>
    el.getAttribute("aria-label") ||
    el.className ||
    el.dataset.id ||
    el.innerText.slice(0, 30);
  const cuts = items(
    "header button,.browserTools button,.deck .bank button,.deck .helpers button,.deck .markPads > button,.timingLine > span,.timingLine time,.tempo strong,.tempo small,.channel .assign button,.mixer .smallLabel,.mixer button,.pairLegend span,footer button:not(.audioDetail),.sourceList .listHeading",
  ).flatMap((el) => {
    const x = el.scrollWidth - el.clientWidth,
      y = el.scrollHeight - el.clientHeight;
    return el.clientWidth && el.clientHeight && (x > 2 || y > 2)
      ? [name(el) + " " + [x, y].join("x")]
      : [];
  });
  const clipped = items(
    ".deckHead .trackInfo,.deckHead .tempo,.timingLine > time,.channelGain,.monitor .smallLabel,.deck .bankKeys button span",
  ).flatMap((el) => {
    const b = el.getBoundingClientRect(),
      p = el.parentElement!.getBoundingClientRect();
    return b.height > 0 &&
      (b.top < p.top - 2 ||
        b.bottom > p.bottom + 2 ||
        b.left < p.left - 2 ||
        b.right > p.right + 2)
      ? [name(el)]
      : [];
  });
  check(
    !query(".wave .zoom, .stacked .zoom, .performance .zoom") &&
      !!query("footer .zoom"),
    "Wave height or zoom controls cover the mix",
  );
  const tools = box(".browserTools"),
    bar = box("footer");
  if (
    tools.top < bar.top - 1 ||
    tools.bottom > bar.bottom + 1 ||
    tools.right > bar.right + 1
  )
    clipped.push("Library layout buttons outside the bottom bar");
  const rows = items(".songs").map((el) => {
    const h = el
      .querySelector<HTMLElement>(".songHead")!
      .getBoundingClientRect();
    const b = el
      .querySelector<HTMLElement>(".song.selected")!
      .getBoundingClientRect();
    return +(
      Math.min(b.bottom, el.getBoundingClientRect().top + el.clientHeight) -
      Math.max(b.top, h.bottom)
    ).toFixed(1);
  });
  const gaps = items(".pairLegend").map((el) => {
    const b = el.getBoundingClientRect();
    return [b.x, b.y, b.width, b.height];
  });
  let view: Record<string, unknown>;
  try {
    view = geometry();
  } catch (e) {
    view = { error: String(e) };
  }
  const buttons = items(".bankKeys button").filter(
    (el) => el.clientWidth > 8 && el.clientHeight > 6,
  );
  for (const selector of [
    ".transport button",
    // The alignment popover is measured when open, outside the deck.
    ".markPads > button",
    ".tempoMaster",
    ".follow button",
    ".lockSwitch",
  ]) {
    for (const el of items(selector)) {
      // The transport style chooses which buttons a deck has.
      if (!el.checkVisibility()) continue;
      const r = el.getBoundingClientRect();
      const parent = el.closest(".deck")!.getBoundingClientRect();
      if (
        r.width < 10 ||
        r.height < 9 ||
        r.x < parent.left - 1 ||
        r.right > parent.right + 1 ||
        r.bottom > parent.bottom + 1 ||
        r.top < parent.y - 1
      )
        clipped.push(
          name(el) + " " + Math.round(r.width) + "x" + Math.round(r.height),
        );
    }
  }
  const points = {
    width: innerWidth,
    height: innerHeight,
    dpr: devicePixelRatio,
  };
  const label = {
    root: font("html"),
    track: font(".trackInfo h2, .trackInfo .emptyLoad"),
    library: font(".song .trackCell"),
    pad: buttons.length ? font(".bankKeys button") : null,
    mix: font(".pairLegend span"),
  };
  const parts = {
    faders: measureRails(),
    padWidth: buttons[0]?.getBoundingClientRect().width ?? 0,
    padHeight: buttons[0]?.getBoundingClientRect().height ?? 0,
    strip: box(".mixer").width,
    waves: box(".stacked").height,
    library: box(".crate").height,
  };
  return {
    points,
    view,
    cuts: [...new Set(cuts)],
    clipped: [...new Set(clipped)],
    rows,
    gaps,
    buttons: buttons.length,
    label,
    parts,
  };
};
export async function displayTest(
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { click, wait, sleep, lib, until, live } = h;
  const photo = async (phase: string) => {
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      "screenshot " + phase,
      40000,
    );
  };
  const text = async (n: number) => {
    await click("menu-View");
    await click("text-settings");
    await click(n ? "text-" + n : "text-reset");
    await click("text-done");
    if (n)
      await wait(
        () => document.documentElement.dataset.textPercent === String(n),
        "text size",
      );
  };
  notes.native = await send("display");
  const demo = await lib();
  await click("demo");
  for (const i of [2, 3] as const) await h.loadRow(i, demo.demos[i]);
  await until("four exact tracks", (s) =>
    s.view.board.decks
      .slice(0, 4)
      .every((d, i) => d.length && d.id === demo.demos[i]),
  );
  for (const i of sides) {
    await live(i, "seek", i < 2 ? 1040000 : 510000);
    await live(i, "fader", [0.85, 0.66, 0, 0.91][i]);
  }
  await send("phones", { side: 2, op: "cue" });
  for (const i of [0, 1, 2] as const) await live(i, "play");
  h.input(
    query('[data-pane="0"] input[aria-label="Target BPM"]') as HTMLInputElement,
    "174",
  );
  await sleep(260);
  const tests: Record<string, unknown> = {};
  notes.cases = tests;
  let last = -1;
  for (const [width, height, dpi, pct] of cases) {
    const id = [width, height, dpi, pct].join("-");
    const screen = await send<{ width: number; height: number; scale: number }>(
      "qa_screen",
      { width, height, scale: dpi / 100 },
    );
    if (last !== pct) {
      await text(pct);
      last = pct;
    }
    await sleep(260);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const state = metrics();
    const seen = await send("display");
    tests[id] = { ...state, screen, seen };
    await photo(id);
  }
  await send("qa_screen", { width: 1920, height: 1080, scale: 1.25 });
  await text(125);
  await click("panes-quad");
  await wait(() => items(".shelf").length === 4, "all panes");
  await sleep(150);
  notes.quad = metrics();
  await photo("quad");
  await click("menu-View");
  await click("text-settings");
  await photo("text-options");
  await click("text-reset");
  await click("text-done");
  const s = await h.snap();
  check(
    !s.late &&
      s.view.board.decks
        .slice(0, 4)
        .every((d, i) => d.starts === Number(i < 3)),
    "transport changed",
  );
  notes.final = s.view.at;
}
