// Only the explicit internet-one and internet-two lab profiles run this.
import { send } from "./api";
import type { harness } from "./trial";
function check(v: unknown, msg: string): asserts v {
  if (!v) throw Error(msg);
}
export async function hosted(
  first: boolean,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const me = first ? 0 : 1;
  const { snap, click, until, sleep, wait, input, live } = h;
  const history: object[] = [];
  notes.connectionHistory = history;
  function observe(phase: string, s: Awaited<ReturnType<typeof snap>>) {
    const room = s.room!;
    history.push({
      phase,
      at: s.view.at,
      reconnects: room.reconnects,
      rtt: room.rtt_ms,
      interruption: room.group?.interruption,
      bufferMs: room.group?.buffer_ms,
      backupFrames: room.group?.timing_bridge_frames,
      protocol: room.group?.network,
    });
  }
  const mark = (phase: string) => send("qa_phase", { phase, set: true });
  const reach = (phase: string) =>
    wait(() => send<boolean>("qa_phase", { phase }), phase, 30000);
  const barrier = async (phase: string) => {
    await mark(phase + me);
    await reach(phase + (1 - me));
  };
  async function shot(key: string) {
    await sleep(180);
    const d = document.querySelector<HTMLDialogElement>("dialog[open]");
    check(d && d.scrollWidth <= d.clientWidth + 1, "Dialog overflow " + key);
    await mark(key);
    await reach("seen-" + key);
  }
  async function press(q: string) {
    const b = await wait(
      () => document.querySelector<HTMLButtonElement>(q + ":enabled"),
      q,
    );
    check(b.getClientRects().length, "Missing " + q);
    b.click();
    await sleep(120);
  }
  await send("import");
  const lib = await h.lib();
  check(
    lib.songs.length === 1,
    "Expected exactly one generated track per profile",
  );
  const local = lib.songs[0];
  check(local.path.endsWith("Calibrate.wav"), "Unexpected fixture");
  notes.edit = local.id;
  if (!first) {
    await h.loadRow(0, local.id);
    await until(
      "paused local deck",
      (s) => s.view.board.decks[0].id === local.id,
    );
  }
  await click("room");
  check(
    !document.querySelector('[data-id="bind-address"]') &&
      !!document.querySelector("[data-id=join-room]") &&
      !!document.querySelector("[data-id=enter-room]"),
    "Old connection controls visible",
  );
  input(
    document.querySelector<HTMLInputElement>('[data-id="dj-name"]')!,
    first ? "River" : "Echo",
  );
  if (first) {
    await shot("create");
  } else {
    await shot("join");
    const code = await wait(
      () => send<string | null>("qa_room_code"),
      "new code",
      24000,
    );
    check(
      /^[A-Z0-9]{4}(-[A-Z0-9]{4}){4}$/.test(code),
      "Unexpected room code format",
    );
    const field = document.querySelector<HTMLInputElement>(
      '[data-id="enter-invite"]',
    )!;
    input(field, (code[0] === "A" ? "B" : "A") + code.slice(1));
    await click("join-room");
    await wait(
      () =>
        document
          .querySelector("dialog [role=alert]")
          ?.textContent?.includes("code"),
      "unknown room refused",
    );
    const original = await snap();
    check(
      original.room?.role === "solo" &&
        original.view.board.decks[0].id === local.id,
      "Invalid code cleared local decks",
    );
    notes.refused = true;
    input(
      document.querySelector<HTMLInputElement>('[data-id="enter-invite"]')!,
      code.toLowerCase().replaceAll("-", " "),
    );
  }
  await click(first ? "enter-room" : "join-room");
  const joined = await until(
    "room connected",
    (s) => s.room?.online && !!s.room.group,
  );
  observe("joined", joined);
  const code = joined.room!.invite;
  check(
    code.length === 24 &&
      !code.includes("/") &&
      joined.room!.group!.clock === "",
    "Address leaked",
  );
  if (first) {
    // An online engine can precede the next paint. Exercise the actual
    // button with a profile-only clipboard so the user's stays untouched.
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        async writeText(text: string) {
          copied = text;
        },
      },
    });
    await click("copy-invite");
    check(copied === code, "Wrong clipboard content");
    notes.copied = true;
    await send("qa_room_code");
    await click("back-decks");
  } else {
    await wait(() => !document.querySelector("dialog[open]"), "back to decks");
  }
  await until(
    "two DJs",
    (s) => s.room?.group?.people.filter((p) => p.live).length === 2,
  );
  await barrier("met");
  observe("before cut", await snap());
  if (!first) await send("qa_cut");
  if (!first)
    await until(
      "automatic return",
      (s) => s.room?.online && s.room.reconnects === 1,
    );
  observe("returned", await snap());
  await barrier("returned");
  await until(
    "restored roster",
    (s) => s.room?.group?.people.filter((p) => p.live).length === 2,
  );
  check(
    (await snap()).room?.role === (first ? "dj-1" : "dj-2"),
    "Seat changed",
  );
  await h.loadRow(me, local.id);
  const decision = await wait(async () => {
    if (document.querySelector('[data-id="share-once"]')) return "permission";
    return (await snap()).room?.group?.decks[me] ? "selection" : null;
  }, "choice or private track prompt");
  if (decision === "permission") await click("share-once");
  notes.selection = decision;
  const loaded = await wait(
    async () => {
      const s = await snap();
      return [0, 1].every(
        (i) =>
          s.view.board.decks[i].length &&
          s.room?.group?.decks[i] &&
          !s.room.group.decks[i]?.waiting &&
          !s.room.group.decks[i]?.incomplete,
      )
        ? s
        : null;
    },
    "audio ready",
    30000,
  );
  observe("prepared", loaded);
  notes.edits = loaded.view.board.decks.slice(0, 2).map((d) => d.id);
  check(
    loaded.view.board.decks[me].id === local.id &&
      loaded.view.board.decks[1 - me].id !== local.id,
    "Wrong source",
  );
  const change = 100 * (174 / 164 - 1);
  if (!first) {
    if (!loaded.view.board.decks[1].lock) await click("lock1");
    await live(1, "range", 10);
    await until("range applied", (s) => s.view.board.decks[1].range === 10);
    await live(1, "pitch", change);
  }
  await until("shared key lock", (s) => {
    const d = s.view.board.decks[1];
    return d.lock && !d.sync && Math.abs(d.pitch - change) < 0.0001;
  });
  await live(me, "fader", first ? 1 : 0);
  await send("phones", { op: "cue", side: me });
  await until(
    "channel setup",
    (s) => s.view.board.decks[0].fader === 1 && !s.view.board.decks[1].fader,
  );
  await barrier("ready");
  observe("record", await snap());
  notes.take = await send("start", { replay: true, wav: true });
  await barrier("recording");
  if (first) await live(0, "play");
  await until("deck one", (s) => s.view.board.decks[0].pos > 15000);
  if (!first) await live(1, "play");
  await until("private cue", (s) => s.view.board.decks[1].pos > 30000);
  if (!first) await live(1, "fader", 1);
  await until("both live", (s) =>
    s.view.board.decks.slice(0, 2).every((d) => d.playing && d.fader === 1),
  );
  await click("room");
  await barrier("open");
  if (first) {
    await shot("together");
    await press('[data-manage="dj-2"]');
    await press('[data-command="offer"]');
    await click("confirm-offer");
  } else {
    await until(
      "leader offered",
      (s) => s.room?.group?.timing.proposal?.target === "dj-2",
    );
    await shot("handoff");
    await click("accept-lead");
  }
  const moved = await until(
    "leader switched",
    (s) =>
      s.room?.group?.timing.leader === "dj-2" &&
      s.room.group.timing.generation === 1,
  );
  check(moved.room!.invite !== code, "Old code still active");
  observe("leader", moved);
  notes.switch = moved.room!.group!.timing.switched_at;
  await click("back-decks");
  await sleep(900);
  await barrier("playing");
  const state = await snap();
  const room = state.room!,
    g = room.group!;
  observe("playing", state);
  notes.starts = state.view.board.decks.slice(0, 2).map((d) => d.starts);
  notes.playing = state.view.board.decks.slice(0, 2).map((d) => d.playing);
  notes.cues = state.view.phones.cue;
  notes.duringPlay = g.during_play;
  notes.misses = g.misses;
  notes.waits = g.waits;
  notes.received = g.received;
  notes.late = state.late;
  notes.reconnects = room.reconnects;
  notes.rtt = room.rtt_ms;
  notes.protocol = g.network;
  check(!!state.record, "Recording interrupted");
  await barrier("measured");
  await live(me, "pause");
  await until("both stopped", (s) =>
    s.view.board.decks.slice(0, 2).every((d) => !d.playing),
  );
  await sleep(250);
  const last = await snap();
  observe("both stopped", last);
  notes.waits = last.room!.group!.waits;
  notes.duringPlay = last.room!.group!.during_play;
  notes.reconnects = last.room!.reconnects;
  await send("stop");
  await barrier("finished");
  await send("offline", { endShared: true });
  await until("offline", (s) => s.room?.role === "solo");
}
