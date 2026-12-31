// Follow the real listing in a fresh, signed-out browser. The page clears the
// invitation fragment on boot, so observe the entry URL before scripts run.
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, controls } from "./cdp.mjs";

function observeWelcome() {
  const watch = (window.watchCheck = {
    entry: location.pathname + location.hash,
    dialogs: new Set(),
    prompts: [],
  });
  new MutationObserver(() => {
    for (const dialog of document.querySelectorAll("dialog[open]"))
      watch.dialogs.add(dialog);
  }).observe(document, {
    childList: true,
    attributeFilter: ["open"],
    subtree: true,
  });

  // A listener should never be asked to set up DJ hardware.
  for (const [device, method] of [
    [navigator.mediaDevices, "getUserMedia"],
    [navigator.mediaDevices, "getDisplayMedia"],
    [navigator, "requestMIDIAccess"],
  ]) {
    if (device?.[method])
      device[method] = async () => {
        watch.prompts.push(method);
        throw Error("Unexpected permission request");
      };
  }
}

export async function checkWatch({
  origin,
  run,
  check,
  waitFor,
  hostLog,
  say,
  other,
}) {
  const page = other.page;
  await page.call("Page.navigate", { url: origin + "/" });
  const link = await waitFor("the public decks link", () =>
    page.evaluate(
      `document.querySelector('li[data-room="Room check"] a[aria-label^="Open decks"]')?.href`,
    ),
  );
  const code = new URL(link).pathname.slice(1);
  check(
    /^[A-Z0-9]{6}$/.test(code) && link === origin + "/" + code,
    "Expected a six-character public path with no other credentials",
  );
  const ready = {};
  const self = (s) =>
    s.room?.group?.people.find((person) => person.role === s.room.role);
  const listening = (s) =>
    s.room?.online &&
    self(s)?.access === "listener" &&
    s.view.board.decks[0].playing;

  async function checkRadio({ name, p, c, sees, requests, markReady }, radio) {
    const room = ".room";
    await waitFor("the radio player", () => sees(room + " .start"));
    markReady();
    check(
      await p.evaluate(`document.querySelectorAll(".start").length === 1 &&
        document.querySelector(".start").textContent === "Start listening" &&
        !document.querySelector(".state, .deck, dialog[open]")`),
      "Expected a single Start listening button before radio playback",
    );
    await p.shot(name + "-start");
    await c.click(".start");
    await waitFor("live radio", () =>
      p.evaluate(`document.querySelector(".state")?.textContent === "Live"`),
    );
    check(
      (await sees(room + " [data-id=request-play]")) &&
        (await p.evaluate(
          "!watchCheck.dialogs.size && !watchCheck.prompts.length",
        )) &&
        !requests().length,
      "Radio should stay in its selected view as an anonymous listener",
    );
    const details = "[data-id=track-details]";
    const expanded = () =>
      p.evaluate(
        "document.querySelector('[data-id=track-details]')?.ariaExpanded",
      );
    check(
      (await expanded()) === String(radio === "compact"),
      "Unexpected track detail state",
    );
    await p.evaluate(
      "window.waves = document.querySelector('.listenWaves'); true",
    );
    await c.click(details);
    await waitFor(
      "inline track details",
      async () => (await expanded()) === String(radio !== "compact"),
    );
    check(
      await p.evaluate(
        "!!window.waves && window.waves === document.querySelector('.listenWaves')",
      ),
      "The player was replaced",
    );
    await c.click(details);
    await p.shot(name + "-listening");
  }

  async function submitRequest({ name, p, c, sees, requests }) {
    await c.click('input[aria-label="DJ name"]');
    await p.call("Input.insertText", { text: "Browser guest" });
    await waitFor("a valid DJ name", () =>
      sees("[data-id=watch-live]:enabled"),
    );
    check(!requests().length, "Typing a DJ name sent a request");
    await c.click("[data-id=watch-live]");
    await waitFor(
      "the host to receive the named request",
      () => requests().length,
    );
    const pending = await c.read("snapshot");
    check(
      requests().length === 1 &&
        requests()[0] === "REQUEST Browser guest" &&
        listening(pending) &&
        self(pending).name === "Browser guest",
      "The host must approve a single named request before the listener can play",
    );
    await p.shot(name + "-pending");
    await say("decline");
  }

  async function checkWelcome(p, sees, open) {
    check(
      await p.evaluate(`document.querySelector('.viewer') &&
        document.querySelectorAll("dialog[open]").length === 1 &&
        !document.querySelector('.listenPage, [data-id=join-dj]')`),
      "Expected the deck view with one welcome",
    );
    const offer = open === "request" || open === "watch";
    if (offer) {
      await waitFor("the Open Decks offer", () =>
        sees('input[aria-label="DJ name"]'),
      );
      check(
        await p.evaluate(`document.querySelector('[data-id=watch-live]').disabled &&
          document.querySelector('[data-id=watch-live]').textContent === 'Request to play' &&
          document.querySelector('.invitePreview button[type=button]').textContent === 'Watch instead'`),
        "Open Decks should offer a named request or Watch instead",
      );
    } else {
      if (open === "closed")
        await waitFor("requests closed", () =>
          p.evaluate(
            `document.querySelector(".invitePreview")?.innerText.includes("Requests are closed")`,
          ),
        );
      check(
        await p.evaluate(`document.querySelector('[data-id=watch-live]').textContent === 'Watch live' &&
          !document.querySelector('.invitePreview input[type=text]')`),
        "A public viewer should not be asked for a name",
      );
    }
    return offer;
  }

  async function checkDesk(
    { name, p, c, sees, requests, markReady },
    { blocked, escape, open },
  ) {
    const heard = () => p.evaluate("selectaSounds.some(s => s.on)");
    await waitFor("the welcome over the decks", () =>
      sees("dialog[open] .invitePreview [data-id=watch-live]"),
    );
    check(
      (await p.evaluate("watchCheck.entry")) ===
        (open ? "/app#open=" : "/app#join=") + code,
      "The landing page did not open the listener invitation",
    );
    const first = await c.until("listening before any click", listening);
    markReady();
    const offer = await checkWelcome(p, sees, open);
    const stillHere = async () => {
      const s = await c.read("snapshot");
      check(
        listening(s) &&
          s.room.role === first.room.role &&
          s.room.reconnects === first.room.reconnects,
        "The viewer lost their listener session",
      );
      return s;
    };
    // A suspended audio clock used to drop the listener after four seconds.
    await delay(blocked && escape ? 5200 : 1100);
    const idle = await stillHere();
    if (blocked && escape)
      check(
        idle.view.board.decks[0].pos > first.view.board.decks[0].pos,
        "The host's playing deck froze with the listener's audio clock",
      );
    check(
      !(await p.evaluate("navigator.userActivation.hasBeenActive")) &&
        !(await heard()) &&
        !requests().length,
      "Speaker output or a DJ request started without a gesture",
    );
    check(
      (await p.evaluate("selectaContext.state")) ===
        (blocked ? "suspended" : "running"),
      "The expected autoplay policy was not exercised",
    );
    await p.shot(name + "-welcome");
    if (open === "request")
      return submitRequest({ name, p, c, sees, requests });
    if (offer) await c.click(".invitePreview button[type=button]");
    else if (escape) await c.key("Escape");
    else await c.click("[data-id=watch-live]");
    await waitFor(
      "the welcome to close",
      async () => !(await sees("dialog[open]")),
    );
    await stillHere();
    if (escape && blocked) {
      // Chromium deliberately excludes Escape from audio activation.
      await waitFor("an explicit sound control", () =>
        sees("[data-id=enable-sound]:enabled"),
      );
      check(!(await heard()), "Escape bypassed the browser audio policy");
      await p.shot(name + "-muted");
      await c.click("[data-id=enable-sound]");
    }
    await waitFor("the listener's speaker output", heard, 15000);
    await stillHere();
    check(
      await p.evaluate(`watchCheck.dialogs.size === 1 && watchCheck.prompts.length === 0 &&
        !!document.querySelector(".viewerDeck") &&
        !document.querySelector("dialog[open], .listenPage, .crate, [data-id=join-dj], [data-id=enable-sound]")`),
      "The listener left the decks or received another prompt",
    );
    check(!requests().length, "A viewer asked the host to DJ");
    await p.shot(name + "-listening");
  }

  const visit = async (name, url, options = {}) => {
    const { radio, blocked } = options;
    const from = hostLog.length;
    const requests = () =>
      hostLog.slice(from).filter((line) => line.startsWith("REQUEST "));
    const edge = radio
      ? other
      : await browser(join(run, name), run, [
          "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
          ...(blocked
            ? ["--autoplay-policy=document-user-activation-required"]
            : []),
        ]);
    const p = radio ? await edge.open() : edge.page;
    const c = controls(p);
    const sees = (selector) =>
      p.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`);
    try {
      await p.call("Page.enable");
      await c.size(1440, 900);
      await p.call("Page.addScriptToEvaluateOnNewDocument", {
        source: `(${observeWelcome.toString()})()`,
      });
      const started = Date.now();
      await p.call("Page.navigate", { url });
      const markReady = () => {
        ready[name] = Date.now() - started;
      };
      const view = { name, p, c, sees, requests, markReady };
      if (radio) await checkRadio(view, radio);
      else await checkDesk(view, options);
    } catch (e) {
      await p.shot(name + "-failed").catch(() => {});
      throw Error(name + ": " + e.message, { cause: e });
    } finally {
      if (radio) await edge.closeTab(p);
      else edge.close();
    }
  };

  await visit("watch-click", link);
  await visit("watch-escape", link, { blocked: true, escape: true });
  await visit("compact", origin + "/d/" + code, { radio: "compact" });
  await visit("casual", origin + "/l/" + code, { radio: "casual" });
  await visit("open-watch", origin + "/j/" + code, { open: "watch" });
  await visit("open-request", origin + "/j/" + code, { open: "request" });
  await visit("watch-fragment", origin + "/#" + code, { escape: true });
  await visit("watch-listen", origin + "/#listen=" + code);
  await visit("watch-join", origin + "/#join=" + code, { blocked: true });
  await say("requests off");
  try {
    await visit("open-closed", origin + "/j/" + code, { open: "closed" });
  } finally {
    await say("requests on");
  }
  return { ready_ms: ready };
}
