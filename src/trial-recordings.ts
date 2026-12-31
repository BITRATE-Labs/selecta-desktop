import { blank, send } from "./api";
import { applyTags, readTags } from "./local-tags";
import {
  ab,
  area,
  check,
  chooseKey,
  click,
  cueSecondDeck,
  input,
  key,
  lib,
  live,
  loadRow,
  out,
  selector,
  sleep,
  snap,
  takes,
  until,
  visitEntry,
  wait,
  type Report,
} from "./trial-driver";

async function importTracks(notes: Report) {
  check(
    (await takes()).filter((t) => t.name !== "example").length === 0,
    "profile not empty",
  );
  await click("import");
  const list = await wait(async () => {
    const l = await lib();
    return l.songs.filter((t) => t.path.toLowerCase().includes("input"))
      .length >= 3
      ? l
      : null;
  }, "folder scan");
  const extra = list.songs.filter((x) =>
    x.path.toLowerCase().includes("input"),
  );
  check(extra.length === 3, "WAV, MP3 and FLAC");
  check(
    extra.filter(
      (x) =>
        x.tagged &&
        x.marks.bpm === 174 &&
        x.key === "Dm" &&
        x.artist === "Rain study",
    ).length === 2,
    "ID3 or FLAC tags missing",
  );
  notes.imported = extra.map((x) => [
    x.id,
    x.title,
    x.artist,
    x.key,
    x.marks.bpm,
  ]);
  const search = document.querySelector<HTMLInputElement>(
    'input[aria-label="Search"]',
  )!;
  for (const t of extra) {
    input(search, t.title);
    const row = await wait(
      () =>
        Array.from(document.querySelectorAll<HTMLDivElement>(".song")).find(
          (e) => e.dataset.track === t.id,
        ),
      "search " + t.title,
    );
    await loadRow(0, row.dataset.track!, '[data-pane="0"] ');
    await until(
      "decoded " + t.title,
      (s) =>
        s.view.board.decks[0].id === t.id && s.view.board.decks[0].length > 0,
    );
  }
  return { list, extra, search };
}

async function rapidLoads(
  { list, extra, search }: Awaited<ReturnType<typeof importTracks>>,
  notes: Report,
) {
  // Both gestures run in one task. The WebView cannot paint a new
  // revision in between, even on a machine with an empty decode cache.
  input(search, extra[0].title);
  await wait(
    () =>
      document.querySelector(
        '[data-pane="0"] .song[data-track="' + extra[0].id + '"]',
      ),
    "replacement row",
  );
  const demo = await wait(
    () =>
      document.querySelector<HTMLButtonElement>(selector("demo") + ":enabled"),
    "demo pair available",
  );
  const previous = (await snap()).view.board.decks[0].rev;
  key("1");
  demo.click();
  input(search, "");
  const pair = await until("pair ready", (s) =>
    ab(s).every((d, i) => d.length && d.id === list.demos[i]),
  );
  const last = pair.view.board.decks[0].rev;
  check(
    last === previous + 2 && ab(pair).every((d) => !d.starts && !d.playing),
    "two rapid choices must end paused on the demo edits",
  );
  notes.quickLoads = {
    previous,
    last,
    selected: pair.view.board.decks[0].id,
  };
  check(Math.abs(pair.wait! - 16) < 0.001, "16 bar countdown");
  notes.pair = ab(pair).map((d) => d.id);
  await click("edit0");
  await click("editor-info");
  chooseKey("8A");
  await click("editor-grid");
  input(
    document.querySelector<HTMLInputElement>('input[name="cue"]')!,
    "0.125",
  );
  await click("saveEdit");
  await until("cue update", (s) => s.view.board.decks[0].marks.cue === 6000);
  check(
    !document.querySelector(selector("link")) && !("links" in (await lib())),
    "retired pair controls",
  );
}

async function stallDisplay(notes: Report) {
  const before = await snap();
  notes.lowBox = area('[data-signal="0.low"] .rotor');
  notes.faderBox = area('[data-signal="1.fader"] .railBase');
  notes.before = {
    at: before.view.at,
    capture: before.record?.[0],
    a: out(0, 1),
    b: out(1, 4),
  };
  check(out(1, 4) === "0%", "B must be closed");
  await send("qa_stall");
  const d = before.view.board.decks[1];
  const a = before.view.board.decks[0];
  // Both IPC messages leave the webview before a deliberately long main-thread stall.
  const messages = [
    send("control", {
      change: { side: 1, id: d.id, rev: d.rev, op: "fader", value: 1 },
    }),
    send("control", {
      change: { side: 0, id: a.id, rev: a.rev, op: "low", value: 0 },
    }),
  ];
  const begin = performance.now();
  while (performance.now() - begin < 820) {
    Math.sin(performance.now());
  }
  notes.frozen = {
    duration: performance.now() - begin,
    a: out(0, 1),
    b: out(1, 4),
  };
  await Promise.all(messages);
  await wait(
    () => out(0, 1) === "KILL" && out(1, 4) === "100%",
    "new actual controls",
  );
  const after = await snap();
  notes.after = {
    at: after.view.at,
    capture: after.record?.[0],
    a: out(0, 1),
    b: out(1, 4),
  };
  check(after.view.at - before.view.at > 37000, "audio clock stalled");
}

