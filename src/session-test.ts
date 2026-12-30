// Four packaged processes, four separate profiles. Only loopback invites.
// The music and the expected clocks come from Tests/room.py.
import { send, type Side, type Snapshot, blank, mayUse } from "./api";
import type { harness } from "./trial";

const players = ["one", "two", "three", "four"];
function check(v: unknown, msg: string): asserts v {
  if (!v) throw Error(msg);
}
function clickButton(selector: string) {
  const b = document.querySelector<HTMLButtonElement>(selector);
  check(b && b.matches(":enabled"), "Missing button " + selector);
  b.click();
}

async function checkGroupStop(
  h: typeof harness,
  i: Side,
  barrier: (key: string) => Promise<void>,
) {
  const { click, until, sleep, snap } = h;
  // After accepting deck 1, the fourth DJ owns both outside decks.
  await barrier("before-stop-all");
  if (i === 3) await click("stop-all");
  await until("only decks 2 and 3 still playing", (s) => {
    const [a, b, c, d] = s.view.board.decks;
    return !a.playing && b.playing && c.playing && !d.playing;
  });
  await sleep(220);
  const end: Snapshot = await snap();
  check(
    end.view.board.decks
      .slice(0, 4)
      .every((d, n) => d.playing === (n === 1 || n === 2)),
    "Stop all changed the other DJs' decks or allowed a restart",
  );

  return end;
}
export async function circle(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { sleep, snap, until, wait, click, loadRow, live, lib, input } = h;
  const who = name.slice(7);
  const phase = (key: string) => send("qa_phase", { phase: key, set: true });
  const awaitPhase = (key: string) =>
    wait(() => send<boolean>("qa_phase", { phase: key }), key, 40000);
  async function barrier(key: string) {
    await phase(key + "-" + who);
    await Promise.all(players.map((a) => awaitPhase(key + "-" + a)));
  }
  const row = (id: string) =>
    wait(
      () => document.querySelector<HTMLElement>('[data-track="' + id + '"]'),
      "visible music",
    );
  const close = () =>
    clickButton('dialog[open] .popHead button[aria-label="Close"]');
  if (who === "review") {
    const t = (await h.takes()).find((x) => x.name !== "example");
    check(t, "saved room take");
    const l = await lib();
    check(
      l.catalog?.private_lists?.length === 1,
      "persistent playlist privacy",
    );
    await click("takes");
    await click("open-" + t.name);
    await until("offline review", (s) => s.review);
    await wait(
      () => document.querySelector(".recordedMaster"),
      "local master fallback",
    );
    await h.visitEntry(0);
    await click("listen");
    const a = await until("review playback", (s) => s.review?.playing);
    await sleep(380);
    const b = await snap();
    check(b.review!.cursor > a.review!.cursor, "playback stalled");
    await click("listen");
    check(
      await live(0, "play").then(
        () => false,
        () => true,
      ),
      "review sent a command",
    );
    check(
      await send("retry", { wav: false }).then(
        () => false,
        () => true,
      ),
      "retry accepted a missing song",
    );
    await click("favorite");
    await wait(
      async () =>
        (await h.takes()).find((x) => x.name === t.name)?.favorite != null,
      "favorite",
    );
    await send("export");
    notes.masterPlayback = true;
    notes.favorite = true;
    notes.missingRetryRefused = true;
    return;
  }
  const i = players.indexOf(who) as Side;
  check(i >= 0, "known test");
  if (i === 3) {
    await click("folders");
    await click("start-folder");
    await wait(
      () => document.querySelector('[data-id="folder-result"]'),
      "tree import",
    );
    await phase("folder");
    await sleep(550);
    close();
  } else await click("import");
  const song = await wait(async () => {
    const l = await lib();
    return l.songs.find(
      (t) =>
        t.title === "Same title" &&
        !l.demos.includes(t.id) &&
        !l.practice?.includes(t.id),
    );
  }, "own song");
  notes.id = song.id;
  if (i === 3) {
    const lists = (await lib()).catalog?.playlists;
    check(
      lists?.length === 1 &&
        lists[0].name === "After hours" &&
        lists[0].ids.join(",") === [song.id, song.id].join(","),
      "M3U8 order or scope",
    );
    notes.playlist = lists[0].ids;
  }
  input(
    document.querySelector<HTMLInputElement>('input[aria-label="Search"]')!,
    song.title,
  );
  await row(song.id);
  if (i === 0) {
    await send("playlist", {
      action: "create",
      name: "Dubplates",
      id: song.id,
    });
    const btn = await wait(
      () =>
        Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            ".playlistItem button[data-source]",
          ),
        ).find((el) => el.innerText.includes("Dubplates")),
      "playlist",
    );
    btn.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        button: 2,
        cancelable: true,
      }),
    );
    await click("private-list");
    await wait(
      async () => (await lib()).catalog?.private_lists?.length,
      "privacy",
    );
  }
  await click("room");
  if (i) {
    await sleep(100);
    const code = await wait(
      () => send<string | null>("qa_code"),
      "invitation",
      30000,
    );
    input(
      document.querySelector<HTMLInputElement>('[data-id="enter-invite"]')!,
      code,
    );
  }
  input(document.querySelector<HTMLInputElement>('[data-id="dj-name"]')!, who);
  await click(i ? "join-room" : "enter-room");
  await until("connected", (s) => s.room?.online && !!s.room.group);
  if (!i) {
    await send("qa_invite");
    // Local room clocks have no public invite button.
    await wait(
      () => document.querySelector('.roomHeading [data-online="true"]'),
      "connected room header",
    );
    close();
  }
  await barrier("joined");
  await until(
    "four DJs",
    (s) => s.room?.group?.people.filter((p) => p.live).length === 4,
  );
  const start = await snap();
  check(
    start.view.board.decks.every((d) => d.id === blank),
    "room inherited a deck",
  );
  if (i === 0) {
    (await row(song.id)).dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true }),
    );
    await sleep(715);
    await send("preview", { id: song.id, reason: "next" });
    const denied = await send("control", {
      change: { side: i, id: song.id, op: "select", marks: song.marks },
    }).then(
      () => false,
      () => true,
    );
    check(denied, "private load bypassed prompt");
    await loadRow(i, song.id);
    await click("keep-private");
    await sleep(160);
    check((await snap()).room?.group?.sent === 0, "private preview transfer");
    notes.privateProtected = true;
    await phase("noLeak");
  }
  await awaitPhase("noLeak");
  if (i === 1) {
    (await row(song.id)).dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true }),
    );
    await sleep(100);
    check((await snap()).room?.group?.sent === 0, "hover started too early");
    await until("debounced hover", (s) => s.room!.group!.sent > 0);
    notes.hover = true;
    await phase("warmed");
  }
  await awaitPhase("warmed");
  const sync = await snap();
  check(!sync.record, "recording started with room membership");
  notes.role = sync.room?.role;
  // The independent sample comparison uses the dry sum of the four files.
  await h.referenceMix(i === 0);
  await barrier("recorders");
  if (i !== 3) {
    await click("record");
    await until("record", (s) => s.record);
  }
  await barrier("rolling");
  if (i === 1) {
    await loadRow(i, song.id);
    await until(
      "guest first",
      (s) => s.view.board.decks[1].length && !s.room?.group?.decks[1]?.waiting,
    );
    await click("cue1");
    await live(i, "fader", 0);
    await send("qa_duplicate");
    await until("first press", (s) => s.view.board.decks[1].playing);
    await sleep(400);
    await live(i, "fader", 0.74);
  }
  const first = await until(
    "guest on air",
    (s) => s.view.board.decks[1].fader > 0.7 && s.view.board.decks[1].playing,
  );
  check(first.view.phones.cue[1] === (i === 1), "remote headphones");
  if (i === 3) {
    await send("qa_cut");
    const back = await until(
      "automatic restore",
      (s) =>
        s.room?.online &&
        s.room.reconnects === 1 &&
        s.view.board.decks[1].playing,
    );
    check(back.view.board.decks[1].starts === 1, "retrigger after reconnect");
    notes.reconnected = back.room?.reconnects;
    const incident = back.room?.group?.interruption;
    check(
      incident &&
        incident.kind === "link" &&
        incident.frame > 0 &&
        !incident.writer_failed &&
        incident.recorded_frames == null,
      "rejoin must retain the link failure without blaming the recorder",
    );
    notes.interruption = incident;
    notes.take = await send("start", { replay: true, wav: true });
    await phase("restored");
  }
  await awaitPhase("restored");
  if (i !== 1) {
    if (i === 2) {
      const old = (await lib()).demos[3];
      const t = (await lib()).songs.find((t) => t.id === old)!;
      await send("control", {
        change: { side: i, op: "select", id: t.id, marks: t.marks },
      });
      await until("old edit selected", (s) => s.view.board.decks[i].id === old);
      notes.old = old;
    }
    await loadRow(i, song.id);
    if (!i) await click("share-once");
    await until("own edit", (s) => s.view.board.decks[i].id === song.id);
    if (i === 2) {
      await wait(
        () =>
          document.querySelector(
            '.overview.loaded[data-preparing][data-loaded-id="' +
              song.id +
              '"]',
          ),
        "seekable waveform before the first block",
      );
      const target = 48000 * 15;
      await live(i, "seek", target);
      const ready = await until(
        "seek target",
        (s) =>
          s.view.board.decks[i].pos === target &&
          !s.room?.group?.decks[i]?.waiting,
      );
      const state = ready.room!.group!.decks[i]!;
      check(
        state.available[0] > 0 &&
          state.available[0] < target &&
          state.available[1] > target,
        "seek priorities",
      );
      notes.prepared = state.available;
      await sleep(200);
      check(!(await snap()).view.board.decks[i].playing, "auto-started");
    }
    await until(
      "all prepared",
      (s) => s.view.board.decks[i].length && !s.room?.group?.decks[i]?.waiting,
    );
    await live(i, "fader", 0.45);
    await click("play" + i);
  }
  await until("all playing", (s) =>
    s.view.board.decks.slice(0, 4).every((d) => d.playing),
  );
  await barrier("playing");
  if (i === 1) {
    await live(i, "low", 0);
    await send("qa_stall");
  }
  if (!i) {
    await click("room");
    await wait(() => document.querySelector(".sharingTrack"), "room activity");
    const dialog = document.querySelector("dialog")!;
    check(dialog.scrollWidth <= dialog.clientWidth + 1, "activity overflow");
    notes.roomVisible = true;
    await phase("picture");
    await sleep(1600);
    close();
    const target = sync.room!.group!.people.find(
      (p) => p.name === "four",
    )!.role;
    const sendDeck = async (capture = false) => {
      await click("pass-0");
      await wait(
        () => document.querySelector(".handoffMenu:popover-open"),
        "handoff menu",
      );
      const menu = document.querySelector(".handoffMenu:popover-open")!;
      const rect = menu.getBoundingClientRect();
      check(
        rect.width > 100 &&
          rect.left >= 0 &&
          rect.top >= 0 &&
          rect.right <= innerWidth + 1 &&
          rect.bottom <= innerHeight + 1 &&
          menu.scrollWidth <= menu.clientWidth + 1,
        "Pass deck clipping",
      );
      if (capture) {
        await phase("passMenu");
        await awaitPhase("seen-passMenu");
      }
      await click("pass-0-" + target);
      const open = await until(
        "waiting for named DJ",
        (s) => s.view.board.decks[0].recipient === target,
      );
      // The recipient can answer between polls on the sender. Check
      // both views of this exact offer before allowing the response.
      await phase("offered-" + open.view.board.decks[0].pass_id);
    };
    await sendDeck(true);
    const rejected = await until(
      "declined",
      (s) => !s.view.board.decks[0].offered,
    );
    check(
      rejected.view.board.decks[0].owner === sync.room!.role &&
        rejected.view.board.decks[0].playing,
      "decline changed deck",
    );
    await sendDeck();
  }
  if (i === 3) {
    const previous = await until(
      "pass",
      (s) => s.view.board.decks[0].recipient === s.room!.role,
    );
    const locked = !mayUse(previous.view.board.decks[0], previous);
    await wait(
      () =>
        document.querySelector('[data-id="accept-0"]:enabled') &&
        document.querySelector('[data-id="cue0"]:enabled') &&
        !!document.querySelector('[data-id="deck-lock-0"]') === locked &&
        document.querySelector(
          '[data-id="play0"]' + (locked ? ":disabled" : ":enabled"),
        ),
      "deck access and private cue during handoff",
    );
    await phase("passChoice");
    await awaitPhase("seen-passChoice");
    await awaitPhase("offered-" + previous.view.board.decks[0].pass_id);
    await click("decline-0");
    const current = await until(
      "next invitation",
      (s) =>
        s.view.board.decks[0].recipient === s.room!.role &&
        s.view.board.decks[0].pass_id !== previous.view.board.decks[0].pass_id,
    );
    await awaitPhase("offered-" + current.view.board.decks[0].pass_id);
    await click("accept-0");
  }
  const transfer = await until(
    "transfer",
    (s) =>
      s.view.board.decks[0].owner ===
      sync.room!.group!.people.find((p) => p.name === "four")!.role,
  );
  check(
    transfer.view.board.decks.slice(0, 4).every((d) => d.starts === 1),
    "double start",
  );
  if (i === 3) {
    await wait(
      () =>
        !document.querySelector('[data-id="deck-lock-0"]') &&
        document.querySelector('[data-id="play0"]:enabled'),
      "deck controls available after acceptance",
    );
    await live(0, "low", 0);
  }
  await until("handed deck", (s) => s.view.board.decks[0].low === 0);
  await sleep(650);
  const end = await checkGroupStop(h, i, barrier);
  notes.starts = end.view.board.decks.slice(0, 4).map((d) => d.starts);
  notes.edits = end.view.board.decks.slice(0, 4).map((d) => d.id);
  notes.misses = end.room!.group!.misses;
  notes.gaps = end.room!.group!.gaps;
  notes.waits = end.room!.group!.waits;
  notes.duringPlay = end.room!.group!.during_play;
  notes.late = end.late;
  notes.sent = end.room!.group!.sent;
  notes.received = end.room!.group!.received;
  await barrier("stopping");
  await click("capture");
  await until("take closed", (s) => !s.record);
  notes.take = (await h.takes()).find((t) => t.name !== "example")?.name;
  check(notes.take, "saved take");
  await barrier("closed");
  if (i === 0) {
    await click("room");
    await click("leave-room");
    await click("leave-room");
    await until("practice", (s) => s.room?.role === "solo");
    await phase("left");
  } else {
    await awaitPhase("left");
    const before = await until(
      "three remain",
      (s) => s.room?.group?.people.length === 3,
    );
    await sleep(350);
    check((await snap()).view.at > before.view.at, "clock stopped");
    notes.independentClock = true;
    await phase("checked-" + who);
    await Promise.all(players.slice(1).map((p) => awaitPhase("checked-" + p)));
  }
}
