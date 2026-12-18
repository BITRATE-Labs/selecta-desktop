import { send, type SampleCut, type Snapshot, type Review } from "./api";
import type { harness } from "./trial";
function check(b: unknown, text: string): asserts b {
  if (!b) throw Error(text);
}
const el = (id: string) =>
  document.querySelector<HTMLElement>('[data-id="' + id + '"]');
const hit = (s: number) => [
  [s, 0x38, 127],
  [s, 0x38, 0],
];
const pad = (s: Snapshot) =>
  (s.room?.group?.samples ?? s.samples)?.find((p) => p.index === 8);
const active = (s: Snapshot) => s.view.board.sampler?.mask === 256;
export async function sampleTest(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { snap, sleep, click, until, wait, lib, input } = h;
  const host = name === "cuts-host",
    friend = name === "cuts-friend",
    room = host || friend;
  const mark = (phase: string) => send("qa_phase", { phase, set: true });
  const reach = (phase: string) =>
    wait(() => send<boolean>("qa_phase", { phase }), phase, 40000);
  async function photo(id: string) {
    await sleep(180);
    await mark(id);
    await reach("seen-" + id);
  }
  const close = () =>
    document
      .querySelector<HTMLButtonElement>(
        'dialog[open] button[aria-label="Close"]',
      )!
      .click();
  const context = (target: Element) =>
    target.dispatchEvent(
      new MouseEvent("contextmenu", {
        button: 2,
        bubbles: true,
        cancelable: true,
      }),
    );
  const grid = () => {
    const g = el("cut-grid")!.dataset;
    return {
      start: Number(g.start),
      end: Number(g.end),
      step: Number(g.step),
      beat: Number(g.beat),
      grid: Number(g.grid),
    };
  };
  const crate = await lib();
  notes.local = crate.demos;
  if (name === "cuts-review") {
    const visible = await until("restored sampler", (s) => pad(s)?.ready);
    notes.reopened = pad(visible);
    await click("mode-0-sampler");
    await click("page-0");
    await wait(
      () => el("pad-0-0")?.dataset.hint?.includes("Orchard break"),
      "restored label",
    );
    context(el("pad-0-0")!);
    await wait(() => el("cut-grid"), "reopened cut");
    check(
      grid().start === pad(visible)?.cut.start &&
        grid().end === pad(visible)?.cut.end,
      "changed range on restart",
    );
    await click("sample-reset");
    await until("restore original", (s) => !pad(s));
    close();
    const list = await h.takes();
    const solo = list.find(
      (t) => t.info.actor === "solo" && t.name !== "example" && !t.info.wav,
    )!;
    check(solo?.info.replay, "replay-only take");
    const history = await send<Review>("review", { key: solo.name });
    check(
      history.complete && !history.master,
      "replay depended on audio recording",
    );
    const e = history.events.find((e) => e.change.cut);
    check(e && e.change.value === 9, "recorded cut");
    await send("seek", { at: e.at + 100 });
    await send("listen");
    await until(
      "reconstructed sample",
      (s) => s.review?.playing && s.review.cursor > e.at + 7200,
    );
    await send("listen");
    notes.readOnly = await send("sample_edit", { index: 8, clear: true }).then(
      () => false,
      () => true,
    );
    check(notes.readOnly, "live pad assignment in review");
    notes.reviewCut = e.change.cut;
    notes.replay = solo.name;
    await send("export");
    return;
  }
  if (room) {
    if (host) {
      await send("room", { ip: "127.0.0.1", name: "Willow" });
      await until("created", (s) => s.room?.online);
      await send("qa_invite");
    } else
      await wait(
        () =>
          send("qa_join").then(
            () => true,
            () => false,
          ),
        "room",
      );
    await until(
      "two participants",
      (s) =>
        s.room?.online &&
        s.room?.group?.people.filter((p) => p.live).length === 2,
    );
  }
  notes.take = await send<string>("start", { replay: true, wav: true });
  if (!friend) {
    const id = crate.demos[0];
    if (host) await send("privacy", { id, private: true });
    const row = await wait(
      () => document.querySelector('.song[data-track="' + id + '"]'),
      "local row",
    );
    context(row);
    await click("sample-track");
    await wait(() => el("cut-grid"), "grid");
    await click("sample-page-1");
    input(el("cut-name") as HTMLInputElement, "Orchard break");
    const zoom = [];
    for (const step of [64, 16, 4, 1]) {
      await click("cut-step-" + step);
      const g = grid();
      check(g.step === step, "zoom " + step);
      await click("cut-later");
      const f = grid();
      check(f.start === Math.round(g.grid + g.beat * step), "in snap " + step);
      await click("cut-earlier");
      check(grid().start === 0, "first beat " + step);
      zoom.push(f);
    }
    notes.zoom = zoom;
    await click("cut-step-16");
    await click("cut-later");
    await click("cut-end");
    // Moving In onto Out at 64 beats pushes Out to 128. Verify this
    // behavior explicitly before stepping it back to beat 32.
    check(
      grid().end === Math.round((128 * 48000 * 60) / 174),
      "crossed endpoints",
    );
    for (let n = 0; n < 6; n++) await click("cut-earlier");
    const bounds = grid();
    check(
      bounds.start === Math.round((16 * 48000 * 60) / 174) &&
        bounds.end === Math.round((32 * 48000 * 60) / 174),
      "cut positions",
    );
    const cut: SampleCut = { source: id, start: bounds.start, end: bounds.end };
    notes.cut = cut;
    await click("sample-preview");
    const cue = await until(
      "local audition",
      (s) => s.audition != null && s.audition > bounds.start + 1500,
    );
    check(
      !cue.view.levels.master && !cue.view.levels.sampler && !active(cue),
      "preview leaked into the mix",
    );
    await photo(host ? "private-cut" : "editor");
    await click("sample-preview");
    await until("audition stopped", (s) => s.audition == null);
    const before = (await snap()).room?.group?.sent;
    await click("sample-save");
    if (host) {
      check(
        !pad(await snap()) &&
          el("sample-save")?.textContent?.includes("private"),
        "private cut sent without confirmation",
      );
      check(
        (await snap()).room?.group?.sent === before,
        "unapproved sample bytes",
      );
      await click("sample-save");
    }
    await until(
      "cut loaded",
      (s) =>
        pad(s)?.ready && s.pads.banks[0] === "sampler" && s.pads.pages[0] === 1,
    );
    close();
  } else {
    await until("shared cut arrived", (s) => pad(s)?.ready);
    await click("mode-0-sampler");
    await click("page-0");
    await mark("pad-received");
  }
  const armed = await until(
    "custom pad",
    (s) => pad(s)?.ready && s.pads.pages[0] === 1,
  );
  notes.pad = pad(armed);
  check(
    !active(armed) && !armed.view.board.decks.some((d) => d.length),
    "sample started early or replaced deck",
  );
  if (host) await reach("pad-received");
  if (!friend) await click("pad-0-0");
  const after = await until(
    "mouse strike",
    (s) => active(s) && s.view.levels.sampler,
  );
  check(
    after.view.board.sampler?.cuts?.[8]?.source === pad(armed)?.cut.source,
    "wrong cut",
  );
  if (room) {
    if (host)
      await send("lead", { change: { action: "offer", target: "dj-2" } });
    if (friend) {
      const s = await until(
        "clock offered",
        (s) => s.room?.group?.timing.proposal,
      );
      await send("lead", {
        change: { action: "accept", id: s.room!.group!.timing.proposal!.id },
      });
    }
    const switched = await until(
      "new clock",
      (s) => s.room?.group?.timing.leader === "dj-2",
    );
    notes.transfer = switched.room!.group!.timing.switched_at;
    check(
      active(switched) && switched.record && pad(switched)?.ready,
      "active sound interrupted by handoff",
    );
  } else await photo("pads");
  if (friend || !room) {
    await sleep(600);
    await send("qa_midi", { packets: hit(0x97) });
    await sleep(1370);
    await send("qa_midi", { packets: hit(0x98) });
  }
  const end = await until("hardware stop", (s) => !active(s));
  notes.last = end.view.at;
  notes.late = end.late;
  check(
    !end.late && !end.room?.group?.misses && !end.room?.group?.during_play,
    "timing error",
  );
  if (room) {
    notes.sent = end.room?.group?.sent;
    notes.received = end.room?.group?.received;
    await mark(name);
    await reach(friend ? "cuts-host" : "cuts-friend");
  }
  await sleep(250);
  await send("stop");
  if (!room) {
    notes.replay = await send("start", { wav: false, replay: true });
    await send("qa_midi", { packets: hit(0x97) });
    await until("record another strike", active);
    await sleep(600);
    await send("stop");
  } else {
    await mark(name + "-done");
    await reach((friend ? "cuts-host" : "cuts-friend") + "-done");
  }
}
