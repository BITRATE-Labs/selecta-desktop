// Two isolated four-deck windows share playback and transfer ownership while recording.
import {
  type Library,
  type Snapshot,
  defaultSides as sides,
  letter,
  send,
  blank,
} from "./api";
import { changeChoices } from "./control-choices";
import { invitePeer, joinPeer } from "./trial-driver";
import {
  byId,
  check,
  find,
  type Driver,
  type Report,
} from "./workspace-layout";

async function connect(host: boolean, notes: Report, h: Driver, list: Library) {
  const { wait, until, sleep } = h;
  if (host) await invitePeer();
  else await wait(joinPeer, "friend invitation", 30000);
  const initial = await until(
    "connected",
    (s) => s.room?.online && s.room.role === (host ? "host" : "friend"),
  );
  check(
    initial.view.board.decks.every((d) => d.id === blank),
    "room inherited decks",
  );
  notes.actor = initial.room?.role;
  const mine = host ? ([0, 2] as const) : ([1, 3] as const);
  changeChoices({ firstAtZero: false, start: "cue" });
  await sleep(800);
  for (const i of mine) {
    await h.loadRow(i, list.demos[i]);
    await until("load " + letter(i), (s) => s.view.board.decks[i].length);
  }
  const loaded = await until("four ready", (s) =>
    s.view.board.decks
      .slice(0, 4)
      .every((d, i) => d.id === list.demos[i] && d.length),
  );
  check(
    loaded.view.board.decks
      .slice(0, 4)
      .every((d, i) => d.owner === (i % 2 ? "friend" : "host")),
    "owner mismatch",
  );
  check(
    sides.every(
      (i) =>
        loaded.view.board.decks[i].pos ===
        list.songs.find((t) => t.id === list.demos[i])!.marks.cue,
    ),
    "Room loads must start on the authored cues",
  );
  await h.referenceMix(host);
  notes.before = loaded.view.board.decks.slice(0, 4).map((d) => d.owner);
  return mine;
}

export async function shared(name: string, notes: Report, h: Driver) {
  const host = name === "quad-host";
  const { lib, input, click, until, sleep } = h;
  const list = await lib();
  const mine = await connect(host, notes, h, list);
  const q = 'input[aria-label="Search"]';
  if (host) input(find(q), "orchard");
  const cued = host ? 2 : 3;
  await click("cue" + cued);
  const ready = await until("local headphones", (s) => s.view.phones.cue[cued]);
  check(ready.view.phones.cue.filter(Boolean).length === 1, "cue shared");
  notes.take = await send<string>("start", { wav: true, replay: true });
  await sleep(2300);
  for (const i of mine) await click("play" + i);
  const playing = await until("four playing", (s) =>
    s.view.board.decks.slice(0, 4).every((d) => d.playing),
  );
  check(
    playing.view.board.decks.slice(0, 4).every((d) => d.starts === 1),
    "duplicate play",
  );
  check(
    find<HTMLInputElement>(q).value === (host ? "orchard" : ""),
    "search left computer",
  );
  check(
    !find(byId(host ? "play3" : "play2")).matches(":enabled"),
    "wrong owner controls active",
  );
  await passDeck(host, notes, h, list, playing);
  await sharedEffects(host, notes, h);
}

async function passDeck(
  host: boolean,
  notes: Report,
  h: Driver,
  list: Library,
  playing: Snapshot,
) {
  const { live, until, sleep, click, snap } = h;
  if (host) await live(2, "fader", 0.75);
  else {
    await live(1, "fader", 0.5);
    await live(3, "fader", 0.25);
  }
  const heard = await until(
    "all gains",
    (s) =>
      s.view.board.decks
        .slice(0, 4)
        .every((d, i) => d.fader === [1, 0.5, 0.75, 0.25][i]) &&
      s.view.levels.c > 0 &&
      s.view.levels.d > 0,
  );
  notes.heard = heard.view.levels;
  notes.cue = heard.view.phones.cue;
  await sleep(1100);
  if (!host) await click("pass-3");
  else {
    await until("live offer", (s) => s.view.board.decks[3].offered);
    await click("accept-3");
  }
  await until("accepted", (s) => s.view.board.decks[3].owner === "host");
  if (host) await live(3, "fader", 0.625);
  await until("D moved by host", (s) => s.view.board.decks[3].fader === 0.625);
  await sleep(1000);
  const done = await snap();
  check(
    done.view.board.decks
      .slice(0, 4)
      .every(
        (d, i) =>
          d.playing &&
          d.id === list.demos[i] &&
          d.starts === 1 &&
          d.pos > playing.view.board.decks[i].pos,
      ),
    "deck interrupted by handoff",
  );
  check(done.room?.missed === 0, "missed move");
  notes.late = done.late;
  notes.rtt = done.room.rtt_ms;
  notes.after = done.view.board.decks.slice(0, 4).map((d) => d.owner);
  notes.starts = done.view.board.decks.slice(0, 4).map((d) => d.starts);
  notes.ids = done.view.board.decks.slice(0, 4).map((d) => d.id);
  await send("stop");
  await sleep(1000);
}

async function sharedEffects(host: boolean, notes: Report, h: Driver) {
  const { live, until, wait, snap, sleep } = h;
  // Keep all transports running while switching sound and arming a fresh take.
  const selector = byId("color-fx");
  function pickColor(value: string) {
    find(selector).click();
    find('[data-color-choice="' + value + '"]').click();
  }
  if (host) pickColor("dub_echo");
  await until("shared echo", (s) => s.view.board.fx === "dub_echo");
  if (!host) await live(1, "color", -0.68);
  await until(
    "deck 2 echo",
    (s) => Math.abs(s.view.board.decks[1].color + 0.68) < 0.0001,
  );
  await wait(
    () => find<HTMLButtonElement>(selector).disabled === host,
    "protect live Color",
  );
  await sleep(1100);
  notes.fxTake = await send<string>("start", { wav: true, replay: true });
  await sleep(1600);
  if (!host) pickColor("pitch");
  await until("friend changes effect", (s) => s.view.board.fx === "pitch");
  if (host) await live(2, "color", 0.25);
  const fx = await until(
    "both pitch controls",
    (s) => s.view.board.decks[2].color === 0.25,
  );
  check(
    fx.view.board.decks.slice(0, 4).every((d) => d.playing && d.starts === 1),
    "FX interrupted transport",
  );
  await wait(
    () => find<HTMLButtonElement>(selector).disabled,
    "both DJs using Color",
  );
  notes.activeColor = fx.view.board.decks.slice(0, 4).map((d) => d.color);
  await sleep(3750);
  await live(host ? 2 : 1, "color", 0);
  await until("both dry", (s) =>
    s.view.board.decks.every((d) => d.color === 0),
  );
  await wait(
    () => !find<HTMLButtonElement>(selector).disabled,
    "selector unlocked",
  );
  if (host) pickColor("filter");
  await until("dry filter restored", (s) => s.view.board.fx === "filter");
  await sleep(600);
  const end = await snap();
  check(
    !end.room?.missed &&
      end.view.board.decks.slice(0, 4).every((d) => d.starts === 1),
    "missed FX move or double start",
  );
  await send("stop");
  await sleep(900);
}
