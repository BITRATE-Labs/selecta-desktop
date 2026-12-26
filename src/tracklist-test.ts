// Drive the same local export controls a DJ uses after a recording.
import { send } from "./api";
import type { harness } from "./trial";

export async function tracklistTest(
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { click, input, wait, until, sleep, snap } = h;
  // The acceptance profile intercepts the final clipboard boundary. Exercise
  // native validation and the actual button without changing the user's clipboard.
  const writes: string[] = [];
  let deny = true;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        if (deny) throw Error("Test clipboard unavailable");
        writes.push(text);
      },
    },
  });
  async function copyReview(expected: unknown) {
    const start = writes.length;
    await click("tracklist-copy");
    await wait(
      () =>
        writes.length > start &&
        id("copy").textContent?.includes("JSON copied"),
      "copied JSON",
    );
    const text = writes[start];
    const publicFields = [
      "version",
      "sampleRate",
      "frames",
      "entries",
      "label",
      "start",
      "end",
    ];
    check(
      writes.length === start + 1 &&
        JSON.stringify(JSON.parse(text), publicFields) ===
          JSON.stringify(expected, publicFields),
      "copied the reviewed projection",
    );
    return text;
  }
  function check(ok: unknown, label: string): asserts ok {
    if (!ok) throw Error(label);
  }
  function id<T extends HTMLElement = HTMLInputElement>(key: string) {
    const e = document.querySelector<T>('[data-id="tracklist-' + key + '"]');
    check(e, "Missing " + key);
    return e;
  }
  const mark = async (phase: string) => {
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      "picture " + phase,
    );
  };
  const preview = async () => {
    await click("tracklist-preview");
    const pre = await wait(
      () => document.querySelector(".tlJson pre"),
      "JSON preview",
    );
    return JSON.parse(pre.textContent!) as {
      frames: number;
      entries: { label: string; start: number; end: number }[];
    };
  };
  await send("qa_screen", { width: 1440, height: 960, scale: 1.25 });
  await click("takes");
  await click("open-example");
  const before = await until(
    "offline recording",
    (s) => s.review !== null && !!s.review,
  );
  check(!before.review!.playing, "playing at open");
  await click("tracklist");
  await wait(() => document.querySelector(".tlItem"), "tracklist edit");
  check(
    id<HTMLButtonElement>("preview").disabled &&
      !id("label0").value &&
      !id("label1").value,
    "nothing shared by default",
  );
  await click("tracklist-description");
  await wait(
    () => document.querySelector('[data-id="tracklist-credit1"]'),
    "draft credits",
  );
  check(
    !document.querySelector('[data-id="tracklist-credit2"]'),
    "consecutive duplicate",
  );
  input(id("credit0"), "Night - Tide");
  await sleep(70);
  input(id("credit1"), "ID");
  await sleep(70);
  await click("tracklist-preview");
  const draft = await wait(
    () => document.querySelector(".tlDescription"),
    "description preview",
  );
  check(
    draft.textContent === "Track List:\n1. Night - Tide\n2. ID" &&
      !writes.length,
    "review before copy",
  );
  deny = false;
  await click("tracklist-copy");
  await wait(() => writes.length === 1, "copy description");
  check(writes[0] === draft.textContent, "description changed after review");
  notes.description = writes.pop();
  deny = true;
  await click("tracklist-edit");
  await click("tracklist-vrdex");
  check(
    !id("label0").value && !id("label1").value,
    "draft credits leaked into VRDex",
  );
  input(id("label0"), "C:/Music/Unreleased.wav");
  await click("tracklist-preview");
  await wait(() => document.querySelector(".tlError"), "no local paths");
  input(id("label0"), "Night Tide");
  await sleep(70);
  input(id("label1"), "Signal Blue");
  await sleep(70);
  await click("tracklist-include1");
  await click("tracklist-trim");
  input(id("start"), "0:01.5");
  await sleep(70);
  input(id("end"), "3100000f");
  await sleep(100);
  const short = await preview();
  check(
    short.frames === 3028000 &&
      short.entries.length === 2 &&
      short.entries[1].start === 2841103 &&
      short.entries[1].end === 3028000,
    "trim and opt-out",
  );
  notes.trim = short;
  check(!writes.length, "preview must not touch the clipboard");
  await click("tracklist-copy");
  await wait(
    () =>
      document
        .querySelector(".tlError")
        ?.textContent?.includes("Couldn’t copy"),
    "no false clipboard success",
  );
  deny = false;
  notes.trimmedClipboard = await copyReview(short);
  await click("tracklist-edit");
  await click("tracklist-trim");
  await click("tracklist-include1");
  await mark("edit-labels");
  const full = await preview();
  check(
    full.entries.length === 3 && full.frames === 3177931,
    "three measured passages",
  );
  await mark("review-labels");
  notes.clipboard = await copyReview(full);
  await click("tracklist-save");
  await wait(
    () => document.querySelector('[data-id="tracklist-path"]'),
    "saved path",
  );
  notes.path = id("path").value;
  check(
    (await copyReview(full)) === notes.clipboard,
    "copy after saving still shares JSON",
  );
  notes.preview = full;
  await click("tracklist-done");
  const after = await snap();
  check(
    after.review &&
      !after.review.playing &&
      after.review.cursor === before.review!.cursor,
    "export moved playback",
  );
  // Hide a previously included edit and verify the fields disappear too.
  const privateId = before.review!.inspect.sound.decks[1].id;
  const lockTrack = () => send("privacy", { id: privateId, private: true });
  let blocked = false;
  try {
    await lockTrack();
  } catch (e) {
    blocked = String(e).includes("read-only");
  }
  check(blocked, "review must never change library privacy");
  await click("leave-review");
  await until("back at the decks", (s) => !s.review);
  await lockTrack();
  await click("takes");
  await click("open-example");
  await until("review after privacy change", (s) => s.review);
  await click("tracklist");
  await wait(
    () => document.querySelector(".tlItem"),
    "remaining shareable item",
  );
  check(
    document.querySelectorAll(".tlItem").length === 1 &&
      !document.querySelector('[data-id="tracklist-label1"]'),
    "private edit appeared",
  );
  notes.private = true;
  await click("tracklist-description");
  await wait(
    () => document.querySelector('[data-id="tracklist-credit0"]'),
    "remaining draft credit",
  );
  check(
    document.querySelectorAll(".tlCredit").length === 1,
    "private draft credit appeared",
  );
}