export async function fresh(notes: Report) {
  const imported = await importTracks(notes);
  await rapidLoads(imported, notes);
  await click("recording-settings");
  for (const k of ["wav", "replay"]) {
    check(
      document.querySelector<HTMLInputElement>(selector(k))?.checked,
      "By default Record should save both outputs",
    );
  }
  await click("wav");
  await click("recording-done");
  check(!(await snap()).record, "Recording settings started a capture");
  await cueSecondDeck();
  await click("record");
  await until("replay only", (s) => s.record?.[1] && !s.record?.[2]);
  key("a");
  await until("keyboard A", (s) => s.view.board.decks[0].playing);
  await click("play1");
  await until("B holdout", (s) => s.view.board.decks[1].playing);
  await sleep(900);
  await stallDisplay(notes);
  await sleep(1050);
  await live(1, "fader", 0);
  await sleep(800);
  await live(1, "fader", 1);
  await sleep(970);
  await click("play1");
  await click("play0");
  await click("capture");
  await until("stopped", (s) => !s.record);
  const saved = await wait(
    async () => (await takes()).find((t) => t.name !== "example"),
    "saved take",
  );
  check(!saved.info.wav && saved.info.replay, "record switches");
  notes.saved = saved;
}

export async function resume(notes: Report) {
  const saved = (await takes()).find((t) => t.name !== "example")!;
  check(saved, "previous take missing");
  const l = await lib();
  const firstDemo = l.songs.find((t) => t.id === l.demos[0]);
  check(firstDemo?.marks.cue === 6000 && !("links" in l), "persistent grid");
  check(
    applyTags(firstDemo, readTags(localStorage)).key === "8A",
    "persistent key",
  );
  await click("takes");
  await click("open-" + saved.name);
  await until("review", (s) => s.review);
  await visitEntry(0);
  const first = await until(
    "delayed screen",
    (s) =>
      s.review?.inspect.sound.decks[1].fader === 1 &&
      s.view.board.decks[1].fader === 0,
  );
  notes.first = {
    at: first.review?.cursor,
    audible: first.review?.inspect.sound.decks[1].fader,
    shown: first.view.board.decks[1].fader,
  };
  check(out(1, 4) === "0%", "display should still show the down fader");
  let blocked = false;
  try {
    await live(0, "play");
  } catch {
    blocked = true;
  }
  check(blocked, "review leaked control");
  await click("favorite");
  await click("listen");
  await sleep(1000);
  await click("listen");
  await until(
    "display caught up",
    (s) => s.review && s.view.board.decks[1].fader === 1,
  );
  const beforeJump = (await snap()).review!.cursor;
  await visitEntry(1);
  const second = await until(
    "second entry",
    (s) => s.review && s.review.cursor !== beforeJump,
  );
  notes.second = second.review?.cursor;
  check(second.review!.cursor > first.review!.cursor, "entries merged");
  notes.export = await send("export");
  await click("retry");
  const retry = await until(
    "fresh offline take",
    (s) =>
      s.room?.role === "solo" && s.record && s.view.board.decks[0].pos === 6000,
  );
  check(
    retry.view.board.decks[1].id !== blank &&
      !retry.view.board.decks[1].playing,
    "retry started a deck",
  );
  await click("play0");
  await sleep(520);
  await click("play0");
  await click("capture");
  const rows = await wait(async () => {
    const list = (await takes()).filter((t) => t.name !== "example");
    return list.length === 2 ? list : null;
  }, "two takes");
  check(
    rows.some((t) => t.name === saved.name && t.favorite != null),
    "favorite missing",
  );
  notes.saved = rows;
  notes.retry = retry.view.board.decks.map((d) => [d.id, d.pos]);
  if ((await takes()).some((t) => t.name === "example")) {
    await click("takes");
    await click("open-example");
    await visitEntry(1);
    const ex = await until(
      "example entry",
      (s) => s.review?.cursor === 2913103,
    );
    check(ex.review!.inspect.sound.decks[0].low === 0, "bass swap");
    await sleep(800);
    notes.example = ex.review?.cursor;
    notes.exampleExport = await send("export");
    await sleep(2200);
  }
}
