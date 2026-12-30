import { send } from "./api";
import type { harness } from "./trial";
import { type MapStatus } from "./midi-bindings";
import { targets } from "./midi-targets";
const find = (id: string) =>
  document.querySelector<HTMLElement>('[data-id="' + id + '"]');
function check(v: unknown, msg: string): asserts v {
  if (!v) throw Error(msg);
}
function select(id: string, value: string) {
  const el = find(id) as HTMLSelectElement;
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
const read = () => send<MapStatus>("binding", { action: "inspect" });
const tx = (port: string, ...packets: number[][]) =>
  send("qa_midi", { port, packets });
const hit = (n: number) => [
  [0x94, n, 127],
  [0x84, n, 0],
];
const flxFader = (value: number) => [
  [0xb1, 19, value],
  [0xb1, 51, 0],
];
const spare = "lab-spare",
  original = "lab-flx";
const near = (x: number, y: number) => Math.abs(x - y) < 0.00001;
function geometry() {
  const buttons = Array.from(
    document.querySelectorAll<HTMLElement>(".mapPick"),
  );
  const blocked = buttons
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return !el.contains(
        document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
      );
    })
    .map((e) => e.dataset.id);
  const overflow = Array.from(
    document.querySelectorAll<HTMLElement>(
      ".mapTitle,.mapOptions,.mapFocus,.mapActions,.mapInspector,.mapCompare,.mapBottom,.bindList,.bindTools,.mapHead,.mapWelcome",
    ),
  ).flatMap((el) =>
    el.scrollWidth > el.clientWidth + 2 ? [el.className] : [],
  );
  return {
    targets: buttons.length,
    blocked,
    overflow,
    scroll:
      document.querySelector(".mapInspector")!.scrollHeight -
      document.querySelector(".mapInspector")!.clientHeight,
    width: innerWidth,
    height: innerHeight,
  };
}
export async function learnTest(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { click, sleep, wait, snap, until } = h;
  const checks: Record<string, ReturnType<typeof geometry>> = {};
  notes.cases = checks;
  notes.actions = targets.length;
  const photo = async (phase: string) => {
    await sleep(210);
    if (phase !== "back") checks[phase] = geometry();
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      "capture " + phase,
      26000,
    );
  };
  const screen = async (width: number, height: number, scale: number) => {
    await send("qa_screen", { width, height, scale });
    await sleep(400);
  };
  const fader = async () => (await snap()).view.board.decks[1].fader;
  const hold = async () =>
    await wait(async () => (await read()).session?.candidate, "preview");
  const stop = async () => {
    await click("learn-done");
    await wait(
      async () =>
        !(await read()).session &&
        !document.querySelector("dialog.mapDesk[open]"),
      "learn ended",
    );
  };
  const start = async () => {
    await click("map-decks");
    await wait(() => find("target-b.fader"), "learning on the real mixer");
  };
  async function checkRestoredMapping() {
    const state = await read();
    check(
      state.bindings["b.fader"]?.reverse &&
        state.bindings["b.fader"].port === spare,
      "reversed fader lost",
    );
    const before = await fader();
    await tx(original, ...flxFader(109));
    await sleep(130);
    check(near(await fader(), before), "old fader revived");
    await tx(spare, [0xb1, 19, 117]);
    await until("reversed after restart", (s) =>
      near(s.view.board.decks[1].fader, 10 / 127),
    );
    await start();
    select("binding-filter", "mine");
    await click("binding-b.fader");
    await photo("edit");
    await click("remove-binding");
    await click("confirm-remove");
    await stop();
    await tx(original, ...flxFader(91));
    await until("factory pair back", (s) =>
      near(s.view.board.decks[1].fader, (91 * 128) / 16383),
    );
    await tx(spare, [0xb1, 19, 10]);
    await sleep(150);
    check(near(await fader(), (91 * 128) / 16383), "removed input moved fader");
    check(!(await read()).bindings["b.fader"], "binding survived deletion");
    notes.restored = true;
  }
  await screen(1920, 1080, 1.25);
  await click("demo");
  await until(
    "pair loaded",
    (s) => s.view.board.decks[0].length && s.view.board.decks[1].length,
  );
  if (name === "mapping-review") return checkRestoredMapping();
  const pack = await h.lib();
  for (const i of [2, 3] as const) await h.loadRow(i, pack.practice![i - 2]);
  await until("four decks", (s) =>
    s.view.board.decks.slice(0, 4).every((d) => d.length),
  );
  const startState = await snap();
  const stored = JSON.stringify((await read()).bindings);
  await start();
  await photo("choose");
  for (const side of "abcd")
    for (const action of [
      "play",
      "load",
      "sync",
      "lock",
      "pitch",
      "trim",
      "low",
      "mid",
      "high",
      "fader",
      "color",
      "cue",
      "bankjump",
      "syncmaster",
      "padhold8",
    ]) {
      check(
        find("target-" + side + "." + action),
        "missing target " + side + "." + action,
      );
    }
  for (const action of ["cross", "master", "mastercue", "phones", "blend"])
    check(find("target-mix." + action), "missing mixer target " + action);
  await click("target-a.play");
  await tx(original, [0x90, 11, 127], [0x80, 11, 0]);
  await hold();
  await click("learn-clear");
  check(
    (await read()).session?.candidate == null,
    "cancel left a live preview",
  );
  await click("target-b.fader");
  select("learn-source", spare);
  await wait(
    async () => (await read()).session?.source === spare,
    "spare only",
  );
  const old = (await read()).session!.ticket;
  await tx(original, ...flxFader(110), [0x91, 11, 127], [0x81, 11, 0]);
  await tx(spare, [0x93, 9, 120], [0x83, 9, 70], [0xa3, 9, 120]);
  check(!(await read()).session?.candidate, "button or other port accepted");
  await click("learn-clear");
  await click("target-b.fader");
  await photo("listen");
  await tx(spare, [0xb1, 19, 65], [0xb1, 19, 85], [0xb1, 8, 91]);
  const p = await hold();
  check(
    p.key.number === 19 && p.key.port === spare && near(p.value, 85 / 127),
    "input changed beneath selection",
  );
  check(
    JSON.stringify((await read()).bindings) === stored,
    "binding committed before confirmation",
  );
  check(
    await send("binding", { action: "assign", ticket: old }).then(
      () => false,
      () => true,
    ),
    "stale assignment accepted",
  );
  await photo("assign");
  await click("assign-binding");
  const chosen = (await read()).bindings["b.fader"];
  check(chosen?.port === spare, "no assignment");
  await click("target-d.low");
  await tx(spare, [0xb1, 19, 33]);
  check((await hold()).conflict === "b.fader", "conflict hidden");
  check(
    await send("binding", {
      action: "assign",
      ticket: (await read()).session?.ticket,
    }).then(
      () => false,
      () => true,
    ),
    "silent theft",
  );
  await photo("conflict");
  await click("assign-binding");
  const moved = (await read()).bindings;
  check(
    !moved["b.fader"] && moved["d.low"]?.port === spare,
    "move retained both",
  );
  await click("target-b.fader");
  await tx(spare, [0xb1, 19, 50]);
  const assign = await wait(
    () =>
      document.querySelector<HTMLButtonElement>(
        '[data-id="assign-binding"]:enabled',
      ),
    "reassign",
  );
  assign.click();
  // Flush React's click update before the desktop reply. Even a click in
  // this narrow interval must not be accepted and then silently reset.
  await Promise.resolve();
  const direction = find("reverse-binding") as HTMLInputElement;
  check(direction.disabled, "reverse was editable during an assignment");
  const beforeFlip = direction.checked;
  direction.click();
  check(direction.checked === beforeFlip, "accepted an edit while saving");
  notes.guardedDirection = true;
  await click("reverse-binding");
  await click("save-direction");
  await click("target-a.play");
  await tx(spare, ...hit(6));
  await click("assign-binding");
  await click("target-c.padhold1");
  await tx(spare, ...hit(33));
  await click("assign-binding");
  check(
    !find("scope-all") && find("target-a.play") && find("target-mix.master"),
    "visible deck and mixer targets",
  );
  h.input(find("find-binding") as HTMLInputElement, "Deck 2 fader");
  await click("binding-b.fader");
  h.input(find("find-binding") as HTMLInputElement, "");
  select("binding-filter", "mine");
  await photo("saved");
  await screen(1280, 720, 1);
  await photo("compact");
  await screen(3840, 2160, 1.5);
  await photo("large");
  const untouched = await snap();
  check(
    untouched.view.board.decks.every(
      (d, i) =>
        !d.playing &&
        !d.starts &&
        near(d.fader, startState.view.board.decks[i].fader),
    ),
    "learning changed sound",
  );
  await stop();
  await tx(original, ...flxFader(83));
  await sleep(125);
  check(
    near(await fader(), startState.view.board.decks[1].fader),
    "old fader active",
  );
  await tx(spare, [0xb1, 19, 40]);
  await until("replacement moved", (s) =>
    near(s.view.board.decks[1].fader, 87 / 127),
  );
  await tx(spare, [0x94, 6, 127], [0x94, 6, 125], [0xa4, 6, 80], [0x84, 6, 0]);
  await until(
    "only one hit",
    (s) => s.view.board.decks[0].starts === 1 && s.view.board.decks[0].playing,
  );
  // Mapping again with the music on: no question, and the deck plays on.
  await screen(1440, 900, 1);
  const before = await snap();
  await start();
  check(!find("stop-first"), "mapping asked to stop the music");
  await click("target-a.low");
  await tx(original, [0x90, 11, 127], [0x80, 11, 0], [0xb0, 8, 40]);
  await tx(spare, [0xb1, 19, 90], ...hit(6));
  await photo("live");
  const during = await snap();
  check(
    during.controller_aside &&
      during.view.board.decks[0].playing &&
      during.view.board.decks[0].starts === 1 &&
      during.view.board.decks[0].pos > before.view.board.decks[0].pos &&
      near(during.view.board.decks[1].fader, before.view.board.decks[1].fader),
    "the controller moved the mix while mapping",
  );
  h.input(find("live-fader-0") as HTMLInputElement, "0.4");
  await until("volume on screen", (s) =>
    near(s.view.board.decks[0].fader, 0.4),
  );
  await click("live-play-0");
  await until("paused on screen", (s) => !s.view.board.decks[0].playing);
  await click("live-play-0");
  await until("playing again", (s) => s.view.board.decks[0].playing);
  await stop();
  // The spare moved meanwhile, so it waits for the fader's place on screen.
  await tx(spare, [0xb1, 19, 91]);
  await until(
    "moved fader waits",
    (s) => s.midi_positions?.["b.fader"]?.waiting,
  );
  await sleep(200);
  check(
    near(await fader(), before.view.board.decks[1].fader),
    "the fader jumped after mapping",
  );
  await photo("back");
  await tx(spare, ...hit(6));
  await until("paused", (s) => !s.view.board.decks[0].playing);
  notes.proof = {
    sameCC: true,
    device: chosen.port,
    oldMuted: true,
    staleBlocked: true,
    oneStart: true,
    assigned: Object.keys((await read()).bindings),
    heldPreview: !untouched.view.board.decks[0].starts,
  };
}
