// Desktop acceptance routines. This module is reachable only through an explicit --lab scenario.
import {
  type Snapshot,
  defaultSides as sides,
  letter,
  cssSide,
  send,
  blank,
} from "./api";
import { changeChoices } from "./control-choices";
import {
  allPanes,
  arrangeLibrary,
  byId,
  check,
  choose,
  compact,
  customize,
  find,
  geometry,
  loadDecks,
  pane,
  prepareWorkspace,
  tap,
  verifyPanes,
  type Driver,
  type Report,
  type Workspace,
} from "./workspace-layout";

export { geometry };
export { shared } from "./workspace-room";

export async function workspace(name: string, notes: Report, h: Driver) {
  const trial = await prepareWorkspace(notes, h);
  if (name === "restore") return restore(trial);
  const { tag } = trial;
  check(allPanes() === 2, "opening panes");
  await tag("Empty", 350);
  notes.opening = geometry();
  if (name === "small") return compact(trial);
  await arrangeLibrary(trial);
  await loadDecks(trial);
  await customize(trial);
  await recordFour(trial);
  await switchViews(trial);
  await countdown(trial);
}

async function restore(trial: Workspace) {
  const { notes, ids, h } = trial;
  const { until } = h;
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
  changeChoices({ firstAtZero: false, start: "cue" });
  for (const i of [2, 3] as const) await h.loadRow(i, ids[i], pane(i));
  const loaded = await until("C and D loaded", (s) => {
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
  const cd = loaded.view.board.decks.slice(2, 4);
  check(
    cd.every((d) => d.pos === d.marks.cue && !d.playing),
    "decks moved after load",
  );
  notes.cueCD = cd.map((d) => d.pos);
  const saved = await reviewDecks(trial);
  await reviewNotes(trial);
  await retryRecording(trial, saved.name);
}

async function reviewDecks({ h, notes, ids }: Workspace) {
  const { takes, click, until, live } = h;
  const saved = (await takes()).find((t) => t.name !== "example");
  check(saved, "take missing after restart");
  await click("takes");
  await click("open-" + saved.name);
  await until("read-only", (s) => s.review);
  for (const i of sides) {
    await h.visitEntry(0, i);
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
  return saved;
}

async function reviewNotes({ h, notes, tag, context }: Workspace) {
  const { click, until, wait, input } = h;
  await h.visitEntry(0, 2);
  await until("first moment", (s) => s.review?.cursor === notes.first3);
  await click("favorite");
  await click("notes");
  input(
    find<HTMLInputElement>(byId("noteText")),
    "Keep the bass on 1 for the first kick.",
  );
  await click("saveNote");
  await wait(() => !document.querySelector(byId("noteText")), "note closed");
  await h.visitEntry(1);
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
}

async function retryRecording({ h, notes, ids }: Workspace, original: string) {
  const { click, until, sleep, wait, takes } = h;
  notes.export = await send("export");
  await click("retry");
  const retry = await until(
    "new offline practice",
    (s) => !s.review && s.record && s.room?.role === "solo",
  );
  check(
    retry.view.board.decks
      .slice(0, 4)
      .every((d, i) => d.id === ids[i] && d.pos === d.marks.cue && !d.playing),
    "retry cues wrong",
  );
  await sleep(350);
  await click("capture");
  await wait(
    async () =>
      (await takes()).filter((t) => t.name !== "example").length === 2,
    "separate take",
  );
  notes.original = original;
}

async function recordFour({ h, ids, notes, list, checkZoom, tag }: Workspace) {
  const { input, until, click, sleep, snap, wait, takes } = h;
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
  // Loading a track can raise its channel. Set the reference mix explicitly.
  for (const i of sides) channel(i, i === 0 ? 1 : 0);
  await until("only deck 1 open", (s) =>
    sides.every((i) => s.view.board.decks[i].fader === (i === 0 ? 1 : 0)),
  );
  notes.dragUpdates = 102;
  await h.referenceMix();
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
  await click("stop-all");
  await until("paused", (s) => s.view.board.decks.every((d) => !d.playing));
  await click("capture");
  const record = await wait(
    async () => (await takes()).find((t) => t.name !== "example"),
    "four channel save",
  );
  notes.take = record.name;
  check(record.info.wav && record.info.replay, "missing capture");
}

async function switchViews({ h, ids, notes, checkZoom, tag }: Workspace) {
  const { click } = h;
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
}

async function countdown({ h, notes }: Workspace) {
  const { click, wait } = h;
  await click("menu-Decks");
  const countdown = [
    ...document.querySelectorAll<HTMLButtonElement>(".menuList button"),
  ].find((item) => item.textContent?.includes("Double countdown"))!;
  if (countdown.getAttribute("aria-checked") === "true") tap("Escape");
  else countdown.click();
  const selector = 'select[aria-label="Deck pair"]';
  await wait(() => document.querySelector(selector), "Deck pair");
  choose(selector, "2,3");
  await wait(
    () =>
      find<HTMLSelectElement>(selector).value === "2,3" &&
      document.querySelector("footer .guide"),
    "countdown on C and D",
  );
  notes.countdown = find("footer .guide").textContent;
  find<HTMLButtonElement>("footer .guide").click();
  await wait(
    () => !document.querySelector("footer .guide"),
    "countdown hidden",
  );
}
