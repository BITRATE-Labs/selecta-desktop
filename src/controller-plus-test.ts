// Independent controller session. Exercise the packaged WebView, not direct
// calls into the decoder. The simulated driver supplies one known DC value
// to each channel so that misrouting is observable even on the first frame.
import {
  send,
  defaultSides as sides,
  HZ,
  type Deck,
  type Midi,
  type Snapshot,
  type Side,
} from "./api";
import type { harness } from "./trial";
type Packet = [number, number, number];
type Surface = {
  press: (channel: number, note: number) => Promise<void>;
  tx: (packets: Packet[]) => Promise<void>;
  cc: (channel: number, msb: number, amount: number) => Promise<void>;
  midi: () => Promise<Midi>;
  close: () => Promise<void>;
  select: (id: string, value: string) => void;
  lights: () => Promise<Packet[]>;
  track: (s: Snapshot, i?: Side) => Deck;
  el: (id: string) => HTMLElement;
  tag: (label: string) => Promise<void>;
};
function check(condition: unknown, name: string): asserts condition {
  if (!condition) throw Error(name);
}
function near(a: number, b: number, eps = 1e-5) {
  return Math.abs(a - b) < eps;
}
export async function controllerPlus(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
  k: Surface,
) {
  const { snap, wait, sleep, until, live, loadRow, lib, click, takes } = h;
  const { el, select, press, tx, cc, track, midi, lights, tag, close } = k;
  const bus = () => send<number[]>("qa_bus");
  const reject = async (action: Promise<unknown>) =>
    action.then(
      () => "",
      (e) => String(e),
    );
  // One choice opens the driver with its last or default pairs.
  const openVirtual = async () => {
    const driver = "Virtual 8-channel interface • isolated";
    await wait(
      () => document.querySelector(`option[value="${driver}"]`),
      "driver list",
    );
    select("audio-driver", driver);
    await wait(() => el("asio-master"), "virtual ASIO open");
    check(
      (await snap()).audio.choice.asio?.device.driver === driver,
      "One step did not open ASIO",
    );
  };
  if (name === "flx10-restart") {
    const state = await snap();
    check(
      !state.audio.choice.asio &&
        state.audio.local.mic === 0 &&
        !state.pads.dual.some(Boolean),
      "Physical input route restored unexpectedly",
    );
    notes.audioDisarmed = true;
    await click("audio-settings");
    await openVirtual();
    const output = (key: string) =>
      (el("asio-" + key) as HTMLSelectElement).value;
    check(
      output("master") === "1" &&
        output("phones") === "3" &&
        output("booth") === "0" &&
        ["mic", "line-0", "line-1", "line-2", "line-3"].every(
          (key) => output(key) === "",
        ),
      "Recalled an input or a mismatched output",
    );
    await click("asio-reset");
    await wait(
      () =>
        output("master") === "0" &&
        output("phones") === "" &&
        output("booth") === "",
      "reset outputs",
    );
    notes.outputsRemembered = true;
    await close();
    check((await midi()).settings.fader_start, "Fader start choice lost");
    notes.faderRemembered = true;
    const chosen = await midi();
    check(
      chosen.pinned && chosen.profile.device?.startsWith("Studio input"),
      "Lost named MIDI ports",
    );
    notes.portRemembered = true;
    const libAfter = await lib();
    const marked = libAfter.songs.find((t) => t.id === libAfter.demos[3])!;
    check(
      marked.marks.cue === 900000 && marked.marks.drop === 1150000,
      "Controller marks lost after restart",
    );
    notes.marksRemembered = true;
    await click("midi-settings");
    (await wait(() => el("midi-ports"), "port picker")).click();
    await wait(() => el("midi-in"), "remembered input");
    check(
      (el("midi-in") as HTMLSelectElement).value === "1" &&
        (el("midi-out") as HTMLSelectElement).value === "0",
      "wrong MIDI device",
    );
    select("midi-in", "-1");
    await click("midi-save-ports");
    await wait(
      async () => !(await midi()).pinned,
      "restore automatic selection",
    );
    await close();
    const take = (await takes()).find(
      (t) => t.info.replay && t.name !== "example",
    )!;
    notes.original = take.name;
    await click("takes");
    await click("open-" + take.name);
    const before = await until("replay", (s) => s.review);
    await tx([
      [0x90, 13, 127],
      [0x96, 36, 127],
      [0x96, 27, 127],
      [0x96, 124, 127],
      [0x90, 102, 127],
      [0x96, 108, 127],
      [0x90, 112, 127],
    ]);
    await sleep(320);
    const after = await snap();
    check(
      JSON.stringify(before.review) === JSON.stringify(after.review) &&
        !after.audio.local.mic &&
        !(await lights()).length,
      "Review emitted live changes",
    );
    await send("midi_check", { action: "start" });
    await send("midi_check", { action: "stop" });
    check((await snap()).review, "A control check closed the review");
    notes.reviewLocked = true;
    await wait(() => el("move-filter"), "review filters");
    select("move-filter", "layers");
    const moves = () =>
      Array.from(
        document.querySelectorAll<HTMLButtonElement>(".moveList button"),
      );
    const splitButton = () =>
      moves().find((b) => b.textContent?.includes("1 moved Drums → 3"));
    // The filter shows a short window. Step through it to the split.
    await wait(() => el("recorded-parts"), "filtered part moves");
    for (let turn = 0; turn < 12 && !splitButton(); turn++) {
      const last = moves().at(-1)!;
      last.click();
      await wait(
        () => !last.isConnected || moves().at(-1) !== last || splitButton(),
        "move list advance",
      );
    }
    const transfer = splitButton();
    check(transfer, "No part destination in history");
    transfer.click();
    await wait(
      () =>
        el("part-read-0")?.textContent?.includes("Vocal + Instruments") &&
        el("part-read-2")?.textContent?.includes("Drums"),
      "replayed part assignment",
    );
    await wait(
      () => moves().some((b) => b.textContent?.includes("1 + 3 jump +4 beats")),
      "paired move label",
    );
    notes.partHistory = true;
    await tag("PartHistory");
    await send("export");
    await click("retry");
    const practice = await until("independent retry", (s) => s.record?.[1]);
    check(
      !practice.record?.[2] &&
        practice.view.board.decks.every(
          (d) => !d.playing && (!d.length || d.marks.cue === d.pos),
        ),
      "Bad retry",
    );
    await sleep(300);
    await click("capture");
    notes.retry = (
      await wait(
        async () =>
          (await takes()).find(
            (t) =>
              t.name !== take.name && t.name !== "example" && t.info.replay,
          ),
        "new take",
      )
    ).name;
    return;
  }
  check(!(await midi()).settings.fader_start, "Fader start must be opt-in");
  const change = async (id: string, x: string) => {
    select(id, x);
    await sleep(90);
  };
  const observe = async (expected: number[]) => {
    let values: number[] = [];
    return wait(
      async () => {
        values = await bus();
        return values?.length === expected.length &&
          expected.every((v, i) => near(v, values[i]))
          ? values
          : null;
      },
      "output bus " + expected.join(","),
    ).catch((e) => {
      throw Error(`${e}, heard ${values?.join(",")}`);
    });
  };
  await click("audio-settings");
  await openVirtual();
  await change("asio-master", "1");
  await change("asio-phones", "1");
  check(el("asio-apply").matches(":disabled"), "Duplicate cue not blocked");
  await change("asio-phones", "3");
  await change("asio-booth", "0");
  (el("asio-inputs") as HTMLDetailsElement).open = true;
  await change("asio-line-0", "0");
  await change("asio-line-2", "1");
  await change("asio-mic", "3");
  check(el("asio-apply").matches(":disabled"), "Duplicate mic not blocked");
  await change("asio-mic", "8");
  await tag("Routing");
  await click("asio-apply");
  await until(
    "open virtual ASIO",
    (s) => s.audio.choice.asio?.mic === 8 && s.audio.separate,
  );
  await observe([0, 0, 0, 0, 0, 0, 0, 0]);
  await cc(0xb6, 9, 16383);
  await cc(0xb6, 13, 16383);
  await press(0x92, 84);
  await tx([
    [0x90, 86, 127],
    [0x92, 70, 0],
    [0x92, 86, 127],
  ]);
  const routed = await until(
    "phono",
    (s) => !s.audio.local.line[2] && s.audio.local.input[2] === 1,
  );
  notes.inputBus = await observe([
    1 / 32,
    2 / 32,
    0.8 / 32,
    1.6 / 32,
    0,
    0,
    3 / 32,
    4 / 32,
  ]);
  check(routed.audio.local.mic === 0, "mic opened before press");
  await tx([
    [0x92, 70, 127],
    [0x96, 107, 127],
  ]);
  await cc(0xb6, 7, 8192);
  await cc(0xb6, 15, 8192);
  const mic = (9 / 32) * 0.6;
  notes.micBus = await observe([
    1 / 32 + mic,
    2 / 32 + mic,
    0.8 * (1 / 32 + mic),
    0.8 * (2 / 32 + mic),
    0,
    0,
    3 / 32,
    4 / 32,
  ]);
  await tx([[0x96, 108, 127]]);
  notes.ducked = await observe([
    1 / 128 + mic,
    2 / 128 + mic,
    0.8 * (1 / 128 + mic),
    0.8 * (2 / 128 + mic),
    0,
    0,
    3 / 32,
    4 / 32,
  ]);
  await cc(0xb6, 15, 0);
  await cc(0xb6, 7, 16000);
  await until(
    "mic shelves",
    (s) => s.audio.local.mic_low === 0 && s.audio.local.mic_high > 1.9,
  );
  await cc(0xb6, 15, 8192);
  await cc(0xb6, 7, 8192);
  await press(0x94, 21);
  await press(0x94, 71);
  await until(
    "microphone fx",
    (s) =>
      s.view.board.beat_fx?.target === s.view.board.decks.length + 2 &&
      s.view.board.beat_fx.on,
  );
  await click("audio-settings");
  await wait(() => el("mic-0"), "live routing");
  await tag("Mic");
  await click("mic-0");
  await until("local mic off", (s) => s.audio.local.mic === 0);
  await close();
  await tx([[0x96, 107, 127]]);
  await until("physical mic switch", (s) => s.audio.local.mic === 1);
  await send("qa_release");
  await until("controller unplug mutes mic", (s) => s.audio.local.mic === 0);
  notes.disconnectMuted = true;
  await press(0x94, 71);
  await press(0x94, 20);
  await tx([
    [0x96, 106, 127],
    [0x90, 87, 127],
  ]);
  notes.pcBack = await observe([0, 0, 0, 0, 0, 0, 3 / 32, 4 / 32]);
  await tx([
    [0x90, 85, 127],
    [0x92, 85, 127],
  ]);
  await press(0x92, 84);
  await observe([0, 0, 0, 0, 0, 0, 0, 0]);
  const guard = await reject(send("start", { wav: false, replay: true }));
  const roomGuard = await reject(send("host", { ip: "127.0.0.1" }));
  check(
    guard &&
      guard.includes("Replay") &&
      roomGuard &&
      roomGuard.includes("Disconnect"),
    "Raw audio crossed a session boundary",
  );
  const inputs = (await snap()).audio.local;
  await send("midi_check", { action: "start" });
  await send("midi_check", { action: "stop" });
  check(
    JSON.stringify((await snap()).audio.local) === JSON.stringify(inputs),
    "A control check changed the live inputs",
  );
  notes.dryGuard = [guard, roomGuard];
  await click("audio-settings");
  await click("asio-disarm");
  await click("asio-apply");
  await until("disarmed", (s) => s.audio.choice.asio?.mic === null);
  const ids = (await lib()).demos;
  for (const side of sides) {
    await loadRow(side, ids[side]);
    await until(
      "loaded deck " + side,
      (s) => track(s, side).length && track(s, side).id === ids[side],
    );
  }
  const currentPane = () =>
    document.querySelector<HTMLElement>(".shelf.current")?.dataset.pane;
  const initialPane = currentPane();
  check(initialPane != null, "initial browser pane");
  await press(0x96, 104);
  await wait(
    () => currentPane() != null && currentPane() !== initialPane,
    "next pane",
  );
  await press(0x96, 102);
  await wait(() => currentPane() === initialPane, "previous pane");
  notes.paneSwitch = true;
  const seek4 = async (pos: number) => {
    await live(3, "seek", pos);
    await until("Deck 4 position", (s) => track(s, 3).pos === pos);
  };
  await seek4(900000);
  await press(0x93, 73);
  await until("set start mark", (s) => track(s, 3).marks.cue === 900000);
  await press(0x9d, 0);
  await seek4(1150000);
  await press(0x93, 66);
  await until("set drop mark", (s) => track(s, 3).marks.drop === 1150000);
  await press(0x9d, 1);
  await press(0x93, 61);
  await until("previous hot", (s) => track(s, 3).pos === 900000);
  await press(0x93, 62);
  await until("next hot", (s) => track(s, 3).pos === 1150000);
  await press(0x93, 32);
  const prefs = (await lib()).catalog!.jumps;
  await send("pads", { jumps: [1, 4, 16, 64, -1, -4, -16, -64] });
  await wait(() => el("pad-3-0")?.textContent === "+1", "custom pad");
  const tint = async () =>
    (await lights()).find(([s, n]) => s === 0x9d && n === 0x20)?.[2];
  check((await tint()) === 9, "custom positive jump light");
  await tx([[0x93, 63, 127]]);
  check((await tint()) === 41, "shift direction light");
  await tx([[0x93, 63, 0]]);
  await press(0x9d, 0x23);
  await until("custom forward 64", (s) =>
    near(track(s, 3).pos, 1150000 + (64 * 60 * HZ) / 174, 0.1),
  );
  await press(0x9e, 0x23);
  await until("custom reverse 64", (s) => near(track(s, 3).pos, 1150000, 0.1));
  await send("pads", { jumps: prefs });
  notes.customJumpLights = true;
  // No position changes are allowed from any of the fader messages until enabled.
  await live(0, "seek", 900000);
  await until("seek", (s) => track(s).pos === 900000);
  for (const n of [102, 93, 82]) await press(0x90, n);
  await sleep(180);
  const idle = track(await snap());
  check(
    !idle.playing && !idle.sync && idle.pos === 900000 && idle.starts === 0,
    "Fader-only message changed transport",
  );
  notes.faderDefaultOff = true;
  await click("midi-settings");
  await click("check-start");
  await wait(() => el("checking"), "isolated control check");
  const beforeCheck = await snap();
  await press(0x90, 11);
  await press(0x97, 0x29);
  await cc(0xb0, 19, 129);
  await send("qa_midi", {
    port: "lab-spare",
    packets: [
      [0x90, 11, 127],
      [0x90, 11, 0],
    ],
  });
  await cc(0xb6, 9, 8193);
  await wait(
    () => el("checked-target")?.textContent?.includes("Booth"),
    "decoder readout",
  );
  const capture = (await midi()).check!;
  const afterCheck = await snap();
  check(
    capture.count === 8 &&
      capture.last?.fine &&
      near(capture.last.value!, 8193 / 16383) &&
      !track(afterCheck).playing &&
      track(afterCheck).starts === 0 &&
      track(afterCheck).pos === idle.pos &&
      track(afterCheck).fader === idle.fader &&
      afterCheck.audio.local.booth === beforeCheck.audio.local.booth,
    "Control check leaked into live playback",
  );
  // The rest of the desk stays with the DJ. Only the controller is taken.
  for (const cmd of ["learn", "devices", "midi_patch", "midi_options"])
    check(
      (await reject(send(cmd))).includes("Finish checking controls"),
      cmd + " changed the controller during a check",
    );
  const illuminated = [];
  for (const side of sides) {
    await click("lamp-" + side);
    await wait(
      async () => (await midi()).check?.lamp === side,
      "deck light check",
    );
    const play = (await lights()).filter(
      ([s, n, v]) => s >= 0x90 && s <= 0x93 && n === 11 && v,
    );
    check(play.length === 1 && play[0][0] === 0x90 + side, "wrong lamp");
    illuminated.push(play[0]);
  }
  await tag("CheckControls");
  await click("lamp-clear");
  await wait(async () => (await midi()).check?.lamp === null, "lamp restored");
  await click("test-taps");
  await wait(
    () => el("tap-bank")?.textContent === "Deck 1 · Page 2",
    "jump bank selection",
  );
  await tx([
    [0x97, 40, 127],
    [0x97, 40, 100],
  ]);
  await wait(
    () => el("tap-0")?.textContent?.includes("Repeat ignored"),
    "jump pressure rejected",
  );
  await tx([[0x87, 40, 65]]);
  await click("tap-reset");
  await wait(
    () => el("tap-bank")?.textContent?.includes("Waiting"),
    "reset diagnostic taps",
  );
  const pads: Packet[] = [];
  for (let channel = 0x9e; channel >= 0x97; channel--) {
    for (let n = 47; n >= 32; n--) {
      pads.push(
        [channel, n, 127],
        n % 2 ? [channel - 16, n, 77] : [channel, n, 0],
      );
    }
  }
  await tx(pads);
  await wait(
    () =>
      el("tap-bank")?.textContent === "Deck 1 · Page 1" &&
      el("tap-result")?.textContent === "All eight released",
    "tap grid",
  );
  check(
    el("tap-0").textContent === "−1OK" && el("tap-7").textContent === "+64OK",
    "incorrect pad labels",
  );
  const afterPads = await snap();
  check(
    track(afterPads).pos === idle.pos &&
      track(afterPads).starts === 0 &&
      !track(afterPads).playing,
    "Test pads moved a deck",
  );
  await tag("TapCheck");
  await click("check-save");
  await wait(() => el("check-file"), "hardware log");
  notes.check = { capture, illuminated };
  await click("check-stop");
  await wait(() => el("flx-fader"), "fader checkbox");
  document.querySelector<HTMLDetailsElement>(".flx details")!.open = true;
  await click("flx-fader");
  await wait(async () => (await midi()).settings.fader_start, "fader opt in");
  await tag("FaderStart");
  await close();
  await cc(0xb0, 19, 0);
  await cc(0xb0, 19, 16383);
  await sleep(100);
  check(!track(await snap()).playing, "ordinary CC triggered Play");
  await click("midi-settings");
  await click("check-start");
  await wait(() => el("checking"), "second check");
  await close();
  await wait(
    async () => !(await midi()).check,
    "closing the dialog ends control check",
  );
  await press(0x90, 93);
  await until("fader sync", (s) => track(s).sync);
  await press(0x90, 88);
  await until("sync off", (s) => !track(s).sync);
  await press(0x90, 120);
  await until("hold align", (s) => track(s).sync && !track(s).playing);
  await press(0x90, 88);
  await until("sync off", (s) => !track(s).sync);
  const beat = (60 * HZ) / idle.marks.bpm;
  await tx([[0x90, 113, 127]]);
  await until("repeat forward", (s) => track(s).pos > 900000 + 7.5 * beat);
  await tx([[0x80, 113, 73]]);
  await sleep(100);
  const still = track(await snap()).pos;
  await sleep(430);
  check(near(track(await snap()).pos, still), "Repeat survived note off");
  await tx([[0x90, 112, 127]]);
  await until("repeat back", (s) => track(s).pos < still - 3.8 * beat);
  await tx([
    [0x92, 114, 127],
    [0x90, 60, 0],
    [0x92, 60, 127],
    [0x92, 114, 0],
  ]);
  await sleep(160);
  const stopped = track(await snap()).pos;
  await sleep(410);
  check(near(track(await snap()).pos, stopped), "Repeat survived layer change");
  notes.repeatReleased = { still, stopped };
  await tx([
    [0x92, 60, 0],
    [0x90, 60, 127],
  ]);
  await press(0x96, 125);
  await until("dual right", (s) => s.pads.dual[1]);
  await tx([[0x91, 12, 127]]);
  await until("paired cue", (s) => track(s, 1).holding && track(s, 3).holding);
  await send("qa_release");
  await until(
    "dual release",
    (s) => !s.pads.dual[1] && !track(s, 1).playing && !track(s, 3).playing,
  );
  await tx([[0x91, 12, 0]]);
  await click("record");
  await until("recording", (s) => s.record?.[1] && s.record[2]);
  await tx([
    [0x90, 102, 127],
    [0x90, 102, 127],
    [0x80, 102, 77],
  ]);
  await until(
    "one fader play",
    (s) => track(s).starts === 1 && track(s).playing,
  );
  await press(0x90, 102);
  await sleep(180);
  check(track(await snap()).starts === 1, "duplicate fader start");
  notes.oneStart = true;
  await press(0x90, 82);
  await until(
    "fader return",
    (s) => !track(s).playing && track(s).pos === track(s).marks.cue,
  );
  await press(0x90, 11);
  await until("manual", (s) => track(s).playing && track(s).starts === 2);
  await click("parts-0");
  await click("part-0-1");
  await until("click drums", (s) => track(s).parts === 6);
  await press(0x90, 13);
  await until("drums back", (s) => (track(s).parts ?? 7) === 7);
  await press(0x90, 14);
  await press(0x90, 57);
  await until("part EQ", (s) => track(s).parts === 5 && track(s).part_eq);
  await cc(0xb0, 15, 0);
  await tag("TrackParts");
  await cc(0xb0, 15, 8192);
  await press(0x90, 57);
  await press(0x90, 14);
  await click("parts-0");
  await tx([
    [0x90, 13, 127],
    [0x90, 13, 0],
    [0x90, 14, 127],
    [0x90, 14, 0],
    [0x90, 15, 127],
    [0x90, 15, 0],
  ]);
  await until(
    "all muted",
    (s) => track(s).parts === 0 && s.view.levels.master === 0,
  );
  await tx([
    [0x90, 13, 127],
    [0x90, 13, 0],
    [0x90, 14, 127],
    [0x90, 14, 0],
    [0x90, 15, 127],
    [0x90, 15, 0],
  ]);
  await until(
    "dry restored",
    (s) => track(s).parts == null && s.view.levels.master > 0,
  );
  for (const [note, mask] of [
    [27, 5],
    [28, 4],
    [29, 0],
    [30, 2],
    [31, 1],
    [32, 4],
    [32, 7],
  ]) {
    await press(0x96, note);
    await until(
      "FX parts " + mask,
      (s) => (s.view.board.beat_fx?.parts ?? 7) === mask,
    );
  }
  await press(0x96, 31);
  await press(0x94, 71);
  await click("beat-open");
  await tag("PartEffects");
  await click("beat-open");
  await press(0x94, 71);
  await press(0x96, 31);
  await press(0x92, 11);
  await until("opposite layer live", (s) => track(s, 2).playing);
  const blockOld = (await snap()).room!.notice;
  await press(0x96, 36);
  await sleep(250);
  const guarded = await snap();
  check(
    track(guarded, 2).id === ids[2] &&
      track(guarded, 2).playing &&
      (track(guarded).parts ?? 7) === 7 &&
      guarded.room!.notice > blockOld,
    "Split replaced a live layer",
  );
  notes.liveGuard = {
    original: ids[2],
    current: track(guarded, 2).id,
    before: blockOld,
    reason: guarded.room?.message,
  };
  await press(0x92, 11);
  await until("other layer paused", (s) => !track(s, 2).playing);
  await press(0x96, 36);
  const moved = await until(
    "split drums",
    (s) =>
      track(s, 2).id === ids[0] &&
      track(s, 2).playing &&
      track(s, 2).parts === 1 &&
      track(s).parts === 6,
  );
  check(
    near(track(moved, 2).pos, track(moved).pos) && track(moved, 2).fader === 0,
    "split changed position or raised fader",
  );
  notes.partMove = {
    frame: moved.view.at,
    from: track(moved),
    to: track(moved, 2),
  };
  await cc(0xb2, 19, 16383);
  await until(
    "two channels",
    (s) => s.view.levels.a > 0 && s.view.levels.c > 0,
  );
  await press(0x96, 124);
  await until("dual left", (s) => s.pads.dual[0]);
  await press(0x92, 11);
  const paused = await until(
    "dual pause",
    (s) => !track(s).playing && !track(s, 2).playing,
  );
  await press(0x90, 95);
  const jumped = await until(
    "paired jump",
    (s) =>
      near(track(s).pos, track(paused).pos + beat * 4, 0.02) &&
      near(track(s).pos, track(s, 2).pos),
  );
  await press(0x90, 20);
  await until(
    "paired loop",
    (s) => track(s).loop_out > 0 && track(s, 2).loop_out > 0,
  );
  await press(0x92, 20);
  await until(
    "paired exit",
    (s) => track(s).loop_out === 0 && track(s, 2).loop_out === 0,
  );
  await press(0x90, 11);
  await until("dual play", (s) => track(s, 2).playing && track(s).playing);
  await click("parts-2");
  await tag("DualDeck");
  notes.feedback = await lights();
  check(
    (notes.feedback as Packet[]).some(
      ([s, n, v]) => s === 0x96 && n === 36 && v === 127,
    ),
    "Missing moved part lamp",
  );
  await click("dual-2");
  await until("manual unlink", (s) => !s.pads.dual[0]);
  await click("parts-2");
  await press(0x90, 11);
  await until("own transport", (s) => !track(s).playing && track(s, 2).playing);
  await press(0x92, 11);
  await until("stop", (s) => !track(s, 2).playing);
  notes.dual = { before: track(paused).pos, after: track(jumped).pos, beat };
  await click("capture");
  notes.take = (
    await wait(
      async () =>
        (await takes()).find((t) => t.info.replay && t.name !== "example"),
      "saved",
    )
  ).name;
  await click("midi-settings");
  (await wait(() => el("midi-ports"), "port picker")).click();
  await wait(() => el("midi-in"), "available ports");
  await change("midi-in", "1");
  await change("midi-model", "FLX10");
  await change("midi-out", "0");
  await click("midi-save-ports");
  await wait(
    async () => (await midi()).profile.device?.startsWith("Studio input"),
    "custom input chosen",
  );
  await tag("MidiPorts");
  await close();
  await press(0x90, 11);
  await sleep(140);
  check(!track(await snap()).playing, "Old port still controlled the deck");
  await send("qa_midi", {
    port: "lab-alt",
    packets: [
      [0x90, 13, 127],
      [0x90, 13, 0],
    ],
  });
  await until("custom controller input", (s) => (track(s).parts ?? 7) === 7);
  notes.portIsolation = true;
}
