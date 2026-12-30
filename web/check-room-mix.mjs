// Compare the browser DJ's audio, controls and waveform with the playing host.
import { createHash } from "node:crypto";
import { openAsBlob, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { playReport } from "./check-room-timing.mjs";
import { checkSeek } from "./check-seek.mjs";
import { run as work } from "./src/decode-worker.ts";

export async function checkMix(scenario, { minutes, site, music }) {
  const { step, check, waitFor, results, run } = scenario;
  const { D, d, L, sees, snapshot, online, room, deck } = scenario.pages;
  const { say, ask, events } = scenario.desktop;
  const { control, press, loadB, playB } = scenario.actions;
  const { RATE, BEAT, BAR, idA, idB, sharedId } = scenario.tracks;
  await step("wave", async () => {
    const wasm = new WebAssembly.Module(
      readFileSync(join(site, "listener.wasm")),
    );
    const name = "Room A 174.wav";
    const file = await openAsBlob(join(music, name));
    const { info } = await work(wasm, { kind: "scan", file, name });
    const row = JSON.stringify(info);
    const { wave } = await work(wasm, { kind: "decode", file, row });
    const look = () =>
      D.evaluate(`selectaRead("waveform", { id: ${JSON.stringify(idA)} }).then(
        async (b) => ({ bytes: b.byteLength, sha: [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("") }))`);
    const first = await look();
    await D.shot("wave-arriving");
    // The sockets drop on the way. What is here stays, the rest follows.
    await D.evaluate("selectaRoomDrop(); true");
    const began = Date.now();
    await waitFor(
      "the whole track",
      async () => (await look()).bytes === wave.length,
      400000,
    );
    check(
      (await look()).sha === createHash("sha256").update(wave).digest("hex"),
      "the picture differs from the file's",
    );
    await delay(1500);
    await D.shot("wave-arrived");
    return {
      arriving_at_first: first.bytes === wave.length + 1,
      arrived_ms: Date.now() - began,
    };
  });

  await step("shared", async () => {
    check(
      !(await d.read("library")).songs.some((t) => t.id === sharedId),
      "shared track already local",
    );
    const list = '[data-source^="room:"]';
    await waitFor("host playlist", () => sees(D, list));
    await d.click(list);
    const row = `[data-room-source] [data-track="${sharedId}"]`;
    await waitFor("shared track", () => sees(D, row));
    await d.click(row, "right");
    await waitFor("load action", () => sees(D, '[data-load="2"]:enabled'));
    await D.shot("shared-crate");
    await d.click('[data-load="2"]');
    await d.until(
      "shared deck ready",
      (s) =>
        deck(s, 2).id === sharedId &&
        deck(s, 2).length > 0 &&
        !room(s).group.decks[2]?.waiting,
      45000,
    );
    await D.shot("shared-load");
    const state = await snapshot();
    const { length } = deck(state, 2);
    const seekMs = await checkSeek(D, 2, length);
    const afterHoverMs = await checkSeek(D, 2, length, 600);
    const warmSeekMs = await checkSeek(D, 2, length);
    const before = room(await snapshot()).reconnects;
    await D.evaluate("selectaRoomDrop(); true");
    await d.until(
      "reconnected DJ",
      (s) => room(s).online && room(s).reconnects > before,
      30000,
    );
    await waitFor("shared row restored after reconnect", () => sees(D, row));
    await say("set 2 unload 0");
    return {
      loaded: true,
      restored: true,
      leadMs: room(state).lead_ms,
      seekMs,
      warmSeekMs,
      afterHoverMs,
    };
  });

  await step("play", async () => {
    const start = room(await snapshot());
    const reportsBefore = await D.evaluate("selectaLoad.length");
    const began = performance.now();
    await delay(minutes * 60000);
    const g = room(await snapshot());
    const elapsed = Math.round(performance.now() - began);
    const load = await D.evaluate("selectaLoad");
    await D.shot("after-the-set");
    return {
      ...playReport(start, g, reportsBefore, load, elapsed),
      output_latency_ms: await D.evaluate(
        "selectaContext.outputLatency * 1000",
      ),
    };
  });

  await step("double", async () => {
    await press(D, 1, "pause", 0, false);
    await d.until("B stopped", (s) => !deck(s, 1).playing);
    const at = Date.now();
    const [frame, pos, speed] = (await ask("frame")).split(" ").map(Number);
    const asked = (at + Date.now()) / 2;
    const now = () => frame + ((Date.now() - asked) * RATE) / 1000;
    // Bar 0 of the double: a whole bar of A's at least 6 bars ahead.
    const n0 = Math.ceil(pos / BAR) + 6;
    const bar = (n) => frame + ((n0 + n) * BAR - pos) / speed;
    const before = async (n) => {
      // The beat before the bar, give or take: the press snaps to the bar.
      const wait = ((bar(n) - (0.8 * BEAT) / speed - now()) * 1000) / RATE;
      check(wait > 0, "late for bar " + n);
      await delay(wait);
    };
    const from = events.length;
    await press(D, 1, "fader", 0, false);
    await d.until("fader down", (s) => deck(s, 1).fader === 0);
    await loadB();
    await press(D, 1, "low", 0, false);
    if (!deck(await snapshot(), 1).sync) await press(D, 1, "sync", 1, false);
    await d.until(
      "B cued with its bass out",
      (s) => deck(s, 1).sync && deck(s, 1).low === 0 && deck(s, 1).fader === 0,
    );
    // The deck's edit is known by now, as it is to its buttons.
    const { rev: cued } = deck(await online(D), 1);
    const tap = (op, value) =>
      control(D, { side: 1, op, value, id: idB, rev: cued, next_beat: true });
    await before(16);
    await tap("play", 0);
    await before(32);
    await Promise.all([say("tap 0 low 0"), tap("fader", 1), tap("low", 1)]);
    await before(40);
    await tap("fader", 0);
    await before(44);
    await tap("fader", 1);
    await before(48);
    await Promise.all([say("tap 0 low 1"), tap("pause", 0)]);
    await delay(2000);
    const got = events.slice(from).filter((e) => e.who !== "system");
    const rows = [
      [16, 1, "play"],
      [32, 0, "low"],
      [32, 1, "fader"],
      [32, 1, "low"],
      [40, 1, "fader"],
      [44, 1, "fader"],
      [48, 0, "low"],
      [48, 1, "pause"],
    ].map(([n, side, op]) => {
      const e = got.find(
        (x) =>
          x.side === side && x.op === op && Math.abs(x.at - bar(n)) < BAR / 2,
      );
      return { bar: n, side, op, off: e && e.at - Math.round(bar(n)) };
    });
    results.double = { from: bar(0), bar: BAR / speed };
    check(
      rows.every((r) => Math.abs(r.off) <= 1),
      "a move missed its bar: " + JSON.stringify(rows),
    );
    return { rows };
  });

  await step("scratch", async () => {
    await playB();
    const from = events.length;
    const wave = `[data-point="detail1"], [data-point="wave1"]`;
    const [x, y] = await D.evaluate(`(() => {
      const r = document.querySelector('${wave}').getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    })()`);
    const mouse = (type, dx) =>
      D.call("Input.dispatchMouseEvent", {
        type,
        x: x + dx,
        y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
        pointerType: "mouse",
      });
    await mouse("mousePressed", 0);
    for (let i = 1; i <= 60; i++) {
      await mouse("mouseMoved", 90 * Math.sin(i / 5));
      if (i === 30) await D.shot("scratch");
      await delay(16);
    }
    await mouse("mouseReleased", 0);
    await d.until(
      "B plays on",
      (s) => deck(s, 1).playing && !deck(s, 1).jog?.scratch,
    );
    const moves = () => events.slice(from).filter((e) => e.side === 1);
    await waitFor("the end of the scratch", () =>
      moves().some((e) => e.op === "end_scrub"),
    );
    const speeds = moves()
      .filter((e) => e.op === "scrub")
      .map((e) => e.value);
    check(
      Math.min(...speeds) < -0.5 && Math.max(...speeds) > 1,
      "the host heard no scratch: " + speeds.slice(0, 20),
    );
    return { moves: speeds.length, slowest: Math.min(...speeds) };
  });

  await step("mix", async () => {
    // How far each second is off the host's, in shares of its loudest 10 ms.
    const against = (host, mine) =>
      mine.flatMap((p) => {
        const h = host.find((h) => h.window === p.window);
        const top = Math.max(...(h?.envelope ?? [0]));
        if (top < 1e-3) return [];
        const off = p.envelope.map((v, i) => Math.abs(v - h.envelope[i]) / top);
        return [[p.window, Math.max(...off)]];
      });
    const mine = [];
    const file = join(run, "host-proofs.json");
    // The room's exact mix comes once the page has the tracks. Then it stays.
    results.mix = await waitFor(
      "the guest has the room's exact mix",
      async () => {
        await delay(5000);
        mine.push(...(await D.evaluate("selectaProofs()")));
        await say("proofs " + file);
        const host = JSON.parse(readFileSync(file, "utf8"));
        const guest = against(host, mine);
        results.mix = { guest };
        writeFileSync(join(run, "result.json"), JSON.stringify(results));
        const exact = guest.slice(-10).every(([, off]) => off < 1e-5);
        return (
          guest.length > 10 &&
          exact && {
            guest,
            listener: against(host, await L.evaluate("collected")),
          }
        );
      },
      240000,
    );
    // A listener's stays close: key lock counts its steps from the join.
    const off = results.mix.listener.map((r) => r[1]).sort((x, y) => x - y);
    const median = off[off.length >> 1];
    check(
      off.length > 10 && median < 0.05,
      `the listener is ${median} off in ${off.length} seconds`,
    );
    const first = results.mix.guest.find((r) => r[1] < 1e-5)[0];
    return {
      guest_exact_after_s: first - results.mix.guest[0][0],
      guest_off_at_most: Math.max(
        ...results.mix.guest.slice(-10).map((r) => r[1]),
      ),
      listener_median_off: median,
    };
  });
}
