// The packaged Windows acceptance run uses the real DOM, IPC and mixer.
// There is no shared epoch, scheduled transport or score file in the app.
import {
  HZ,
  blank,
  letter,
  send,
  defaultSides as sides,
  type Side,
  type Snapshot,
} from "./api";
import type { harness } from "./trial";
function check(v: unknown, reason: string): asserts v {
  if (!v) throw Error(reason);
}
type Report = Record<string, unknown>;
const beat = (HZ * 60) / 174;
const group = (n: number) => (n % 2 ? ([2, 3] as const) : ([0, 1] as const));
const source = (deck: Side, cycle: number) =>
  (deck + Math.floor(cycle / 2)) % 4;
export async function endurance(
  name: string,
  notes: Report,
  h: typeof harness,
) {
  const { input, snap, wait, until, click, sleep, lib } = h;
  const solo = name.endsWith("solo"),
    host = name.endsWith("host"),
    split = name.startsWith("setroom"),
    long = name.startsWith("set20-") || name.startsWith("setroom20-");
  const onBeat = name.includes("-beat-");
  const buffer = name.includes("-short-")
    ? "short"
    : name.includes("-extra-")
      ? "extra"
      : "standard";
  const expectedMs = { short: 12, extra: 40, standard: 20 }[buffer];
  const cycles = long ? 12 : 3;
  const width = long ? 72 : 18;
  const endBar = long ? 870 : cycles * width;
  const role = solo ? "solo" : host ? "host" : "friend";
  const actor = split ? (host ? "dj-1" : "dj-2") : role;
  const crate = await lib();
  if (split)
    check(
      crate.songs.length === 2 && crate.demos.length === 2,
      "expected a two-track local crate",
    );
  const idFor = (i: Side, n: number) =>
    crate.demos[split ? ((i >> 1) + Math.floor(n / 2)) % 2 : source(i, n)];
  const owns = (d: Side) => solo || (host ? d % 2 === 0 : d % 2 === 1);
  if (host) {
    if (split) {
      if (buffer !== "standard") {
        await click("room");
        const option = await wait(
          () =>
            document.querySelector<HTMLSelectElement>(
              '[data-id="room-buffer"]',
            ),
          "room buffer",
        );
        check(
          option.value === "standard",
          "Custom room buffers must be opt-in",
        );
        option.value = buffer;
        option.dispatchEvent(new Event("change", { bubbles: true }));
        await click("enter-room");
      } else {
        await send("room", { ip: "127.0.0.1", name: "Host" });
      }
      await until(
        "clock listening",
        (s) => s.room?.online && s.room.role === "dj-1",
      );
      if (buffer !== "standard") {
        await wait(
          () =>
            document.querySelector('[data-id="playout"]')?.textContent ===
            `${expectedMs} ms buffer`,
          "room buffer display",
        );
        document
          .querySelector<HTMLButtonElement>(
            'dialog[open] button[aria-label="Close"]',
          )!
          .click();
      }
    } else await send("host", { ip: "127.0.0.1" });
    await send("qa_invite");
  } else if (!solo) {
    await wait(
      () =>
        send("qa_join")
          .then(() => true)
          .catch(() => false),
      "private connection",
      30000,
    );
  }
  if (split) {
    await until(
      "both on the clock",
      (s) => s.room?.group?.people.filter((p) => p.live).length === 2,
    );
  }
  const start = await until(
    "empty room",
    (s) =>
      s.room?.online &&
      s.room.role === actor &&
      s.view.board.decks.every((d) => d.id === blank),
  );
  check(
    start.room?.role === actor && !start.record,
    "local recorder must start off",
  );
  if (split) {
    notes.bufferMs = start.room.lead_ms;
    check(start.room.lead_ms === expectedMs, "wrong playout buffer");
  }
  notes.actor = actor;
  notes.local = crate.demos;
  notes.cycles = cycles;
  notes.bars = endBar;
  notes.role = role;
  notes.onBeat = onBeat;
  if (onBeat) {
    await click("viewPrefs");
    await click("pref-quantize");
    await click("doneView");
  }
  const snapButton = async (i: Side, on: boolean) => {
    const id = "quant" + i;
    const lit = () =>
      document
        .querySelector('[data-id="' + id + '"]')
        ?.getAttribute("aria-pressed");
    if (lit() !== String(on)) await click(id);
    await wait(() => lit() === String(on), "quantize " + letter(i));
  };
  await click("panes-quad");
  const load = async (i: Side, n: number) => {
    const id = idFor(i, n);
    const song = crate.songs.find((s) => s.id === id)!;
    const target = '[data-pane="' + i + '"] ';
    const field = document.querySelector<HTMLInputElement>(
      target + 'input[aria-label="Search"]',
    )!;
    input(field, song.title);
    await h.loadRow(i, id, target);
    await until("load " + letter(i) + " cycle " + n, (s) => {
      const d = s.view.board.decks[i];
      return (
        d.id === id &&
        d.owner === actor &&
        d.length &&
        !d.playing &&
        !d.starts &&
        d.pos === d.marks.cue
      );
    });
    if (onBeat && (n !== 0 || i !== 0)) await snapButton(i, true);
  };
  for (const i of sides) if (owns(i)) await load(i, 0);
  await until("four originals ready", (s) =>
    s.view.board.decks
      .slice(0, 4)
      .every(
        (d, i) =>
          d.length &&
          (!owns(i as Side) || d.id === idFor(i as Side, 0)) &&
          !s.room?.group?.decks[i]?.waiting,
      ),
  );
  await click("record");
  const recording = await until(
    "capturing both streams",
    (s) => s.record?.[1] && s.record[2],
  );
  check(recording.record, "recording");
  if (solo || host) {
    await sleep(2400);
    await click("play0");
  }
  const initial = await until(
    "master started",
    (s) => s.view.board.decks[0].playing,
  );
  const offset =
    initial.record![0] - Math.round(initial.view.board.decks[0].pos);
  notes.zero = offset;
  let last: Snapshot = initial;
  const focused: number[] = [];
  notes.cyclesAt = focused;
  let displayedAt = 0;
  const probes: {
    bar: number;
    leftMs: number;
    deck: number;
    observedFrame: number;
    readMs: number;
    toClickMs: number;
  }[] = [];
  notes.startButtons = probes;
  const at = async (bar: number, launching?: Side) => {
    const t = offset + Math.round(4 * bar * beat);
    for (;;) {
      const requestedAt = performance.now();
      const s = await snap();
      displayedAt = performance.now();
      if (
        !s.record ||
        s.record[3] ||
        !s.room?.online ||
        s.room.missed ||
        s.room.reconnects
      ) {
        const interruption = s.room?.group?.interruption;
        const frame =
          interruption?.recorded_frames ?? s.record?.[0] ?? last.record?.[0];
        const reason =
          s.record?.[3] || interruption?.writer_failed
            ? "recording writer failed"
            : interruption
              ? "room interruption (" + interruption.kind + ")"
              : !s.room?.online || s.room.missed || s.room.reconnects
                ? "room interruption"
                : "recording ended";
        notes.fault = {
          reason,
          targetBar: bar,
          targetFrame: t,
          frame,
          beat: frame == null ? null : Math.floor((frame - offset) / beat),
          interruption,
          waits: s.room?.group?.waits,
          missed: s.room?.missed,
          reconnects: s.room?.reconnects,
          pendingFrames: s.record?.[4],
        };
        throw Error(
          reason + " at frame " + frame + " while waiting for bar " + bar,
        );
      }
      last = s;
      const before = onBeat && launching !== undefined && owns(launching);
      // Use the same optional button as the short double. Press within
      // the preceding beat from this window's own displayed clock.
      const ahead = before
        ? 215 + (split ? s.room.lead_ms / 2 + s.room.rtt_ms / 2 : 0)
        : 0;
      const left = (t - s.record[0]) / 48;
      const ms = left - ahead;
      if (ms <= 0) {
        check(ms > -1200, "late action near bar " + bar + " by " + -ms + "ms");
        if (launching !== undefined && owns(launching))
          probes.push({
            bar,
            leftMs: left,
            deck: launching + 1,
            observedFrame: s.record[0],
            readMs: displayedAt - requestedAt,
            toClickMs: -1,
          });
        return;
      }
      await sleep(Math.max(2, Math.min(2000, ms - 20)));
    }
  };
  const fader = async (i: Side, x: number) => {
    const q = '[data-signal="' + i + '.fader"] input';
    const slider = document.querySelector<HTMLInputElement>(q)!;
    check(slider && !slider.disabled, "no fader " + letter(i));
    input(slider, String(x));
    await until(
      "fader " + letter(i) + " to " + x,
      (s) => Math.abs(s.view.board.decks[i].fader - x) < 0.00001,
    );
  };
  const toggle = async (i: Side, n: number, playing: boolean) => {
    // Act on the observation that triggered Play. A second read here
    // adds a round trip between seeing the beat and pressing the button.
    const d = (playing ? last : await snap()).view.board.decks[i];
    check(
      d.id === idFor(i, n) && d.length && d.playing !== playing,
      "wrong edit or state at cycle " + n + " deck " + letter(i),
    );
    if (playing)
      check(
        !d.starts && d.pos === d.marks.cue,
        "first beat lost at cycle " + n,
      );
    const probe = probes[probes.length - 1];
    if (playing) {
      check(probe?.deck === i + 1, "no Play observation");
      const button = document.querySelector<HTMLButtonElement>(
        '[data-id="play' + i + '"]',
      );
      check(button, "missing Play");
      button.addEventListener(
        "click",
        () => {
          probe.toClickMs = performance.now() - displayedAt;
        },
        { capture: true, once: true },
      );
    }
    await click("play" + i);
    if (playing) check(probe.toClickMs >= 0, "missing click timestamp");
    await until("transport " + letter(i), (s) => {
      const x = s.view.board.decks[i];
      return x.id === d.id && x.playing === playing && x.starts === 1;
    });
    if (onBeat && playing) await snapButton(i, false);
  };
  // Pause only the recording worker in an isolated profile. Keep mixing
  // through two fader moves while the queued audio accumulates.
  const delayWriter = async (bar: number) => {
    notes.stallBar = bar;
    notes.stallMs = 15000;
    notes.stallAt = last.record![0];
    await send("qa_stall", { ms: notes.stallMs });
  };
  const observeWriter = () => {
    notes.pendingFrames = last.record![4];
    notes.backlogVisible = !!document.querySelector(
      '[data-id="writer-backlog"]',
    );
    check(
      last.record![4] > 8 * HZ && notes.backlogVisible,
      "expected a visible write delay",
    );
  };
  for (let n = 0; n < cycles; n++) {
    const bar = n * width;
    const [lead, partner] = group(n);
    const [old, other] = group(n + 1);
    await at(bar, n ? lead : undefined);
    focused.push(last.record![0]);
    if (!long && n === 1) await delayWriter(bar);
    if (n && owns(lead)) await toggle(lead, n, true);
    await at(bar + 1);
    if (owns(partner)) await click("cue" + partner);
    await at(bar + 2, partner);
    if (owns(partner)) await toggle(partner, n, true);
    await at(bar + 3);
    if (owns(partner))
      await until(
        "private preview, cycle " + n,
        (s) =>
          s.view.phones.cue[partner] &&
          s.view.levels.phones > 0 &&
          !s.view.board.decks[partner].fader,
      );
    if (host && name.includes("-recovery-") && n < 2) {
      // Stall one ordered receiver across a friend's live fader movement.
      // The second wait also overlaps the deliberately blocked disk writer.
      await at(bar + 3.94);
      const ms = n ? 245 : 185;
      notes["delay" + n] = { ms, at: last.record![0] };
      await send("qa_room_delay", { ms });
    }
    await at(bar + 4);
    if (owns(partner)) await fader(partner, 0.5);
    await at(bar + 5);
    if (n)
      check(
        last.view.board.decks
          .slice(0, 4)
          .every((d) => d.playing && d.fader > 0 && d.starts === 1),
        "four-way overlap failed at bar " + (bar + 5),
      );
    if (owns(partner)) await click("cue" + partner);
    if (!n && owns(old)) await fader(old, 0.8);
    if (n) {
      await at(bar + 6);
      if (owns(other)) await fader(other, 0);
      await at(bar + 7);
      if (owns(old)) await fader(old, 0);
      // A 16-bar cue leaves 80 bars to play. Pause half a bar before EOF.
      await at(bar + 7.5);
      if (!long && n === 1) observeWriter();
      if (owns(old)) await toggle(old, n - 1, false);
      if (owns(other)) await toggle(other, n - 1, false);
      if (n + 1 < cycles) {
        await at(bar + 11);
        for (const i of group(n + 1)) if (owns(i)) await load(i, n + 1);
        if (owns(old)) await fader(old, 0.8);
      }
    }
    if (long) {
      await at(bar + 27);
      if (owns(lead)) await fader(lead, 0.5);
      await at(bar + 32);
      if (owns(partner)) await fader(partner, 1);
      if (n === 10) {
        await at(bar + 34);
        await delayWriter(bar + 34);
      }
      await at(bar + 40);
      if (owns(partner)) await fader(partner, 0);
      await at(bar + 44);
      if (n === 10) observeWriter();
      if (owns(partner)) await fader(partner, 0.6);
      await at(bar + 48);
      if (owns(lead)) await fader(lead, 0.85);
    }
  }
  await at(endBar);
  const finished = await snap();
  notes.late = finished.late;
  notes.missed = finished.room?.missed;
  notes.rtt = finished.room?.rtt_ms;
  notes.holds = finished.room?.group?.gaps;
  notes.held = finished.room?.group?.held;
  notes.recovered = finished.room?.group?.recovered;
  notes.waits = finished.room?.group?.waits;
  notes.duringPlay = finished.room?.group?.during_play;
  notes.unprepared = finished.room?.group?.misses;
  notes.sent = finished.room?.group?.sent;
  notes.received = finished.room?.group?.received;
  notes.lastFrame = finished.record?.[0];
  notes.drained =
    !!finished.record &&
    !finished.record[3] &&
    finished.record[4] < HZ &&
    !document.querySelector('[data-id="writer-backlog"]');
  check(notes.drained, "writer did not recover before the last beat");
  check(
    finished.view.board.decks.every(
      (d, i) => group(cycles - 1).some((x) => x === i) === d.playing,
    ),
    "unexpected finish",
  );
  await click("capture");
  const saved = await wait(
    async () => (await h.takes()).find((t) => t.name !== "example"),
    "saved endurance take",
    45000,
  );
  notes.take = saved.name;
  notes.frames = saved.info.frames;
  check(
    saved.info.replay && saved.info.wav && saved.info.actor === actor,
    "missing recording",
  );
  await sleep(1800);
}
