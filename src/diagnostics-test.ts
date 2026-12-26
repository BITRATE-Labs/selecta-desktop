import type { Report } from "./diagnostics";
import { send } from "./api";
import type { harness } from "./trial";
function check(value: unknown, label: string): asserts value {
  if (!value) throw Error(label);
}
export async function diagnosticTest(
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { click, wait, until, snap, sleep } = h;
  const status = () => send<Report>("diagnostics");
  const el = (id: string) =>
    document.querySelector<HTMLTextAreaElement>(
      '[data-id="diagnostic-' + id + '"]',
    );
  const midi = (packets: number[][], port = "lab-flx") =>
    send("qa_midi", { packets, port });
  const photo = async (phase: string) => {
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      phase,
      23000,
    );
  };
  const open = async () => {
    await click("menu-Help");
    (
      await wait(
        () =>
          Array.from(
            document.querySelectorAll<HTMLButtonElement>(".menuList button"),
          ).find((b) => b.innerText.includes("Diagnostics")),
        "Help diagnostics",
      )
    ).click();
    await wait(() => el("listen"), "MIDI listener");
  };
  await click("demo");
  const first = await until("demo ready", (s) => s.view.board.decks[0].length);
  const before = first.view.board.decks[0];
  await open();
  await photo("connections");
  await click("diagnostic-listen");
  await wait(() => el("stop"), "monitor active");
  await midi([
    [144, 11, 127],
    [144, 11, 0],
  ]);
  await midi(
    [
      ...Array.from({ length: 210 }, (_, i) => [0xb3, 88, i % 128]),
      [0xe2, 81, 65],
      [0x92, 55, 110],
      [0x82, 55, 2],
    ],
    "lab-spare",
  );
  await midi([[144, 11, 127]]);
  await wait(
    () => el("count")?.textContent?.includes("216 messages"),
    "all inputs",
  );
  const state = await status();
  check(
    state.midi.inputs === 2 &&
      state.midi.messages === 216 &&
      state.midi.events.length === 128,
    "anonymous bounded capture",
  );
  check(el("events")?.textContent?.includes("Ch 3"), "secondary controller");
  const deck = (await snap()).view.board.decks[0];
  check(
    !deck.playing && deck.starts === 0 && deck.pos === before.pos,
    "MIDI input hit live deck",
  );
  await photo("listener");
  await click("diagnostic-review");
  notes.preview = (await wait(() => el("json"), "preview")).value;
  check(!(await status()).midi.listening, "review did not release inputs");
  let stale = false;
  try {
    await send("diagnostics", {
      action: "save",
      id: "no-preview",
      text: "untrusted replacement",
    });
  } catch {
    stale = true;
  }
  check(stale, "invalid preview accepted");
  await photo("report");
  await click("diagnostic-save");
  await wait(() => el("saved"), "saved preview");
  await click("diagnostic-done");
  await wait(
    async () => !(await status()).midi.messages,
    "cleared after close",
  );
  await midi([[144, 11, 0]]);
  await sleep(150);
  check(
    (await snap()).view.board.decks[0].starts === 0,
    "held release fired after check",
  );
  await midi([
    [144, 11, 127],
    [144, 11, 0],
  ]);
  const live = await until(
    "first genuine press",
    (s) => s.view.board.decks[0].playing,
  );
  check(live.view.board.decks[0].starts === 1, "new press duplicate");
  await open();
  await click("diagnostic-listen");
  await wait(() => el("stop"), "listening on air");
  await midi([
    [144, 11, 127],
    [144, 11, 0],
  ]);
  await sleep(150);
  const onAir = (await snap()).view.board.decks[0];
  check(
    onAir.playing && onAir.starts === 1,
    "listening on air changed the deck",
  );
  document
    .querySelector<HTMLButtonElement>('dialog button[aria-label="Close"]')!
    .click();
  await sleep(180);
  await midi([
    [144, 11, 127],
    [144, 11, 0],
  ]);
  await until("paused", (s) => !s.view.board.decks[0].playing);
  await open();
  await click("diagnostic-listen");
  await midi([[144, 11, 127]]);
  document
    .querySelector<HTMLButtonElement>('dialog button[aria-label="Close"]')!
    .click();
  await wait(async () => !(await status()).midi.listening, "close listener");
  await midi([[144, 11, 0]]);
  await sleep(150);
  check(
    (await snap()).view.board.decks[0].starts === 1,
    "release on dialog close",
  );
  notes.protection = {
    stale,
    starts: 1,
    afterClose: (await status()).midi.messages,
  };

  // A new recording should distinguish the source of each move. The map
  // deliberately excludes earlier input and checks on the wire monitor.
  check(!(await status()).controls.hits.length, "counted without opting in");
  await open();
  await click("diagnostic-count-toggle");
  await wait(async () => (await status()).controls.active, "start counting");
  const close = () =>
    document
      .querySelector<HTMLButtonElement>('dialog button[aria-label="Close"]')!
      .click();
  close();
  await sleep(180);
  const key = await send<string>("start", { replay: true, wav: false });
  const press = (id: string, type: string) => {
    const el = document.querySelector<HTMLButtonElement>(
      '[data-midi="' + id + '"]',
    )!;
    el.dispatchEvent(
      new PointerEvent("click", {
        bubbles: true,
        detail: 1,
        pointerType: type,
        isPrimary: true,
      }),
    );
  };
  const locked = (await snap()).view.board.decks[0].lock;
  press("a.lock", "mouse");
  await until("mouse lock", (s) => s.view.board.decks[0].lock !== locked);
  await sleep(120);
  press("a.lock", "pen");
  await until("pen lock", (s) => s.view.board.decks[0].lock === locked);
  press("b.lock", "touch");
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "a", bubbles: true }),
  );
  await until("keyboard play", (s) => s.view.board.decks[0].playing);
  await midi([
    [144, 11, 127],
    [144, 11, 0],
  ]);
  await until("MIDI pause", (s) => !s.view.board.decks[0].playing);
  await send("stop");
  await open();
  await click("diagnostic-count-toggle");
  await wait(async () => !(await status()).controls.active, "pause counting");
  const { hits } = (await status()).controls;
  notes.hits = hits;
  check(
    hits.length === 5 && hits.every((h) => h.count === 1),
    "unexpected counts " + JSON.stringify(hits),
  );
  for (const [id, source] of [
    ["a.lock", "mouse"],
    ["a.play", "midi"],
    ["a.play", "keyboard"],
    ["a.lock", "pen"],
    ["b.lock", "touch"],
  ])
    check(
      hits.some((h) => h.control === id && h.input === source),
      "missing " + source + " on " + id,
    );
  await wait(() => el("map"), "heat map");
  await photo("map");
  await click("diagnostic-count-clear");
  await wait(async () => !(await status()).controls.hits.length, "clear");
  close();
  await send("review", { key });
  await send("export");
}
