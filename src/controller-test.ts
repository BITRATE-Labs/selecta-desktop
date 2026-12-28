// Entirely synthetic E1 traffic in an isolated packaged WebView. These are
// literal wire fixtures, independent of the decoder's control-name map.
import {
  type Midi,
  type Side,
  type Snapshot,
  send,
  defaultSides as sides,
  HZ,
} from "./api";
import type { harness } from "./trial";
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
const near = (a: number, b: number, tol = 0.00001) => Math.abs(a - b) < tol;
const el = (id: string) =>
  document.querySelector<HTMLElement>('[data-id="' + id + '"]')!;
function select(id: string, value: string) {
  const input = el(id) as HTMLSelectElement;
  input.value = value;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
type Packet = [number, number, number];
const hit = (s: number, n: number): Packet[] => [
  [s, n, 127],
  [s, n, 0],
];
const pair = (s: number, n: number, value: number): Packet[] => [
  [s, n, Math.floor(value / 128)],
  [s, n + 32, value % 128],
];
export async function controllerTest(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { snap, lib, click, wait, until, sleep, live, input, takes } = h;
  const charts: Record<string, unknown> = {};
  notes.charts = charts;
  const trace: { at: number; packets: Packet[]; port: string }[] = [];
  notes.wire = trace;
  async function tag(label: string) {
    await sleep(370);
    charts[label] = { at: Date.now(), boxes: h.layoutCheck() };
    await sleep(390);
  }
  const midi = () => send<Midi>("midi");
  const lights = () => send<Packet[]>("qa_lights");
  const tx = async (packets: Packet[], port = "lab-flx") => {
    trace.push({ at: Date.now(), packets, port });
    await send("qa_midi", { port, packets });
  };
  const press = async (s: number, n: number) => tx(hit(s, n));
  const cc = async (s: number, n: number, value: number) =>
    tx(pair(s, n, value));
  const track = (s: Snapshot, i: Side = 0) => s.view.board.decks[i];
  const openReplay = async (key: string) => {
    await click("takes");
    await click("open-" + key);
    // A stereo master opens with empty decks until its control history arrives.
    return until(
      "read-only replay timeline",
      (s) => s.review?.key === key && !s.review.timeline_loading,
    );
  };
  const rows = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-pane="0"] .song'),
    ).map((x) => x.dataset.track);
  const close = async () => {
    document
      .querySelector<HTMLButtonElement>(
        'dialog[open] button[aria-label="Close"]',
      )!
      .click();
    await wait(() => !document.querySelector("dialog[open]"), "closed");
  };
  const initial = await midi();
  check(
    initial.profile.device?.includes("simulated") && initial.ports.length === 2,
    "Missing isolated input",
  );
  if (name.startsWith("flx-models")) {
    const port = "lab-alt";
    const openPorts = async () => {
      await click("midi-settings");
      (await wait(() => el("midi-ports"), "port picker")).click();
      await wait(() => el("midi-in"), "controller picker");
    };
    const checkRestoredPorts = async () => {
      check(
        initial.mapping.routing?.slots.join(",") === "4,7,0,3",
        "Four channel assignment lost on restart",
      );
      await openPorts();
      check(
        initial.profile.model === "FLX6" &&
          initial.pinned &&
          (el("midi-model") as HTMLSelectElement)?.value === "FLX6" &&
          (el("midi-out") as HTMLSelectElement).value === "0",
        "Controller choice lost on restart",
      );
      select("midi-in", "-1");
      await click("midi-save-ports");
      await wait(
        async () => (await midi()).profile.model === "FLX10",
        "auto-detect restored",
      );
      await wait(() => el("flx-time"), "jog screen options restored");
      check(
        (await midi()).mapping.routing?.slots.join(",") === "0,1,2,3",
        "A different controller inherited the last assignments",
      );
      await click("check-start");
      await wait(() => el("checking"), "restored controller check");
      check(!el("test-meters"), "sweep available with no physical light port");
      const denied = await send("midi_check", { action: "sweep" }).then(
        () => false,
        () => true,
      );
      check(denied, "sweep started without a light output");
      await click("lamp-2");
      const meter = async () =>
        (await lights()).find(([s, n]) => s === 0xb2 && n === 2)?.[2];
      check((await meter()) === 95, "missing FLX10 channel 3 meter");
      await tx(hit(0x92, 86));
      check(
        (await meter()) === undefined,
        "line input received a software meter",
      );
      await tx(hit(0x92, 87));
      check((await meter()) === 95, "USB did not regain its meter");
      await click("check-stop");
      await wait(() => !el("checking"), "close controller check");
      notes.restored = true;
      await close();
    };
    const checkLayers = async () => {
      await click("midi-settings");
      await wait(() => el("edit-deck-order"), "deck assignment editor");
      await click("edit-deck-order");
      for (const key of [
        "left-1",
        "left-3",
        "left-7",
        "right-2",
        "right-4",
        "right-8",
      ]) {
        await click("route-" + key);
      }
      await click("swap-deck-order");
      await tag("FLX4Assignments");
      await click("apply-deck-order");
      await until(
        "reversed controller sides",
        (s) => s.midi_sides?.join(",") === "3,2",
      );
      await wait(() => el("select-left-8"), "eight deck order");
      await click("select-left-8");
      await until("direct deck select", (s) => s.midi_sides?.[0] === 7);
      await wait(
        () => !el("next-left").matches(":disabled"),
        "available next button",
      );
      await click("next-left");
      await until("wrap left", (s) => s.midi_sides?.[0] === 3);
      await tag("FLX4Select");
      await click("learn-next-left");
      await wait(
        () => el("mapping-label")?.textContent === "Next deck on left",
        "Deck Select in MIDI Learn",
      );
      await tx(hit(0x9f, 47), "lab-spare");
      await wait(() => el("assign-binding"), "learn a spare button");
      await click("assign-binding");
      await wait(
        async () => !!(await midi()).mapping.controls["mix.nextleft"],
        "button saved",
      );
      await click("learn-done");
      await wait(
        () => !document.querySelector("dialog[open]"),
        "MIDI Learn closed",
      );
      await tx(
        [
          [0x9f, 47, 127],
          [0x9f, 47, 127],
          [0x9f, 47, 0],
        ],
        "lab-spare",
      );
      await until(
        "learned next acts once",
        (s) => s.midi_sides?.join(",") === "7,2",
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: ".", code: "Period" }),
      );
      await until(
        "keyboard deck select",
        (s) => s.midi_sides?.join(",") === "7,6",
      );
      await wait(
        () =>
          el("clone-7")?.querySelector("span")?.textContent === "L" &&
          el("clone-6")?.querySelector("span")?.textContent === "R",
        "reversed deck number labels",
      );
      notes.assignments = (await midi()).mapping.routing;
    };
    const checkFourChannels = async () => {
      await click("midi-settings");
      await wait(() => el("edit-deck-order"), "four channel editor");
      await click("edit-deck-order");
      await wait(() => el("channel-4"), "physical mixer channels");
      for (const [index, target] of [5, 8, 1, 4].entries()) {
        const id = "channel-" + (index + 1);
        select(id, String(target));
        await wait(
          () => (el(id) as HTMLSelectElement)?.value === String(target),
          "channel " + (index + 1),
        );
      }
      await tag("FourChannelOrder");
      await click("apply-deck-order");
      await wait(
        async () =>
          (await midi()).mapping.routing?.slots.join(",") === "4,7,0,3",
        "four mixer strips map independently",
      );
      await wait(() => el("channel-map-4"), "physical labels");
      for (const [index, target] of [5, 8, 1, 4].entries()) {
        check(
          el("channel-map-" + (index + 1)).querySelector("strong")
            ?.textContent === String(target),
          "channel summary",
        );
      }
      await tag("FourChannelAssigned");
      notes.fourChannels = (await midi()).mapping.routing;
      await close();
    };
    if (name === "flx-models-resume") return checkRestoredPorts();
    const checkLights = async (last: number) => {
      await click("lamp-" + last);
      await wait(
        async () => (await midi()).check?.lamp === last,
        "lamp request",
      );
      const frame = await lights();
      check(
        frame.some(([s, n, v]) => s === 0x90 + last && n === 11 && v === 127) &&
          frame.some(([s, n, v]) => s === 0xb0 + last && n === 2 && v > 0),
        "wrong play or level feedback",
      );
      check(
        !frame.some(([s, n]) => s === 0x9f && n > 3),
        "FLX10 display traffic",
      );
      return frame;
    };
    const checkModel = async (model: "FLX4" | "FLX6") => {
      await openPorts();
      if (model === "FLX4") {
        select("midi-in", "1");
        await wait(() => el("midi-model"), "generic input");
        check(
          el("midi-save-ports").matches(":disabled"),
          "Unidentified input guessed a profile",
        );
      }
      select("midi-model", model);
      await wait(() => !el("midi-out").matches(":disabled"), "model selected");
      select("midi-out", "0");
      await click("midi-save-ports");
      await wait(
        async () => (await midi()).profile.model === model,
        "apply " + model,
      );
      await wait(
        () =>
          el("flx-profile")?.querySelector("header strong")?.textContent ===
          "DDJ-" + model,
        "correct model shown",
      );
      check(!el("flx-time"), "Screen setting on a controller without screens");
      await tag(model + "Ports");
      await click("check-start");
      await wait(() => el("checking"), "diagnostics");
      const last = model === "FLX4" ? 1 : 3;
      check(
        !!el("lamp-3") === (last === 3),
        "light controls for wrong number of decks",
      );
      await tx(hit(0x90 + last, 11), port);
      const read = (await midi()).check!;
      check(
        read.model === model &&
          read.last?.target === (last === 1 ? "b.play" : "d.play"),
        "play address",
      );
      await tx(hit(0x97 + 2 * last, 32), port);
      const card = (await midi()).check?.jump;
      check(
        card?.deck === last + 1 && card.taps[0].releases === 1,
        "pad tap missed",
      );
      const frame = await checkLights(last);
      await tag(model + "Check");
      if (model === "FLX6") {
        await tx([[0x93, 13, 127], ...pair(0xb3, 19, 16200)], port);
        check(
          (await midi()).check?.last?.target === "mix.samplelevel",
          "sampler switch in check",
        );
      }
      await click("check-stop");
      await wait(() => !el("checking"), "leave test mode");
      await close();
      const before = track(await snap(), last).fader;
      await tx(pair(0xb0 + last, 19, 8127), "lab-flx");
      check(
        track(await snap(), last).fader === before,
        "unselected controller still drove fader",
      );
      if (model === "FLX6") {
        await tx(pair(0xb3, 19, 10100), port);
        check(
          (await midi()).profile.last === "mix.samplelevel" &&
            track(await snap(), 3).fader === before,
          "changed sampler fader moved deck 4",
        );
        await tx([[0x93, 13, 0]], port);
      }
      await tx(pair(0xb0 + last, 19, 4791), port);
      await until("live deck fader", (s) =>
        near(track(s, last).fader, 4791 / 16383),
      );
      notes[model] = { deck: last + 1, card, lights: frame.length };
      if (model === "FLX4") await checkLayers();
      else await checkFourChannels();
    };
    for (const model of ["FLX4", "FLX6"] as const) await checkModel(model);
    return;
  }
  if (name === "flx10-plus" || name === "flx10-restart") {
    const { controllerPlus } = await import("./controller-plus-test");
    await controllerPlus(name, notes, h, {
      press,
      tx,
      cc,
      midi,
      close,
      select,
      lights,
      track,
      el,
      tag,
      openReplay,
    });
    notes.packets = trace.reduce((sum, row) => sum + row.packets.length, 0);
    return;
  }
  if (name === "flx10-resume") {
    const take = (await takes()).find((t) => t.name !== "example")!;
    check(take, "First pass needs to save its replay before a restart test");
    notes.original = take.name;
    check(
      initial.settings.remaining &&
        !initial.settings.fader_start &&
        initial.settings.ticks === 2400 &&
        initial.mapping.controls["b.fader"]?.port === "lab-spare",
      "Profile restore",
    );
    check((await lib()).catalog?.jumps2?.[1] === 3, "Custom second page lost");
    notes.restored = true;
    const prior = await openReplay(take.name);
    await tx([
      ...hit(0x90, 11),
      ...hit(0x91, 84),
      ...pair(0xb0, 19, 0),
      ...hit(0x94, 71),
      ...hit(0x96, 70),
      ...hit(0x97, 0),
    ]);
    await sleep(200);
    const after = await snap();
    check(
      after.review?.cursor === prior.review!.cursor &&
        JSON.stringify(after.review?.inspect.sound) ===
          JSON.stringify(prior.review?.inspect.sound),
      "Review sent a live change",
    );
    check((await lights()).length === 0, "Review leaked a live output");
    notes.reviewLocked = true;
    await send("export");
    await click("retry");
    await until(
      "all cues in new take",
      (s) =>
        s.record?.[1] &&
        !s.record[2] &&
        s.view.board.decks.slice(0, 4).every((d) => d.length && !d.playing),
    );
    await cc(0xb1, 19, 16383);
    await sleep(140);
    check(
      track(await snap(), 1).fader === 0,
      "Broken fader revived after restart",
    );
    await tx([[0xb3, 12, 40]], "lab-spare");
    await until("replacement after restart", (s) =>
      near(track(s, 1).fader, 40 / 127),
    );
    await press(0x90, 11);
    await until("new take", (s) => track(s).playing);
    await sleep(450);
    await press(0x90, 11);
    await until("new take stopped", (s) => !track(s).playing);
    await click("capture");
    await wait(
      async () =>
        (await takes()).filter((t) => t.name !== "example").length === 2,
      "separate take",
    );
    await click("map-decks");
    await click("target-b.fader");
    await click("remove-binding");
    await click("confirm-remove");
    await wait(
      async () => !(await midi()).mapping.controls["b.fader"],
      "clear override",
    );
    await click("learn-done");
    await cc(0xb1, 19, 32);
    await until("original pair restored", (s) =>
      near(track(s, 1).fader, 32 / 16383),
    );
    notes.nativeRestored = true;
    return;
  }
  check(
    initial.settings.automatic &&
      initial.settings.feedback &&
      !initial.settings.remaining,
    "fresh defaults",
  );
  await click("midi-settings");
  await wait(() => el("flx-profile"), "profile");
  // Send two edits from one paint. An old full-form save would reset one.
  el("flx-time").click();
  el("flx-fader").click();
  await wait(async () => {
    const { settings } = await midi();
    return (
      settings.remaining &&
      settings.fader_start &&
      (el("flx-time") as HTMLInputElement).checked &&
      (el("flx-fader") as HTMLInputElement).checked
    );
  }, "concurrent time and fader preferences");
  await click("flx-fader");
  await wait(
    async () => !(await midi()).settings.fader_start,
    "fader start off",
  );
  notes.simultaneousEdits = true;
  document.querySelector<HTMLDetailsElement>(".flx details")!.open = true;
  input(el("flx-ticks") as HTMLInputElement, "2100");
  await sleep(70);
  document.querySelector<HTMLButtonElement>(".calibrate button")!.click();
  await wait(
    async () => (await midi()).settings.ticks === 2100,
    "manual sensitivity",
  );
  await click("flx-measure");
  await tx([
    [0xb2, 34, 69],
    ...Array.from({ length: 60 }, (): Packet => [0xb2, 34, 104]),
    [0xb0, 33, 112],
    [0xb2, 34, 59],
  ]);
  await wait(
    async () => (await midi()).profile.turn?.ticks === 2400,
    "one wheel only, signed count",
  );
  await tag("Calibration");
  await click("flx-use");
  await wait(
    async () => (await midi()).settings.ticks === 2400,
    "measured jog calibration",
  );
  const calibrated = (await midi()).settings;
  check(
    calibrated.remaining && !calibrated.fader_start,
    "calibration changed time or fader settings",
  );
  notes.calibration = { ticks: 2400, source: "synthetic turn" };
  await cc(0xb6, 13, 11468);
  await wait(
    () => el("recent-midi")?.textContent?.includes("Headphone level"),
    "Last input readout",
  );
  notes.lastControl = true;
  await tag("FLX10");
  await close();
  const ids = rows();
  check(ids.length >= 4, "Four demo rows required");
  // Back to playlists and back to tracks. Turning + Load in one burst
  // must use the new row, even if React has not committed a paint yet.
  await press(0x96, 101);
  await wait(() => document.querySelector(".controllerTree"), "browse sources");
  await press(0x96, 70);
  await wait(() => !document.querySelector(".controllerTree"), "browse tracks");
  check(!track(await snap()).length, "Entering a playlist loaded a deck");
  const shelf = '[data-pane="0"] .song';
  document.querySelector<HTMLElement>(shelf)?.click();
  await wait(
    () => document.querySelector(shelf + ".selected"),
    "mouse selection",
  );
  // By #, four quick Load presses take four rows in order.
  const heading = (id: string, pane = 0) =>
    document
      .querySelector<HTMLElement>(`[data-pane="${pane}"] [data-id="${id}"]`)!
      .click();
  heading("sort-order");
  await sleep(150);
  document.querySelector<HTMLElement>(shelf)!.click();
  await sleep(150);
  const numbered = rows();
  await tx(sides.flatMap((i) => hit(0x96, 70 + i)));
  await until("four loads by #", (s) =>
    sides.every((i) => track(s, i).id === numbered[i] && track(s, i).length),
  );
  const chosen = (list: string) =>
    Array.from(document.querySelectorAll(list)).findIndex((row) =>
      row.matches(".selected"),
    );
  const fifth = Math.min(4, numbered.length - 1);
  await wait(() => chosen(shelf) === fifth, "next row selected after loading");
  const otherShelf = '[data-pane="1"] .song';
  heading("sort-order", 1);
  await sleep(150);
  document.querySelector<HTMLElement>(otherShelf)!.click();
  await sleep(150);
  await press(0x96, 71);
  await wait(() => chosen(otherShelf) === 1, "next row selected in pane 2");
  check(chosen(shelf) === fifth, "Pane 1 moved with pane 2");
  notes.numbered = numbered.slice(0, 4);
  heading("sort-title");
  await sleep(150);
  document.querySelector<HTMLElement>(shelf)!.click();
  await sleep(150);
  const picks = [1, 2, 3, 0];
  notes.picks = picks.map((n) => ids[n]);
  for (const i of sides) {
    await tx([[0xb6, 64, i === 3 ? 125 : 1], ...hit(0x96, 70 + i)]);
    await until(
      "browse + load deck " + (i + 1),
      (s) => track(s, i).id === ids[picks[i]] && track(s, i).length,
    );
    await wait(
      () => {
        const selected = document.querySelectorAll<HTMLElement>(
          shelf + ".selected",
        );
        return (
          selected.length === 1 && selected[0].dataset.track === ids[picks[i]]
        );
      },
      "highlight follows browse + load deck " + (i + 1),
    );
  }
  notes.deckLayers = sides.map((i) => i + 1);
  await tx([
    [0x90, 60, 127],
    [0x92, 60, 0],
    [0x90, 63, 127],
    [0x90, 54, 127],
  ]);
  await until(
    "layer 1 touch",
    (s) => s.pads.layer[0] && s.pads.shift[0] && track(s).jog?.touch,
  );
  await tx([
    [0x90, 60, 0],
    [0x92, 60, 127],
  ]);
  await until(
    "layer 3 safely releases 1",
    (s) =>
      !s.pads.layer[0] &&
      s.pads.layer[2] &&
      !s.pads.shift[0] &&
      !track(s).jog?.touch,
  );
  await tx([...hit(0x92, 23), ...hit(0x92, 1)]);
  await tx([[0x92, 54, 127]]);
  await until(
    "bend only",
    (s) => s.pads.bend_only[2] && !track(s, 2).jog?.touch,
  );
  check(
    (await lights()).some(([s, n, v]) => s === 0x9f && n === 0x16 && v === 0),
    "elapsed mode on 3",
  );
  await tx([[0x92, 54, 0], ...hit(0x92, 23), ...hit(0x92, 9)]);
  check(
    (await lights()).some(([s, n, v]) => s === 0x9f && n === 0x16 && v === 127),
    "remaining time on 3",
  );
  notes.layerRelease = true;
  const start = 1500000;
  const seek = async (i: Side, x: number) => {
    await live(i, "seek", x);
    await until("seek on deck " + (i + 1), (s) =>
      near(track(s, i).pos, x, 0.03),
    );
  };
  for (const i of sides) {
    await seek(i, start);
    await tx([
      ...pair(0xb0 + i, 19, 8192 + i),
      ...pair(0xb0 + i, 15, 8192),
      ...pair(0xb6, 23 + i, 8192),
    ]);
    await until(
      "high resolution deck " + i,
      (s) =>
        near(track(s, i).fader, (8192 + i) / 16383) &&
        track(s, i).low === 1 &&
        track(s, i).color === 0,
    );
    await cc(0xb0 + i, 19, 16383);
    const beat = (60 * HZ) / track(await snap(), i).marks.bpm;
    const channel = 0x97 + 2 * i;
    await tx([...hit(0x90 + i, 32), ...hit(channel, 0x23)]);
    await until("pad +4 deck " + i, (s) =>
      near(track(s, i).pos, start + 4 * beat, 0.05),
    );
    await tx([[0x90 + i, 63, 127]]);
    await wait(
      () => el("pad-" + i + "-3")?.textContent === "−4",
      "Shift labels on deck " + i,
    );
    if (i === 0) await tag("ShiftJump");
    await press(channel + 1, 0x23);
    await tx([[0x80 + i, 63, 92]]);
    await wait(
      () => el("pad-" + i + "-3")?.textContent === "+4",
      "Unshifted labels on deck " + i,
    );
    await until("shift jump deck " + i, (s) =>
      near(track(s, i).pos, start, 0.05),
    );
  }
  notes.shiftLegends = true;
  await press(0x90, 46);
  await wait(() => el("page-0")?.textContent === "2", "second jump page");
  document.querySelector<HTMLButtonElement>(".deck.a .bankOptions")!.click();
  await wait(() => document.querySelector(".jumpSetup"), "setup");
  const second = document.querySelector<HTMLInputElement>(
    'input[aria-label="Pad 2 beats"]',
  )!;
  check(second.value === "2", "wrong page editor");
  input(second, "3");
  await tag("SecondPage");
  await click("save-pads");
  await wait(
    async () => (await lib()).catalog?.jumps2?.[1] === 3,
    "second page save",
  );
  const beat = (60 * HZ) / track(await snap()).marks.bpm;
  await press(0x97, 0x29);
  await until("custom jump", (s) => near(track(s).pos, start + 3 * beat, 0.06));
  await press(0x97, 0x09);
  await wait(
    async () =>
      (await lib()).catalog?.local[ids[1]!]?.cues.some((c) => c.slot === 9),
    "hot cue 10 stored",
  );
  await seek(0, start);
  await press(0x97, 0x09);
  const hot = await until("hot cue 10 plays", (s) => {
    const d = track(s);
    const elapsed = d.pos - Math.round(start + 3 * beat);
    return d.playing && elapsed >= 0 && elapsed < HZ;
  });
  notes.hotCueStarts = track(hot).starts;
  check(track(hot).starts === 1, "hot cue did not start exactly once");
  await press(0x90, 11);
  await until("pause after hot cue", (s) => !track(s).playing);
  await press(0x97, 0x68);
  await until("sixteenth loop", (s) =>
    near(track(s).loop_out - track(s).loop_in, beat / 16, 0.1),
  );
  await press(0x90, 20);
  await until("exit loop", (s) => track(s).loop_out === 0);
  await press(0x90, 20);
  await until("four beats instead of four bars", (s) =>
    near(track(s).loop_out - track(s).loop_in, beat * 4, 0.1),
  );
  await press(0x90, 76);
  await until("half", (s) =>
    near(track(s).loop_out - track(s).loop_in, beat * 2, 0.1),
  );
  await press(0x90, 77);
  await until("double", (s) =>
    near(track(s).loop_out - track(s).loop_in, beat * 4, 0.1),
  );
  await press(0x90, 20);
  const masterPath: number[] = [];
  const startsBefore = (await snap()).view.board.decks.map((d) => d.starts);
  notes.masterPath = masterPath;
  const confirmMaster = async (side: Side, followed: boolean) => {
    const s = await until(
      "tempo master on deck " + (side + 1),
      (s) =>
        s.view.board.tempo_master === side &&
        (!followed || (track(s, 3).sync && track(s, 3).leader === side)),
    );
    const lit = (await lights()).filter(
      ([status, note, value]) =>
        status >= 0x90 && status <= 0x93 && note === 92 && value > 0,
    );
    check(lit.length === 1 && lit[0][0] === 0x90 + side, "one master light");
    check(
      s.view.board.decks.every(
        (d, i) => !d.playing && d.starts === startsBefore[i],
      ),
      "Master triggered Play",
    );
    masterPath.push(side + 1);
  };
  await confirmMaster(0, false);
  await press(0x90, 92);
  await press(0x93, 88);
  const synced = await until(
    "sync source",
    (s) => track(s, 3).sync && track(s, 3).leader === 0,
  );
  await confirmMaster(0, true);
  for (const side of [1, 1, 3, 0] as const) {
    await press(0x90 + side, 92);
    await confirmMaster(side, true);
  }
  // A tempo handoff holds the accepted BPM until the slider catches it.
  // The first report is just its resting place. Move through centre.
  await tx([...pair(0xb3, 0, 8192), ...pair(0xb3, 0, 16383), ...hit(0x93, 96)]);
  await until(
    "follower range",
    (s) =>
      track(s, 3).range !== track(synced, 3).range && track(s, 3).pitch > 0,
  );
  check(
    track(await snap()).pitch === track(synced).pitch,
    "follower moved source",
  );
  await tx([...hit(0x93, 88), ...hit(0x93, 65), ...hit(0x93, 100)]);
  await until(
    "reset and lock",
    (s) => !track(s, 3).sync && track(s, 3).pitch === 0 && track(s, 3).lock,
  );
  await press(0x93, 53);
  await wait(
    () => el("quant3")?.getAttribute("aria-pressed") === "true",
    "quantize visibility",
  );
  await press(0x93, 53);
  await until("manual timing", (s) => !s.pads.quant[3]);
  await tx([[0x9b, 0x44, 100]]);
  await until(
    "keyboard preview",
    (s) => track(s, 2).holding && track(s, 2).key_pad === 5,
  );
  await tx([[0x8b, 0x44, 4]]);
  await until(
    "keyboard up",
    (s) => !track(s, 2).playing && !track(s, 2).key_pad,
  );
  await press(0x9d, 0x77);
  await until("key shift", (s) => track(s, 3).key_shift === 3);
  await press(0x96, 1);
  await until("color echo", (s) => s.view.board.fx === "dub_echo");
  await press(0x96, 5);
  await until("color filter", (s) => s.view.board.fx === "filter");
  await cc(0xb6, 24, 12000);
  await until("color depth", (s) => track(s, 1).color > 0.4);
  await cc(0xb6, 24, 8192);
  await seek(0, start);
  await tx([
    [0x90, 54, 127],
    [0xb0, 34, 62],
  ]);
  const scratched = await until(
    "scratch",
    (s) => track(s).jog?.touch && near(track(s).pos, start - 72, 0.5),
  );
  notes.scratchFrames = start - track(scratched).pos;
  await send("qa_release");
  await until("wheel release on disconnect", (s) => !track(s).jog?.touch);
  await tx([[0x90, 54, 0]]);
  await cc(0xb0, 19, 0);
  await press(0x90, 84);
  await until(
    "cue and fader ready",
    (s) => track(s).fader === 0 && s.view.phones.cue[0],
  );
  await click("record");
  await until("capture", (s) => s.record?.[1] && s.record?.[2]);
  await tx([[0x90, 12, 127]]);
  const privateState = await until(
    "private first kick",
    (s) =>
      track(s).holding &&
      s.view.levels.master === 0 &&
      s.view.levels.phones > 0,
  );
  notes.private = privateState.view.levels;
  await tx([
    [0x90, 11, 127],
    [0x90, 11, 116],
    [0x80, 11, 64],
    [0x80, 12, 30],
  ]);
  await until("latch Cue", (s) => track(s).playing && !track(s).holding);
  await cc(0xb0, 19, 16383);
  const playing = await until("master", (s) => s.view.levels.master > 0);
  check(
    track(playing).starts === track(privateState).starts,
    "Cue to Play restarted the attack",
  );
  await press(0x96, 70);
  await sleep(180);
  check(track(await snap()).id === track(playing).id, "live load changed deck");
  await tx([[0x90, 21, 127]]);
  const rev = await until("slip reverse", (s) => track(s).jog?.reverse);
  await sleep(100);
  check(track(await snap()).pos < track(rev).pos, "reverse did not move back");
  await tx([[0x90, 21, 0]]);
  await until(
    "release slip",
    (s) => track(s).pos > track(rev).pos && !track(s).jog?.reverse,
  );
  await tx([[0x97, 0x16, 127]]);
  await until("pad FX pressed", (s) => track(s).pad_fx === 7);
  await tx([[0x97, 0x16, 0]]);
  await until("pad FX released", (s) => !track(s).pad_fx);
  await tx([
    ...hit(0x94, 0x10),
    ...pair(0xb4, 2, 9300),
    ...hit(0x94, 74),
    ...hit(0x94, 71),
  ]);
  await until(
    "beat fx on",
    (s) => s.view.board.beat_fx?.on && s.view.board.beat_fx.target === 0,
  );
  await click("beat-open");
  const selected: number[] = [];
  notes.effects = selected;
  for (let n = 0; n < 14; n++) {
    await press(0x94, 32 + n);
    const sample = await until(
      "effect " + n,
      (s) => s.view.board.beat_fx?.effect === n && s.view.levels.master > 0,
    );
    check(
      track(sample).starts === track(playing).starts,
      "effect restarted the attack",
    );
    selected.push(n);
    if (n === 6) await tag("BeatFX");
    await sleep(95);
  }
  const response = await lights();
  notes.screenCommands = response.length;
  notes.feedback = response;
  const packet = (s: number, n: number, v: number) =>
    response.some(([a, b, c]) => s === a && n === b && v === c);
  check(
    packet(0x90, 11, 127) &&
      packet(0x94, 71, 127) &&
      packet(0x90, 84, 127) &&
      packet(0xb3, 74, 16),
    "lamps",
  );
  check(
    packet(0x9f, 20, 127) &&
      packet(0x9f, 91, 127) &&
      packet(0xbf, 20, 13) &&
      packet(0xbf, 52, 76),
    "screen",
  );
  await click("beat-open");
  await press(0x94, 71);
  await press(0x90, 11);
  await until("pause", (s) => !track(s).playing);
  const source = track(await snap()).id;
  for (const index of [8, 14]) {
    await send("sample_edit", {
      index,
      name: "Pad " + (index + 1),
      cut: { source, start: 0, end: 48000 },
    });
  }
  await tx([
    ...hit(0x90, 84),
    ...pair(0xb6, 3, 0),
    ...hit(0x96, 105),
    ...hit(0x90, 34),
    ...hit(0x97, 0x38),
  ]);
  const privateSample = await until(
    "sample cue only",
    (s) =>
      s.view.phones.sampler &&
      s.view.levels.phones > 0 &&
      s.view.levels.master === 0 &&
      s.view.board.sampler?.mask === 256,
  );
  notes.samplerPrivate = privateSample.view.levels;
  await press(0x98, 0x38);
  await until("stop sample", (s) => !s.view.board.sampler?.mask);
  await tx([
    ...pair(0xb6, 3, 12000),
    ...hit(0x94, 0x16),
    ...hit(0x94, 71),
    ...hit(0x97, 0x3e),
  ]);
  const hitState = await until(
    "sample Beat FX",
    (s) =>
      s.view.board.beat_fx?.target === s.view.board.decks.length + 1 &&
      s.view.board.beat_fx.on &&
      s.view.levels.master > 0 &&
      s.view.levels.sampler,
  );
  notes.samplerPublic = hitState.view.levels;
  await tag("Kit");
  await press(0x94, 71);
  await click("capture");
  notes.take = (
    await wait(
      async () => (await takes()).find((t) => t.name !== "example"),
      "saved",
    )
  ).name;
  await until("sampler stopped", (s) => !s.view.board.sampler?.mask);
  await click("map-decks");
  await wait(() => el("learn-source"), "MIDI Learn");
  select("learn-source", "lab-spare");
  await sleep(160);
  await click("target-b.fader");
  await until("learn", (s) => s.learning);
  await tx([[0xb3, 12, 32]], "lab-spare");
  await click("assign-binding");
  await wait(
    async () =>
      (await midi()).mapping.controls["b.fader"]?.port === "lab-spare",
    "learned replacement",
  );
  await tag("ReplaceFader");
  await click("learn-done");
  await tx([[0xb3, 12, 63]], "lab-spare");
  await cc(0xb1, 19, 0);
  await until("replacement", (s) => near(track(s, 1).fader, 63 / 127));
  await sleep(140);
  check(near(track(await snap(), 1).fader, 63 / 127), "old fader still active");
  notes.learning = true;
  notes.packets = trace.reduce((n, e) => n + e.packets.length, 0);
  notes.restartPending = true;
}
