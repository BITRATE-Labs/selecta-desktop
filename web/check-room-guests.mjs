// Exercise the other guests, including changes to who can listen and play.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { collector, controls } from "./cdp.mjs";

export async function checkGuests(scenario, { origin, bStart, GUEST, SECOND }) {
  const { step, check, waitFor, results, run } = scenario;
  const { D, d, L, other, sees, snapshot, online, room, deck } = scenario.pages;
  const { say, ask, hostLine, hostLog, events, people } = scenario.desktop;
  const {
    control,
    press,
    loadB,
    playB,
    play,
    joinByLink,
    listen,
    live,
    addFile,
  } = scenario.actions;
  const { RATE, BEAT, idB, idJ } = scenario.tracks;
  let T;
  await step("talk", async () => {
    T = await other.open();
    await joinByLink(T, SECOND);
    const enter = async (p) => {
      const c = controls(p);
      await c.click("[data-id=voice-join]");
      await waitFor("voice setup", () => sees(p, "[data-id=voice-both]"));
      await c.click("[data-id=voice-both]");
      await waitFor("headphones", () =>
        p.evaluate(`(() => {
          const list = document.querySelector("[data-id=voice-output]");
          const pick = [...list?.options ?? []].findLast((o) => o.value);
          if (!pick) return false;
          list.value = pick.value;
          list.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        })()`),
      );
      await waitFor("ready", () => sees(p, "[data-id=voice-confirm]:enabled"));
      await p.shot("voice-setup");
      await c.click("[data-id=voice-confirm]");
      await waitFor("in voice chat", () => sees(p, "[data-id=voice-talk]"));
    };
    await enter(D);
    await enter(T);
    await controls(T).click("[data-id=room]");
    const speaking = async () =>
      sees(T, `[data-voice="${room(await snapshot()).role}"][data-speaking]`);
    await delay(3000);
    check(!(await speaking()), "heard before Talk was pressed");
    const [x, y] = await D.evaluate(`(() => {
      const r = document.querySelector("[data-id=voice-talk]").getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    })()`);
    const mouse = (type) =>
      D.call("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons: type === "mousePressed" ? 1 : 0,
        clickCount: 1,
        pointerType: "mouse",
      });
    await mouse("mousePressed");
    try {
      await waitFor("the second guest hears the first", speaking, 40000);
      await D.shot("talking");
      // Exercise the on-air board change while the WebRTC mic is open.
      // This page has no audience input, so the clock also closes the silent
      // mic by itself after two seconds.
      const me = room(await snapshot()).role;
      const refused = await press(D, 0, "mic", 2, false);
      check(!refused, "room mic refused: " + refused);
      await d.until("on air", (s) => s.view.board.mic?.who === me, 5000);
      await waitFor(
        "the other DJ sees the chat mic pause",
        () => sees(T, `[data-voice="${me}"][data-muted]`),
        4000,
      );
      check(!(await speaking()), "the other DJ still hears voice chat on air");
      await press(D, 0, "mic", 0, false);
      await d.until("off air", (s) => !s.view.board.mic, 5000);
      await waitFor("the held Talk button resumes", speaking, 8000);
    } finally {
      await T.shot("second-guest");
      await mouse("mouseReleased");
    }
    await waitFor("quiet after Talk", async () => {
      if (await speaking()) return false;
      await delay(2500);
      return !(await speaking());
    });
    await d.click("[data-id=voice-options]");
    await d.click("[data-id=voice-leave]");
  });

  await step("code", async () => {
    await playB();
    if (!(await people()).includes(SECOND)) {
      T ??= await other.open();
      await joinByLink(T, SECOND);
    }
    await live(L);
    const old = await ask("invite");
    const drops = room(await snapshot()).reconnects;
    // Miss the change itself, then return during the room's reconnect window.
    await L.evaluate("selectaDrop(); true");
    await waitFor("the listener disconnected", () =>
      L.evaluate('document.querySelector(".state")?.textContent !== "Live"'),
    );
    await say("remove " + SECOND);
    const next = await waitFor("a new code", async () => {
      const code = await ask("invite");
      return code !== old && code;
    });
    await d.until(
      "the guest has the new code",
      (s) => room(s).online && room(s).invite === next,
    );
    await live(L);
    // A second drop needs the new code, even after the old one has expired.
    await delay(4500);
    await L.evaluate("selectaDrop(); true");
    await waitFor("the listener disconnected again", () =>
      L.evaluate('document.querySelector(".state")?.textContent !== "Live"'),
    );
    await live(L);
    await L.shot("listener-after-code-change");
    await waitFor("the second guest is told", () =>
      T.evaluate(`/removed/i.test(document.body.innerText)`),
    );
    await T.shot("removed");
    await other.closeTab(T);
    return { reconnects: room(await snapshot()).reconnects - drops };
  });

  await step("drop", async () => {
    await playB();
    const { rev } = deck(await online(D), 1);
    const from = events.length;
    await D.evaluate("selectaRoomDrop(); true");
    await d.until("offline", (s) => !room(s).online);
    // A load and a play pressed while offline are refused, never queued.
    const refused = [
      await control(D, { side: 2, op: "select", id: idB }),
      await control(D, { side: 1, op: "pause", id: idB, rev }),
    ];
    check(refused.every(Boolean), "accepted while offline: " + refused);
    await d.until("back in", (s) => room(s).online && deck(s, 1).playing);
    await delay(3000);
    const got = events.slice(from).filter((e) => /select|pause/.test(e.op));
    check(!got.length, "reached the room: " + JSON.stringify(got));
  });

  await step("handoff", async () => {
    await playB();
    const before = room(await snapshot());
    // A desktop DJ first downloads what the room has played.
    await say("friend", 330000);
    const tries = [];
    for (let i = 0; i < 4 && !tries.at(-1)?.startsWith("done"); i++) {
      if (/sharing the track/.test(tries.at(-1))) await loadB();
      if (i) await delay(3000);
      await playB();
      const answer = hostLine(/^HANDOFF /, 90000).catch(() => "HANDOFF none");
      await say("handoff", 90000).catch(() => {});
      tries.push((await answer).slice(8));
    }
    check(tries.at(-1).startsWith("done"), "no handoff: " + tries.join(" | "));
    const s = await d.until(
      "in with the next clock",
      (s) =>
        room(s).online &&
        deck(s, 1).playing &&
        room(s).group.timing.leader !== before.group.timing.leader,
    );
    check(room(s).role === before.role, "the guest came back as someone else");
    await D.shot("after-handoff");
    return { tries, reconnects: room(s).reconnects - before.reconnects };
  });

  await step("ask", async () => {
    const P = await other.open();
    const p = controls(P);
    // Something plays while the page switches.
    await playB();
    await listen(
      P,
      collector +
        `; window.quiet = []; window.selectaQuiet = (t) => quiet.push(t); true`,
    );
    await p.click("[data-id=request-play]");
    await waitFor("the name field", () => sees(P, "dialog.nameGate[open]"));
    await p.click(".welcomeName");
    await P.call("Input.insertText", { text: "Promoted" });
    await p.click("dialog.nameGate button[type=submit]");
    await hostLine(/^REQUEST Promoted$/, 30000, 0);
    await P.shot("asked");
    const t = Date.now();
    await say("accept");
    await waitFor(
      "the desk",
      () =>
        P.evaluate(
          `typeof selectaRead === "function" && !!document.querySelector("#root [data-id=room]")`,
        ),
      60000,
    );
    const desk = Date.now() - t;
    await delay(4000);
    const quiet = (await P.evaluate("quiet")).filter((q) => q > t - 5000);
    const sound = (await P.evaluate("selectaSounds")).find((x) => x.on)?.at;
    check(sound, "no sound within 4 s of the desk");
    const s = await p.read("snapshot");
    const me = room(s).group.people.find((x) => x.role === room(s).role);
    check(me?.access === "member", "promoted as " + me?.access);
    await addFile(P);
    const refused = await control(P, { side: 2, op: "select", id: idB });
    check(!refused, "select refused: " + refused);
    await p.until(
      "C ready",
      (s) => deck(s, 2).length > 0 && !room(s).group.decks[2]?.waiting,
      60000,
    );
    await play(P, 2);
    check(
      events.some((e) => e.side === 2 && e.op === "play"),
      "the host doesn't hear C",
    );
    await P.shot("the-same-page-plays-deck-C");
    await other.closeTab(P);
    return {
      accept_to_desk_ms: desk,
      audio_gap_ms: quiet.length ? Math.round(sound - quiet.at(-1)) : null,
    };
  });

  await step("leave", async () => {
    const from = events.length;
    await d.click("[data-id=room]");
    await d.click("[data-id=leave-room]");
    await D.shot("leave");
    // With a deck playing it asks once.
    if (await sees(D, "[data-id=stay-room]"))
      await d.click("[data-id=leave-room]");
    await d.until("out of the room", (s) => !room(s)?.group);
    await waitFor(
      "the host sees the guest go",
      async () => !(await people()).includes(GUEST),
    );
    check(
      !events.slice(from).some((e) => e.side === 0 && e.op === "pause"),
      "deck A stopped",
    );
    await D.shot("left");
  });

  // Each deck sounds on one side only, so the host's master has their beats
  // apart. Key lock leaves a faint echo before A's, well under 0.1.
  await step("beats", async () => {
    await say("save " + join(run, "host-take"), 120000);
    const { start } = JSON.parse(
      readFileSync(join(run, "host-take.json"), "utf8"),
    );
    const pcm = new Float32Array(
      readFileSync(join(run, "host-take.f32")).buffer.slice(0),
    );
    const onsets = (side) => {
      const out = [];
      for (let f = 0; f < pcm.length / 2; f++)
        if (
          Math.abs(pcm[2 * f + side]) > 0.1 &&
          f + start - (out.at(-1) ?? -BEAT) > BEAT / 2
        )
          out.push(f + start);
      return out;
    };
    const a = onsets(0);
    const b = onsets(1);
    const drop = results.double;
    const off = b
      .filter((f) => f >= bStart && f < (drop?.from ?? Infinity) - RATE * 2)
      .map((f) => {
        let best = Infinity;
        for (const g of a) if (Math.abs(g - f) < Math.abs(best)) best = f - g;
        return (best * 1000) / RATE;
      })
      .sort((x, y) => x - y);
    const median = off[off.length >> 1];
    check(Math.abs(median) < 10, `B is ${median} ms off A's beat`);
    const beats = { beats: off.length, median_ms: median };
    if (!drop) return beats;
    // B is heard from the drop at bar 32 to bar 40, and from 44 to 48.
    const heard = b
      .map((f) => (f - drop.from) / drop.bar)
      .filter((n) => n >= 0 && n < 50);
    check(
      Math.abs(heard[0] - 32) < 0.001,
      "B's first beat missed the drop: bar " + heard[0],
    );
    const closed = heard.filter((n) => n > 40.01 && n < 43.99);
    check(!closed.length, "B heard while closed: bars " + closed);
    return beats;
  });

  await step("joins", async () => {
    // Passing the clock takes the room off the list. Have the owner list it
    // again before a listener looks for it.
    await say("list");
    // Decks 2 to 4 are free again.
    for (const side of [1, 2, 3]) await say(`clear ${side}`, 30000);
    // A named listener on the desk, with one track of their own.
    const listener = async (name, tryColors = false) => {
      const P = await other.open();
      const p = controls(P);
      await p.size(1440, 900);
      await P.call("Page.navigate", { url: origin + "/app.html" });
      await waitFor("start", () =>
        P.evaluate("!!document.querySelector('[data-id=practice-start]')"),
      );
      await P.evaluate(
        `localStorage.setItem("selecta-room-name", ${JSON.stringify(name)}); true`,
      );
      await p.click("[data-id=practice-start]");
      await waitFor("decks", () =>
        P.evaluate("!!document.querySelector('.deck')"),
      );
      await addFile(P, "Joins.wav", idJ);
      const track = `[data-track="${idJ}"]`;
      await waitFor("track B listed", () =>
        P.evaluate(`!!document.querySelector('${track}')`),
      );
      const invite = await waitFor(
        "public listing",
        async () =>
          (await p.read("public_rooms")).find((r) =>
            r.invite.startsWith("listen/"),
          )?.invite,
      );
      // A busy computer can miss the room's answer. Press again, as a DJ would.
      for (let n = 1; ; n++)
        try {
          await p.read("join", {
            invite,
            name,
            attempt: Date.now(),
            profile: null,
          });
          break;
        } catch (e) {
          if (n === 3) throw e;
        }
      const access = (s) =>
        room(s)?.group?.people.find((x) => x.role === room(s).role)?.access;
      const live = (s) =>
        room(s)?.online &&
        room(s).group?.people.some((x) => x.role === room(s).role && x.live);
      await p.until(
        "listening",
        (s) => live(s) && access(s) === "listener",
        30000,
      );
      if (tryColors) {
        const tone = () => P.evaluate("document.documentElement.dataset.theme");
        await waitFor("theme offer", () => sees(P, "[data-id=theme-room]"));
        check(await sees(P, ".listenPage"), "Expected the compact listener");
        check((await tone()) === "dark", "Room theme applied before consent");
        await p.click("[data-id=theme-room]");
        await waitFor(
          "listener preview",
          async () => (await tone()) === "light",
        );
        await P.shot("listener-theme");
        await p.click("[data-id=theme-keep]");
      }
      if (
        await P.evaluate(
          "!!document.querySelector('[data-id=track-details][aria-expanded=false]')",
        )
      )
        await p.click("[data-id=track-details]");
      if (await P.evaluate("!!document.querySelector('[data-id=dj-view]')"))
        await p.click("[data-id=dj-view]");
      await waitFor("deck view", () =>
        P.evaluate(`!!document.querySelector('${track}')`),
      );
      if (tryColors) {
        await waitFor("accepted colors on the decks", () =>
          P.evaluate(
            `getComputedStyle(document.querySelector('main')).getPropertyValue('--a').trim()==='#4d34cb'`,
          ),
        );
        check(!(await sees(P, "[data-id=theme-room]")), "Theme offered twice");
        await say("theme off");
        await waitFor("my colors after withdrawal", () =>
          P.evaluate("document.documentElement.dataset.theme==='dark'"),
        );
      }
      const popup = () =>
        P.evaluate(
          `[...document.querySelectorAll("dialog[open]")].map((d) => d.innerText.replace(/\\s+/g, " ").trim()).join(" | ")`,
        );
      const says = (text) =>
        waitFor(`the popup says "${text}"`, async () => {
          const shown = await popup();
          return (
            shown.startsWith("Join as DJ?") && shown.includes(text) && shown
          );
        });
      const twice = () =>
        P.evaluate(
          `document.querySelector('${track}').dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); true`,
        );
      const drop = (selector) =>
        P.evaluate(`(() => {
          const data = new DataTransfer(), row = document.querySelector('${track}');
          const send = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
          send(row, "dragstart");
          const deck = document.querySelector(${JSON.stringify(selector)});
          const taken = !send(deck, "dragover");
          send(deck, "drop"); send(row, "dragend");
          return taken;
        })()`);
      return { P, p, access, says, popup, twice, drop };
    };
    const shut = async (who) => {
      await who.p.click("[data-id=join-cancel]");
      check(!(await who.popup()), "the popup stayed open");
    };
    // A busy computer can drop out of the room for a moment: ask until heard.
    const ask = async (who, name) => {
      const from = hostLog.length;
      await waitFor(
        name + " asks",
        async () => {
          if (hostLog.slice(from).includes("REQUEST " + name)) return true;
          await who.P.evaluate(
            `document.querySelector("[data-id=join-dj]")?.click(); true`,
          );
          await delay(1000);
        },
        90000,
      );
      await who.says("Waiting for the host");
    };
    const loaded = (who, side) =>
      who.p.until(
        "the track on deck " + (side + 1),
        (s) => deck(s, side).id === idJ && deck(s, side).length > 0,
        60000,
      );
    const empty = (s) => ({
      free: s.view.board.decks.findIndex((x) => /^0+$/.test(x.id)),
    });

    // Requests off: every way in says so, once.
    await say("requests off");
    await say("theme on");
    const first = await listener("Listener one", true);
    await first.p.until(
      "requests off",
      (s) => !room(s).group.settings.requests,
    );
    const { free } = empty(await first.p.read("snapshot"));
    check(free === 1, "the first DJ still has deck B");
    const ways = {
      "double click": first.twice,
      "deck number": async () => {
        await first.p.click(`[data-track="${idJ}"]`);
        await first.p.key(String(free + 1));
      },
      "drag onto a deck": async () =>
        check(await first.drop(`[data-point=deck${free}]`), "drop refused"),
      "load button": () => first.p.click(`[data-point=deck${free}] .emptyLoad`),
      search: async () => {
        await first.p.read("snapshot");
        await first.P.call("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: "k",
          code: "KeyK",
          modifiers: 2,
          windowsVirtualKeyCode: 75,
        });
        await delay(300);
        await first.P.call("Input.insertText", { text: "Joins" });
        await delay(600);
        await first.P.call("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
        });
      },
    };
    for (const [way, go] of Object.entries(ways)) {
      await go();
      const text = await first.says("This room doesn’t take requests");
      check(
        text.includes("Joins") &&
          !text.includes("|") &&
          !/Ask|Join and/.test(text),
        way + ": " + text,
      );
      if (way === "double click") await first.P.shot("joins-1-requests-off");
      await shut(first);
    }
    // Knobs and faders never open it.
    for (const op of ["fader", "high", "cross"])
      await control(first.P, { side: free, op, value: 0.3 });
    await delay(1000);
    check(!(await first.popup()), "a knob opened the popup");

    // The host decides, and declines.
    await say("requests on");
    await first.p.until("requests on", (s) => room(s).group.settings.requests);
    await first.twice();
    await first.says("Ask to play");
    await first.P.shot("joins-2-ask");
    await ask(first, "Listener one");
    await first.P.shot("joins-3-waiting");
    await say("decline");
    check(
      !/Ask|Join and/.test(await first.says("The host said not now")),
      "asked again after a decline",
    );
    await first.P.shot("joins-4-declined");
    await shut(first);
    await other.closeTab(first.P);

    // Closed while waiting: a DJ, and nothing loads.
    const second = await listener("Listener two");
    await second.twice();
    await second.says("Ask to play");
    await ask(second, "Listener two");
    await shut(second);
    await say("accept");
    await second.p.until("a DJ", (s) => second.access(s) === "member");
    await delay(2000);
    const after = await second.p.read("snapshot");
    check(
      !after.view.board.decks.some((x) => x.id === idJ) &&
        !(await second.popup()),
      "a dropped action was carried out",
    );
    await other.closeTab(second.P);

    // Accepted while waiting: it loads by itself.
    const third = await listener("Listener three");
    await third.twice();
    await third.says("Ask to play");
    await ask(third, "Listener three");
    let t = Date.now();
    await say("accept");
    await loaded(third, free);
    const accepted = Date.now() - t;
    check(!(await third.popup()), "the popup stayed after the load");
    await third.P.shot("joins-5-loaded-after-accept");

    // A sampler pad beside an empty deck: a room where every DJ only controls
    // their own decks plays it for a DJ with a deck.
    await say("open off");
    await third.p.read("sample_open", { id: idJ });
    await third.p.read("sample_edit", {
      room: true,
      index: 0,
      previous: null,
      cut: { source: idJ, start: 0, end: 10 * RATE },
      name: "Long",
    });
    const sampled = (who) =>
      who.p.until(
        "the room's sample",
        (s) => room(s).group.samples?.some((x) => x.ready),
        60000,
      );
    await sampled(third);
    const sampling = await listener("Listener six");
    await sampled(sampling);
    await sampling.p.click(`[data-id=mode-${free + 2}-sampler]`);
    await sampling.p.click(`[data-id=pad-${free + 2}-0]`);
    await sampling.says("Ask to play");
    await ask(sampling, "Listener six");
    await say("accept");
    await sampling.p.until(
      "the sample plays",
      (s) =>
        s.view.board.sampler?.mask & 1 &&
        deck(s, free + 2).owner === room(s).role,
    );
    await other.closeTab(sampling.P);

    // Anyone may join: one press.
    await say("auto on");
    await say("open on");
    // A listener can see the library before the deck is playable. Wait for
    // the enabled transport on each new tab, then try one real press.
    const joinFromPlay = async (who) => {
      const play = `[data-id=play${free}]`;
      await who.p.until(
        "open room",
        (s) =>
          room(s).group.settings.auto_approve &&
          room(s).group.settings.open_control &&
          deck(s, free).length > 0,
        60000,
      );
      await waitFor("listener can press Play", () =>
        sees(who.P, play + ":enabled"),
      );
      await who.p.click(play);
      await who.says("Join and play");
    };
    const fourth = await listener("Listener four");
    await joinFromPlay(fourth);
    await fourth.P.shot("joins-6-join-and-play");
    await shut(fourth);
    await fourth.drop(`[data-point=deck${free + 1}]`);
    await fourth.says("Join and load");
    await fourth.P.shot("joins-7-join-and-load");
    t = Date.now();
    await fourth.p.click("[data-id=join-dj]");
    await loaded(fourth, free + 1);
    const joined = Date.now() - t;
    await fourth.P.shot("joins-8-loaded-after-join");
    await other.closeTab(fourth.P);

    const fifth = await listener("Listener five");
    await joinFromPlay(fifth);
    await fifth.p.click("[data-id=join-dj]");
    await fifth.p.until("it plays", (s) => deck(s, free).playing);
    await other.closeTab(fifth.P);
    await other.closeTab(third.P);
    await say("auto off");
    await say("open off");
    return { accept_to_loaded_ms: accepted, join_to_loaded_ms: joined };
  });
}
