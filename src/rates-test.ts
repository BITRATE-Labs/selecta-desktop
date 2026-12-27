import { send } from "./api";
import type { harness } from "./trial";
export async function rateTest(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const host = name.endsWith("host");
  const me = host ? 0 : 1;
  const { until, sleep, live, snap, wait } = h;
  const barrier = async (phase: string) => {
    await send("qa_phase", { phase: phase + me, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: phase + (1 - me) }),
      phase,
      30000,
    );
  };
  await send("import");
  const library = await h.lib();
  const local = library.songs.find((t) => t.path.endsWith("Calibrate.wav"));
  if (!local) throw Error("Generated signal not imported");
  notes.edit = local.id;
  if (host) {
    await send("room", { ip: "127.0.0.1", name: "Host" });
    await until("own room", (s) => s.room?.online && s.room.role === "dj-1");
    await send("qa_invite");
  } else {
    await wait(
      () =>
        send("qa_join").then(
          () => true,
          () => false,
        ),
      "invite",
      24000,
    );
  }
  await until(
    "both clocks",
    (s) =>
      s.room?.online &&
      s.room?.group?.people.filter((p) => p.live).length === 2,
  );
  const marks = { bpm: 120, grid: 0, cue: 0, drop: 192000 };
  await send("control", {
    change: {
      side: me,
      id: local.id,
      rev: 1,
      marks,
      op: "select",
    },
  });
  const loaded = await wait(
    async () => {
      const x = await snap();
      return [0, 1].every(
        (i) =>
          x.view.board.decks[i].length &&
          x.room?.group?.decks[i] &&
          !x.room.group.decks[i]?.waiting &&
          !x.room.group.decks[i]?.incomplete,
      )
        ? x
        : null;
    },
    "all audio ready",
    50000,
  );
  const pair = loaded.view.board.decks.slice(0, 2);
  notes.edits = pair.map((d) => d.id);
  if (pair[me].id !== local.id || pair[1 - me].id === local.id)
    throw Error("Wrong source");
  // The 16-second calibration files are too short for automatic analysis.
  // Confirm their authored beat at frame zero, even though the placeholder
  // for a track with no tempo also reads 120 BPM.
  await send("edit", {
    side: me,
    id: local.id,
    rev: pair[me].rev,
    marks,
    gridSet: true,
    tempoSet: true,
  });
  await until("calibration grids on both decks", (s) =>
    s.view.board.decks
      .slice(0, 2)
      .every(
        (d) =>
          d.has_grid &&
          !d.no_tempo &&
          d.marks.bpm === 120 &&
          d.marks.grid === 0,
      ),
  );
  await h.referenceMix(host);
  await send("phones", { op: "cue", side: me });
  await send("phones", { op: "level", value: 0.8 });
  await live(me, "fader", host ? 1 : 0);
  await until(
    "channel levels",
    (s) =>
      s.view.board.decks[0].fader === 1 && s.view.board.decks[1].fader === 0,
  );
  await sleep(400);
  notes.rate = await send("qa_device", { start: true });
  notes.take = await send("start", { replay: true, wav: true });
  await barrier("capture");
  const press = (op: string, value = 0) =>
    send("control", {
      change: {
        side: me,
        id: local.id,
        rev: pair[me].rev,
        op,
        value,
        next_beat: true,
      },
    });
  if (host) await live(me, "play");
  await until("first solo beats", (s) => s.view.board.decks[0].pos > 32000);
  if (!host) await press("play");
  await until("two cue beats", (s) => s.view.board.decks[1].pos > 39000);
  if (!host) await press("fader", 1);
  const both = await until(
    "both headphones and master",
    (s) =>
      s.view.board.decks[1].fader === 1 && s.view.board.decks[1].pos > 366000,
  );
  notes.positions = both.view.board.decks.slice(0, 2).map((d) => d.pos);
  notes.starts = both.view.board.decks.slice(0, 2).map((d) => d.starts);
  notes.cues = both.view.phones.cue;
  notes.misses = both.room?.group?.misses;
  notes.late = both.late;
  notes.duringPlay = both.room?.group?.during_play;
  notes.bytes = both.room?.group?.received;
  // Both DJs stop on the same beat. Disk I/O for the test rendezvous must
  // stay outside playback so that a stalled write cannot end the signal.
  await press("pause");
  const paused = await until(
    "paused",
    (s) => !s.view.board.decks.some((d) => d.playing),
  );
  const [a, b] = paused.view.board.decks;
  if (
    [a, b].some((d) => d.pos >= d.length || d.starts !== 1) ||
    (a.pos - b.pos) % 24000
  )
    throw Error("Expected one aligned stop before the files ended");
  notes.stopped = [a.pos, b.pos];
  await sleep(350);
  await send("stop");
  await send("qa_device", { start: false });
  await barrier("done");
}
