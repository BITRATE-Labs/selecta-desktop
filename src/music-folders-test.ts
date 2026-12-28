import { send } from "./api";
import { callBP } from "./beatport";
import { browse } from "./rekordbox";
import type { MusicStatus } from "./music-folders";
import type { harness } from "./trial";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
export async function testIndex(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { click, wait, sleep, lib, snap, until } = h;
  const status = () => callBP<MusicStatus>("music_status");
  const read = async () => browse(await lib());
  const ready = async (after = 0) =>
    wait(
      async () => {
        const s = await status();
        if (s.progress.error) throw Error(s.progress.error);
        return s.progress.phase === "ready" && s.progress.run > after
          ? s
          : null;
      },
      "background index",
      60000,
    );
  const photo = async (phase: string) => {
    await sleep(320);
    await new Promise(requestAnimationFrame);
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      phase,
      25000,
    );
  };
  const open = async () => {
    await click("menu-Library");
    await click("music-folders-open");
    await wait(() => document.querySelector(".musicRoots"), "music folders");
  };
  const close = async () => {
    const b = document.querySelector<HTMLButtonElement>(
      'dialog[open] button[aria-label="Close"]',
    );
    check(b, "close folders");
    b.click();
    await wait(() => !document.querySelector("dialog[open]"), "dismiss modal");
  };
  const track = async (id: string) => (await read()).beatport!.byId.get(id);
  const checkBest = async (ext: string) =>
    wait(
      async () => {
        const s = await track("510401");
        return !s?.unavailable && s?.path.toLowerCase().endsWith(ext)
          ? s
          : null;
      },
      "expected local " + ext,
      26000,
    );
  await wait(async () => (await lib()).native, "Rekordbox source", 35000);
  if (name.endsWith("-variants")) {
    const before = await status();
    await callBP("music_add", {});
    await ready(before.progress.run);
    // Load both positive and negative shifts through the actual controls.
    const loads = [];
    for (const [number, direction] of [
      ["801005", "later"],
      ["801006", "earlier"],
    ] as const) {
      const selected = await track(number);
      check(selected && !selected.unavailable, "aligned copy " + number);
      await click("menu-Library");
      await click("beatport-open");
      const search = await wait(
        () =>
          document.querySelector<HTMLInputElement>(
            '[data-id="bp-library-search"]',
          ),
        "search the linked playlist",
      );
      h.input(search, "#" + number);
      await wait(
        () =>
          document.querySelector(
            `[data-bp-track="${number}"][aria-pressed="true"]`,
          ) &&
          document
            .querySelector('[data-id="bp-detail"] [data-bp-match="audio"]')
            ?.textContent?.includes("20 ms " + direction),
        "explain the measured shift",
      );
      await click("bp-load");
      await wait(
        () => !document.querySelector(".bpStudio"),
        "return to the decks",
      );
      const loaded = (
        await until("load shifted recording", (s) =>
          s.view.board.decks.some((v) => v.id === selected.id && v.length),
        )
      ).view.board.decks.find((v) => v.id === selected.id)!;
      check(!loaded.playing && !loaded.starts, "no automatic Play");
      loads.push({
        number,
        id: loaded.id,
        pos: loaded.pos,
        marks: loaded.marks,
      });
    }
    notes.shifted = loads;
    return;
  }
  if (name.endsWith("-one")) {
    const before = await status();
    check(before.prefer && before.roots.length === 0, "initial profile");
    await open();
    await photo("music-empty");
    await click("music-add");
    await close();
    notes.closed = await ready(before.progress.run);
    const pick = await checkBest(".flac");
    check(!pick.privateTrack, "normal folder imports stay unlocked");
    const other = await track("510402");
    check(other && !other.unavailable, "embedded ISRC");
    const plain = await track("510403");
    check(plain && !plain.unavailable, "filename, no number");
    check(
      (await track("510404"))?.unavailable,
      "different sound under same name",
    );
    check((await track("510405"))?.unavailable, "different mix name");
    const l = await read();
    const ids = l.catalog!.linked!.lists[0].ids;
    check(
      ids[0] === pick.id && ids[2] === pick.id,
      "repeated playlist occurrences",
    );
    check(
      pick.source?.cues.some((c) => c.at === 72000),
      "imported cue on the local copy",
    );
    notes.ids = ids;
    notes.copies = { best: pick.id, code: other.id, name: plain.id };
    await open();
    const previous = (await status()).progress.run;
    await callBP("music_add", { fixture: "second" });
    await ready(previous);
    await wait(
      () => document.querySelectorAll(".musicSource").length === 2,
      "two folders",
    );
    const control = document
      .querySelector('[data-id="music-best"]')!
      .getBoundingClientRect();
    const label = document
      .querySelector(".musicMatch strong")!
      .getBoundingClientRect();
    check(
      control.right < label.left && control.bottom >= label.top,
      "preference label on the same line",
    );
    await photo("music-folders");
    await click("music-best");
    notes.original = (await checkBest(".mp3")).id;
    await click("music-best");
    await checkBest(".flac");
    await close();
    await click("menu-Library");
    await click("beatport-open");
    const bp = await wait(
      () => document.querySelector<HTMLElement>('[data-bp-track="510401"]'),
      "matched track",
    );
    bp.click();
    await wait(
      () =>
        document.querySelector('[data-id="bp-detail"] [data-bp-match="audio"]'),
      "audio comparison",
    );
    await photo("music-copy");
    await click("bp-music-folders");
    await wait(
      () => document.querySelectorAll(".musicSource").length === 2,
      "same roots in both views",
    );
    await photo("music-beatport");
    await click("music-back");
    await click("bp-done");
    const untouched = await snap();
    check(
      untouched.view.board.decks.every((d) => !d.playing && !d.length) &&
        !untouched.record,
      "a match never starts audio",
    );
    await send("qa_phase", { phase: "save-more", set: true });
    await wait(
      async () => {
        const s = await track("510407");
        return s && !s.unavailable ? s : null;
      },
      "new file without reopening a window",
      85000,
    );
    notes.arrival = (await track("510407"))?.id;
    notes.watcher = await status();
  } else {
    const saved = await ready();
    check(saved.roots.length === 2 && saved.prefer, "restored settings");
    const best = await checkBest(".flac");
    const newOne = await wait(
      async () => {
        const t = await track("510406");
        return t && !t.unavailable ? t : null;
      },
      "new AIFF after restart",
      35000,
    );
    notes.restart = await status();
    notes.newOne = newOne.id;
    const target = await wait(
      () =>
        document.querySelector<HTMLElement>('.song[data-beatport="510401"]'),
      "playlist row",
    );
    target.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, button: 0 }),
    );
    const d = (
      await until("load matched recording", (s) => s.view.board.decks[0].length)
    ).view.board.decks[0];
    check(d.id === best.id && !d.playing, "load exact verified file paused");
    await click("play0");
    await until(
      "manual start",
      (s) => s.view.board.decks[0].playing && s.view.board.decks[0].pos > 0,
    );
    await open();
    await click("music-check");
    await wait(
      async () => (await status()).progress.phase === "paused",
      "yield to playback",
    );
    await wait(
      () =>
        document
          .querySelector(".musicProgress")
          ?.textContent?.includes("resume"),
      "pause notice",
    );
    await photo("music-playing");
    await close();
    await click("play0");
    await until("manual stop", (s) => !s.view.board.decks[0].playing);
    await ready(saved.progress.run);
    notes.loaded = (await snap()).view.board.decks[0].id;
    await open();
    await click("music-remove");
    await wait(async () => (await status()).roots.length === 1, "removed root");
    await close();
    check(
      (await read()).songs.some((s) => s.id === best.id),
      "stop checks preserves library",
    );
    notes.stopped = true;
  }
}
