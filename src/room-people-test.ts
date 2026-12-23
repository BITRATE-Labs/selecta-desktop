// Only used by the isolated loopback --lab scenarios.
import type { harness } from "./trial";
import { send, type Access, type Snapshot, type Role, type Side } from "./api";

function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw Error(label);
}
const seats = ["one", "two", "three", "four", "five"];
const names = ["Devon", "Indigo", "Pax", "June", "Lux"];
const role = (i: number): Role => ("dj-" + (i + 1)) as Role;
const group = (s: Snapshot) => s.room?.group;
const people = (s: Snapshot) => group(s)?.people ?? [];
const playing = (s: Snapshot) =>
  s.view.board.decks.slice(0, 4).every((d) => d.playing);
const access = (s: Snapshot, i: number) =>
  people(s).find((p) => p.role === role(i))?.access;

export async function membership(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { wait, click, until, input, sleep, snap } = h;
  const seat = name.slice("roles-".length);
  const i = seats.indexOf(seat);
  const extra = await send<boolean>("qa_phase", { phase: "extra" });
  const mark = (phase: string) => send("qa_phase", { phase, set: true });
  const reach = (phase: string) =>
    wait(() => send<boolean>("qa_phase", { phase }), phase, 95000);
  const barrier = async (tag: string, who = [0, 1, 2, 3]) => {
    await mark(tag + i);
    await Promise.all(who.map((n) => reach(tag + n)));
  };
  async function picture(key: string) {
    await sleep(150);
    const d = document.querySelector<HTMLDialogElement>("dialog[open]")!;
    check(d.scrollWidth <= d.clientWidth + 1, "overflow in " + key);
    await mark(key);
    await reach("seen-" + key);
  }
  async function press(q: string) {
    const b = await wait(
      () => document.querySelector<HTMLButtonElement>(q + ":enabled"),
      q,
    );
    check(b.getClientRects().length, "hidden " + q);
    b.click();
    await sleep(95);
  }
  async function act(j: number, k: string, preview?: string) {
    await press('[data-manage="' + role(j) + '"]');
    if (preview) await picture(preview);
    await press('[data-command="' + k + '"]');
    await click("confirm-" + k);
  }
  const hasRole = (j: number, tag: Access) =>
    until(tag, (s) => access(s, j) === tag);
  const focus = (j: number) =>
    until(
      "offer for " + names[j],
      (s) => group(s)?.timing.proposal?.target === role(j),
    );
  const finished = (j: number) =>
    until(
      "leading " + names[j],
      (s) => group(s)?.timing.leader === role(j) && !group(s)?.timing.proposal,
    );
  async function pass(
    from: number,
    to: number,
    who: number[],
    label: string,
    show = false,
  ) {
    const before = (await snap()).room!;
    if (i === from) await act(to, "offer");
    if (i === to) {
      await focus(to);
      if (show) await picture("accept");
      await click("accept-lead");
    }
    const live = await finished(to);
    const a = live.room!,
      t = a.group!.timing;
    check(
      a.lead_ms === (extra ? 40 : 20) &&
        a.group!.network.min_minor === before.group!.network.min_minor &&
        playing(live) &&
        a.invite !== before.invite &&
        live.record?.[1] &&
        live.record[2],
      "timing, access or recording changed during " + label,
    );
    check(
      t.generation === before.group!.timing.generation + 1 && t.switched_at,
      "clock transition on " + label,
    );
    await wait(
      async () => (await send<boolean>("qa_guard")) === (i === to),
      "quit warning follows the computer keeping time",
      4000,
    );
    cuts.push(t.switched_at);
    await barrier(label, who);
  }
  function observe(s: Snapshot) {
    const g = group(s)!;
    check(s.room?.online && playing(s), "lost sound");
    check(
      s.view.board.decks.slice(0, 4).every((d) => d.starts === 1),
      "repeated start",
    );
    check(!g.during_play && !g.misses && !s.late, "lost frames");
    notes.starts = s.view.board.decks.slice(0, 4).map((d) => d.starts);
    notes.timing = {
      late: s.late,
      misses: g.misses,
      during: g.during_play,
      gaps: g.gaps,
      reconnects: s.room.reconnects,
    };
    notes.end = s.view.at;
  }
  async function saveAndReturn(removed = false) {
    const s = await snap();
    if (removed) {
      await until("removed", (t) => group(t)?.ended === "removed");
      await wait(() => document.querySelector(".roomEnded"), "removal screen");
      if (i === 4) await picture("removed");
    } else {
      observe(s);
      await click("leave-room");
      await wait(() => document.querySelector(".leaveCheck"), "save on leave");
      if (i === 0) await picture("leave");
    }
    await click("leave-room");
    await until(
      "practice after exit",
      (v) => v.room?.role === "solo" && !v.record,
    );
    notes.take = (await h.takes()).find(
      (t) => t.name !== "example" && t.info.replay && t.info.wav,
    )?.name;
    check(notes.take, "recording lost on exit");
    notes.removed = removed;
  }
  const cuts: number[] = [];
  notes.cuts = cuts;
  if (i > 0 && i < 4) await reach("arrived" + (i - 1));
  await click("room");
  if (!i && extra) {
    const option = await wait(
      () =>
        document.querySelector<HTMLSelectElement>('[data-id="room-buffer"]'),
      "room buffer",
    );
    check(option.value === "standard", "Extra must be opt-in");
    option.value = "extra";
    option.dispatchEvent(new Event("change", { bubbles: true }));
    await picture("buffer");
  }
  if (i) {
    await press('[data-room-tab="join"]');
    const code = await wait(
      () => send<string | null>("qa_code"),
      "invitation",
      110000,
    );
    input(
      document.querySelector<HTMLInputElement>('[data-id="enter-invite"]')!,
      code,
    );
  }
  input(
    document.querySelector<HTMLInputElement>('[data-id="dj-name"]')!,
    names[i],
  );
  await click("enter-room");
  const connected = await until(
    "connected",
    (s) => s.room?.online && s.room.role === role(i),
  );
  check(connected.room!.lead_ms === (extra ? 40 : 20), "wrong buffer on join");
  check(
    connected.room!.group!.network.min_minor === 11,
    "wrong minimum room version",
  );
  notes.bufferMs = connected.room!.lead_ms;
  notes.role = role(i);
  if (!i) {
    await send("qa_invite");
    await click("back-decks");
  }
  await mark("arrived" + i);
  if (i === 4) {
    await until("caught up", (s) => playing(s) && access(s, 1) === "owner");
    await send("start", { replay: true, wav: true });
    await click("room");
    await mark("joined-late");
    await reach("late-mixing");
    observe(await snap());
    await mark("late-audio");
    await saveAndReturn(true);
    await mark("out5");
    return;
  }
  await until(
    "four online",
    (s) => people(s).filter((p) => p.live).length === 4,
  );
  await wait(() => {
    const button = document.querySelector('header [data-id="room"]');
    const badges = button?.querySelectorAll(".roomFaces [data-hint]");
    return (
      badges?.length === 4 &&
      Array.from(badges).every((badge) =>
        names.includes(badge.getAttribute("data-hint") ?? ""),
      ) &&
      button!.scrollWidth <= button!.clientWidth + 1
    );
  }, "compact DJ badges");
  if (i === 3) {
    await click("recording-settings");
    await click("wav");
    await click("recording-done");
    await click("record");
    await until("replay only", (s) => s.record?.[1] && !s.record[2]);
    await mark("one-recording");
  } else {
    await reach("one-recording");
    check(!(await snap()).record, "another DJ started this recorder");
    await click("record");
    await until("both local switches", (s) => s.record?.[1] && s.record[2]);
  }
  await barrier("record");
  const mine = i as Side,
    id = (await h.lib()).demos[mine];
  await h.loadRow(mine, id);
  await until(
    "own track ready",
    (s) =>
      s.view.board.decks[mine].id === id &&
      !!s.view.board.decks[mine].length &&
      !group(s)?.decks[mine]?.waiting,
  );
  await h.live(mine, "fader", 0.4);
  await barrier("prepared");
  if (i === 1) await click("cue1");
  await click("play" + mine);
  const sound = await until("four tracks playing", playing);
  check(sound.view.phones.cue[1] === (i === 1), "headphones shared");
  if (i === 3) {
    await sleep(500);
    await click("capture");
    await until("closed replay only", (s) => !s.record);
    await click("recording-settings");
    await click("wav");
    await click("replay");
    await picture("recording");
    await click("recording-done");
    await click("record");
    await until("WAV only", (s) => s.record && !s.record[1] && s.record[2]);
    await sleep(1150);
    await click("capture");
    await until("closed WAV only", (s) => !s.record);
    const saved = (await h.takes()).filter((t) => t.name !== "example");
    notes.replayOnly = saved.find((t) => t.info.replay && !t.info.wav)?.name;
    notes.wavOnly = saved.find((t) => t.info.wav && !t.info.replay)?.name;
    check(
      saved.length === 2 && notes.replayOnly && notes.wavOnly,
      "two independent captures",
    );
    await click("recording-settings");
    await click("replay");
    await click("recording-done");
    await click("record");
    await until("both local switches", (s) => s.record?.[1] && s.record[2]);
  }
  await barrier("independent");
  const during = await snap();
  check(
    during.record?.[1] && during.record[2] && playing(during),
    "another DJ stopped this recorder",
  );
  check(
    !people(during).some((p) => "recording" in p),
    "local capture state in room data",
  );
  await click("room");
  await wait(() => document.querySelectorAll(".person").length === 4, "roster");
  check(
    !document.querySelector('.roomInvite input, [data-id="auto-preview"]'),
    "unexpected controls",
  );
  check(!document.querySelector(".roomRecording"), "recorders are local");
  check(
    document.querySelector('.person[data-access="owner"][data-leader]'),
    "initial roles",
  );
  await barrier("live");
  if (!i) {
    await act(1, "grant", "actions");
    await hasRole(1, "moderator");
    await act(1, "revoke");
    await hasRole(1, "member");
    await act(1, "grant");
    await hasRole(1, "moderator");
    await act(1, "offer");
  }
  if (i === 1) {
    await focus(1);
    await click("decline-lead");
    await finished(0);
    await mark("declined");
  }
  await reach("declined");
  await finished(0);
  await barrier("firstOffer");
  await pass(0, 2, [0, 1, 2, 3], "first", true);
  const after = await snap();
  check(
    after.record?.[2] &&
      access(after, 1) === "moderator" &&
      access(after, 0) === "owner" &&
      access(after, 2) === "member",
    "mixed up roles",
  );
  await barrier("roles");
  if (!i) {
    await picture("room");
    await act(1, "transfer");
  }
  await hasRole(1, "owner");
  check(
    !(await snap()).room!.group!.people.some((p) => p.access === "moderator"),
    "owner still moderator",
  );
  await barrier("new-owner");
  if (!i) {
    const started = performance.now();
    await wait(
      async () => {
        const s = await snap();
        const d = group(s)?.decks[0];
        const elapsed = Math.round(performance.now() - started);
        notes.progress = { available: d?.prepared, total: d?.pages, elapsed };
        return d && d.pages > 0 && d.pages === d.prepared;
      },
      "sent before leaving",
      85000,
    );
    await saveAndReturn();
    return;
  }
  await reach("first-exited");
  await until("creator gone", (s) => people(s).length === 3 && playing(s));
  await barrier("three", [1, 2, 3]);
  await pass(2, 1, [1, 2, 3], "second");
  if (i === 1) {
    await act(2, "grant");
    await hasRole(2, "moderator");
    await send("qa_invite");
  }
  await reach("joined-late");
  await until(
    "new member",
    (s) => people(s).length === 4 && people(s).every((p) => p.live),
  );
  const previous = (await snap()).room!.invite;
  if (i === 2) {
    await h.live(2, "low", 0);
    await sleep(2300);
    await mark("late-mixing");
    await reach("late-audio");
    await act(4, "remove");
  }
  await reach("out5");
  await until(
    "invite retired",
    (s) => s.room!.invite !== previous && people(s).length === 3,
  );
  await barrier("remove", [1, 2, 3]);
  if (i === 2) await act(3, "propose");
  if (i !== 2) {
    await until("voting", (s) => group(s)?.ballot?.target === role(3));
    if (i === 3) {
      check(!document.querySelector('[data-id="vote-yes"]'), "target voting");
      observe(await snap());
      await mark("watched");
      await saveAndReturn(true);
      await mark("out4");
      return;
    }
    await reach("watched");
    await picture("vote");
    await click("vote-yes");
  }
  await reach("out4");
  await until(
    "vote resolved",
    (s) => people(s).length === 2 && !group(s)?.ballot,
  );
  await barrier("voted", [1, 2]);
  await pass(1, 2, [1, 2], "third");
  if (i === 1) await h.live(1, "low", 0);
  await until("last EQ", (s) => s.view.board.decks[1].low === 0);
  await sleep(500);
  observe(await snap());
  await barrier("last", [1, 2]);
  await click("back-decks");
  await click("capture");
  await until("save", (s) => !s.record);
  notes.take = (await h.takes()).find((t) => t.name !== "example")?.name;
  check(notes.take, "no take");
  await barrier("done", [1, 2]);
}
