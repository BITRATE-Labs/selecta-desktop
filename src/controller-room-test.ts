import { send, type Snapshot } from "./api";
import type { harness } from "./trial";

function requireState(ok: unknown, what: string): asserts ok {
  if (!ok) throw Error(what);
}
type Packet = [number, number, number];
const decks = (s: Snapshot) => s.view.board.decks;
export async function controllerRoom(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { lib, until, wait, sleep, snap } = h;
  const host = name.endsWith("-host"),
    role = host ? "host" : "friend";
  const trace: { event: string; frame: number; ms: number }[] = [];
  const wire: { packets: Packet[]; frame: number }[] = [];
  const t0 = performance.now();
  notes.trace = trace;
  notes.wire = wire;
  const mark = (event: string, s: Snapshot) => {
    if (s.record) notes.startFrame = s.view.at - s.record[0];
    trace.push({ event, frame: s.view.at, ms: performance.now() - t0 });
    return s;
  };
  const see = async (event: string, p: (s: Snapshot) => unknown) =>
    mark(event, await until(event, p));
  async function midi(...packets: Packet[]) {
    wire.push({ packets, frame: (await snap()).view.at });
    await send("qa_midi", { packets });
  }
  const press = (s: number, n: number) => midi([s, n, 127], [s, n, 0]);
  // With another DJ here a fader catches first, so start where it is: closed.
  const up = (side: number) =>
    midi(
      [176 + side, 19, 0],
      [176 + side, 51, 0],
      [176 + side, 19, 127],
      [176 + side, 51, 127],
    );
  if (host) {
    await send("host", { ip: "127.0.0.1" });
    await send("qa_invite");
  } else {
    await wait(
      () =>
        send("qa_join")
          .then(() => true)
          .catch(() => false),
      "private invite",
      22000,
    );
  }
  const connected = await see(
    "connected",
    (s) => s.room?.online && s.room.role === role,
  );
  requireState(
    !connected.record && decks(connected).every((d) => !d.playing),
    "Unexpected start",
  );
  const side = host ? 0 : 1;
  const list = await lib();
  const entry = list.songs.find((e) => e.id === list.demos[side])!;
  notes.ids = list.demos.slice(0, 2);
  await send("control", {
    change: { op: "select", side, id: entry.id, rev: 1, marks: entry.marks },
  });
  await see("both ready", (s) => decks(s)[0].length && decks(s)[1].length);
  notes.take = await send<string>("start", { wav: true, replay: true });
  // Both roles issue a local headphone cue. Neither crosses the room.
  await press(144 + side, 84);
  await sleep(900);
  if (host) await press(144, 11);
  const live = await see("host playing", (s) => decks(s)[0].playing);
  requireState(
    live.view.phones.cue[0] === host && live.view.phones.cue[1] !== host,
    "Headphone assignment crossed the room",
  );
  if (!host) {
    // An intentional attempt on the other DJ's deck must fail on the host.
    const prior = live.room!.notice;
    await press(150, 36);
    const blocked = await see(
      "ownership refused",
      (s) => s.room!.notice > prior,
    );
    requireState(
      !decks(blocked)[2].length && decks(blocked)[0].parts == null,
      "Replaced the other DJ's edit",
    );
    notes.reason = blocked.room!.message;
    await press(145, 11);
  }
  await see("both playing", (s) => decks(s)[1].playing);
  if (!host) {
    await sleep(260);
    await press(150, 37);
  }
  const split = await see(
    "drums on 4",
    (s) => decks(s)[1].parts === 6 && decks(s)[3].parts === 1,
  );
  const [, original, , drums] = decks(split);
  requireState(
    drums.id === list.demos[1] &&
      drums.pos === original.pos &&
      drums.fader === 0 &&
      drums.playing,
    "Unsafe part move",
  );
  if (host) {
    // Prepare the track from deck 4 on 3 without playing it or touching 4.
    await press(150, 94);
  }
  const copy = await see("paused copy", (s) => decks(s)[2].length > 0);
  const [a, b, c, d] = decks(copy);
  requireState(
    !c.playing &&
      !c.starts &&
      c.id === d.id &&
      c.owner === "host" &&
      d.owner === "friend" &&
      b.playing &&
      a.playing,
    "Copy claimed the other deck",
  );
  // Shift + Browse cannot overwrite a playing destination.
  if (host) {
    const notice = copy.room!.notice;
    await press(150, 93);
    const protectedDeck = await see(
      "live deck protected",
      (s) => s.room!.notice > notice,
    );
    requireState(
      decks(protectedDeck)[0].id === a.id && decks(protectedDeck)[0].playing,
      "Crossed a live deck",
    );
    notes.reason = protectedDeck.room!.message;
  } else {
    await sleep(430);
    await up(1);
    await up(3);
    await press(150, 125);
    await until("dual control on", (s) => s.pads.dual[1]);
  }
  await see(
    "recombined",
    (s) => decks(s)[1].fader === 1 && decks(s)[3].fader === 1,
  );
  if (!host) {
    await sleep(650);
    await midi([145, 95, 127], [145, 95, 127], [145, 95, 0]);
  }
  const jump = await see(
    "paired jump",
    (s) =>
      Math.abs(
        decks(s)[1].pos -
          b.pos -
          (s.view.at - copy.view.at) -
          (4 * 48000 * 60) / 174,
      ) < 1,
  );
  requireState(decks(jump)[1].pos === decks(jump)[3].pos, "Drum drift");
  if (!host) {
    await sleep(370);
    await send("qa_cut");
  }
  const lost = await see("lost", (s) => !s.room?.online);
  const back = await see(
    "back",
    (s) => s.room?.online && s.room.reconnects > 0,
  );
  for (const i of [0, 1, 3]) {
    const d = decks(back)[i];
    requireState(
      d.pos > decks(lost)[i].pos &&
        d.starts === 1 &&
        d.id === decks(lost)[i].id,
      "Track restarted on reconnect",
    );
  }
  if (!host) {
    await sleep(570);
    await press(147, 11);
  }
  const paused = await see(
    "paired pause",
    (s) => !decks(s)[1].playing && !decks(s)[3].playing,
  );
  requireState(
    decks(paused)[1].pos === decks(paused)[3].pos && decks(paused)[0].playing,
    "Coupled pause affected the wrong music",
  );
  if (host) {
    await sleep(350);
    await press(144, 11);
  }
  const finished = await see("paused", (s) =>
    decks(s).every((d) => !d.playing),
  );
  notes.starts = decks(finished).map((d) => d.starts);
  notes.cue = finished.view.phones.cue;
  notes.owners = decks(finished).map((d) => d.owner);
  notes.actor = finished.room?.role;
  notes.late = finished.late;
  notes.missed = finished.room?.missed;
  notes.reconnects = finished.room?.reconnects;
  await send("stop");
  await sleep(450);
}
