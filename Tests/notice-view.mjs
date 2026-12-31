// Prompts that open by themselves in the real UI with a fake backend, in
// headless Edge: the controller's audio offer, the first start, usage sharing,
// an update and a crash. Usage: node Tests/notice-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "vite";
import { releaseNotes } from "../Scripts/release-notes.mjs";
import { viewFixture, openWindow, waitForPaint } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
import { updates } from "./fake-updates.mjs";
const suite = viewFixture("notice", process.argv[2]);
// A build of its own, because only a configured one has the usage switch.
process.env.VITE_SELECTA_POSTHOG_REGION = "us";
process.env.VITE_SELECTA_POSTHOG_TOKEN = "phc_fakeprojectTEST123";
const outDir = join(suite.temp, "dist");
await build({ logLevel: "error", build: { outDir } });
const session = await openWindow(suite, outDir);
try {
  const { server, edge, call, e, shot, size } = session;
  const until = waitForPaint(e, 100, 300);
  const open = async (query) => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html${query}`,
    });
    await until(`!!document.querySelector(".mixer")`);
  };
  const has = (selector) =>
    `!!document.querySelector(${JSON.stringify(selector)})`;
  const click = (selector) =>
    e(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", { source: mock });

  // The offer never lies over the mixer, and every answer can be reached.
  const clear = async (name) => {
    for (const [w, h] of [
      [1920, 1080],
      [1440, 900],
      [1366, 768],
      [1280, 720],
      [1100, 720],
    ]) {
      await size(w, h);
      await delay(400);
      await shot(`notice-${name}-${w}`);
      const found = await e(`(()=>{
        const box=document.querySelector(".audioNotice"),n=box.getBoundingClientRect();
        const covers=q=>[...document.querySelectorAll(q)].filter(x=>{const r=x.getBoundingClientRect();return r.width&&r.right>n.left&&r.left<n.right&&r.bottom>n.top&&r.top<n.bottom}).length;
        return {mixer:covers(".mixer :is(button,input,select)"),library:covers(".crate"),
          outside:n.left<0||n.top<0||n.right>innerWidth||n.bottom>innerHeight,hidden:box.scrollHeight-box.clientHeight}})()`);
      assert.deepEqual(
        found,
        { mixer: 0, library: found.library, outside: false, hidden: 0 },
        `${name} at ${w}x${h}`,
      );
      assert.ok(found.library > 0);
    }
  };
  await size(1100, 720);
  await open("?flx&playing");
  await until(has(".audioNotice"));
  await clear("offer");
  await click("[data-id=asio-offer-yes]");
  await until(has("[data-id=stop-first]"));
  await clear("stop");

  // On a first start the offer waits for Welcome.
  await size(1100, 720);
  await open("?fresh&flx&crash");
  await until(has("dialog[open] .welcomeName"));
  await delay(700);
  await shot("notice-first-start");
  assert.equal(await e(has(".audioNotice")), false);
  assert.equal(await e(`calls.includes("asio_drivers")`), false);
  await click("dialog[open] .primary");
  const feature = "[data-id=feature-vault]";
  const individual = async () => {
    await until(has(feature));
    await click("[data-id=feature-choose]");
    await until("!" + has("dialog[open]"));
    assert.equal(
      await e('localStorage.getItem("selecta.feature.vault-sync-v1")'),
      "done",
    );
  };
  await until(has(".audioNotice") + "&&" + has("[data-id=crash-notice]"));

  assert.equal(await e(has(feature)), false);
  // Welcome can set a deck workflow without changing Live load.
  const stored = `localStorage.getItem("selecta-room-name")||""`;
  const live = `JSON.parse(localStorage["test.settings"]).values["load.mode"] ?? "default"`;
  const type = (text) => call("Input.insertText", { text });
  const press = async (key, code, text) => {
    for (const kind of ["keyDown", "keyUp"])
      await call("Input.dispatchKeyEvent", {
        type: kind,
        key,
        code: key,
        windowsVirtualKeyCode: code,
        ...(kind === "keyDown" && text ? { text } : {}),
      });
    await delay(300);
  };
  const button = (name) =>
    e(
      `[...document.querySelectorAll("dialog[open] button")].find(b=>b.innerText.trim()===${JSON.stringify(name)}).click()`,
    );
  const welcome = async (name) => {
    await open("?fresh" + (name ? "&name=" + name : ""));
    await until(`document.activeElement?.matches("dialog[open] .welcomeName")`);
    return e(live);
  };
  const done = async (name, before) => {
    assert.equal(await e(has("dialog[open]")), false);
    assert.equal(await e(stored), name);
    assert.equal(await e(live), before);
    assert.equal(await e(`localStorage.getItem("selecta-setup-v1")`), "done");
  };
  await size(1440, 900);
  let before = await welcome();
  await shot("welcome-empty");
  const bars = '[...document.querySelectorAll(".welcomeHeading rect")]';
  const movement = await e(`(()=>{
    const bars=${bars}, styles=bars.map(b=>getComputedStyle(b));
    const measure=b=>{const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,r.height]};
    const tests=bars.map(b=>{
      const a=b.getAnimations()[0];
      if(a?.playState!=="running")return false;
      const {duration,delay}=a.effect.getTiming();
      a.pause();
      a.currentTime=duration+delay;
      const [x,y,h]=measure(b);
      a.currentTime=duration*1.5+delay;
      const [x2,y2,h2]=measure(b);
      a.play();
      return delay<0 && Math.abs(x-x2)<.1 && Math.abs(y-y2)<.1 && h2>h*1.1 && h2<h*1.35;
    });
    return [tests,new Set(styles.map(s=>s.animationDuration)).size,new Set(styles.map(s=>s.animationDelay)).size];
  })()`);
  assert.deepEqual(movement, [[true, true, true, true], 4, 4]);
  await call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await until(`${bars}.every(b=>!b.getAnimations().length)`);
  await call("Emulation.setEmulatedMedia", { features: [] });
  assert.deepEqual(
    await e(
      `[...document.querySelectorAll("dialog[open] :is(button,input,select):not(.windowTools *)")].map(x=>[x.getAttribute("aria-label")||x.innerText.trim(),x.disabled])`,
    ),
    [
      ["Close", false],
      ["DJ name", false],
      ["2 decks", false],
      ["4 decks", false],
      ["Open decks", false],
      ["Customize", false],
    ],
  );
  assert.equal(
    await e(`document.activeElement.getAttribute("aria-describedby")`),
    null,
  );
  const welcomeActions = async () => {
    const layout = await e(`(()=>{
      const form=document.querySelector("dialog[open] .welcome");
      const [primary,customize]=form.querySelectorAll("button");
      const heading=form.closest("dialog").querySelector("h2");
      const welcome=heading.querySelector("span");
      const brand=heading.querySelector("strong");
      const mark=brand?.querySelector('[data-mark="selecta"]');
      const name=form.querySelector("input");
      const rect=el=>el.getBoundingClientRect();
      const a=primary.getBoundingClientRect(),b=customize.getBoundingClientRect();
      return {height:innerHeight,last:b.bottom,caption:form.querySelector(".welcomeActions").innerText.trim(),prominent:a.width>b.width&&a.height>=44,
        brand:welcome?.innerText==="Welcome to"&&brand?.innerText==="Selecta"&&!!mark&&
          rect(welcome).bottom<=rect(brand).top+1&&rect(mark).right<rect(brand).right&&
          rect(name).top-rect(brand).bottom>=8&&
          Math.abs(rect(brand).left+rect(brand).width/2-(a.left+a.width/2))<2,
        stacked:a.bottom<=b.top,inside:b.bottom<=innerHeight};
    })()`);
    assert.deepEqual(layout.caption.split(/\s+/), [
      "Open",
      "decks",
      "Customize",
    ]);
    assert.ok(
      layout.brand && layout.prominent && layout.stacked && layout.inside,
      JSON.stringify(layout),
    );
  };
  await welcomeActions();
  assert.doesNotMatch(
    await e(`document.querySelector("dialog[open]").innerText`),
    /live load/i,
  );
  await press("Enter", 13, "\r");
  await done("", before);

  // Nothing is cut off in a small window with large text.
  for (const [width, height, scale] of [
    [1280, 720, 175],
    [1100, 720, 150],
    [760, 400, 225],
  ]) {
    await size(width, height);
    await open("?fresh&text=" + scale);
    await until(has("dialog[open] .welcomeName"));
    assert.deepEqual(
      await e(
        `[...document.querySelectorAll(".deckPresets label")].map(l=>[l.innerText.trim(),l.offsetHeight>=44,l.scrollWidth<=l.clientWidth&&l.querySelector("input").getBoundingClientRect().right<l.querySelector("strong").getBoundingClientRect().left])`,
      ),
      [
        ["2 decks", true, true],
        ["4 decks", true, true],
      ],
    );
    await shot(
      width === 760
        ? "welcome-compact"
        : width === 1280
          ? "welcome-laptop"
          : "welcome-small",
    );
    await welcomeActions();
    assert.deepEqual(
      await e(`(()=>{const d=document.querySelector("dialog[open]"),r=d.getBoundingClientRect();
        return [d.scrollHeight>d.clientHeight,d.scrollWidth>d.clientWidth,r.top<0||r.bottom>innerHeight]})()`),
      [false, false, false],
    );
  }
  await size(1440, 900);

  before = await welcome();
  await type("  DJ   Honey ");
  await press("Enter", 13, "\r");
  await done("DJ Honey", before);

  // The field and the rule both stop at 28 characters.
  before = await welcome();
  await type("x".repeat(60));
  assert.ok(
    await e(
      "document.activeElement.scrollWidth<=document.activeElement.clientWidth",
    ),
  );
  await click("[data-id=setup-decks-2]");
  await button("Open decks");
  await done("x".repeat(28), before);
  await until(
    `JSON.parse(localStorage["test.settings"]).values["view.deckCount"]===2`,
  );
  assert.equal(
    await e(
      'JSON.parse(localStorage["test.settings"]).values["room.joinDecks"]',
    ),
    "2",
  );

  // Closing keeps nothing that was typed.
  before = await welcome();
  await type("Not this");
  await press("Escape", 27);
  await done("", before);

  await welcome();
  await button("Customize");
  await until(has("[data-id=setup-classic]"));
  await shot("welcome-manual");
  await click("[data-id=setup-classic]");
  await until("!" + has("dialog[open]"));
  await done("", false);
  assert.deepEqual(
    await e(
      '[snap.deck_settings.smart_load,snap.deck_settings.jog_breaks_sync,snap.deck_settings.sync,JSON.parse(localStorage["test.settings"]).values["load.firstAtZero"]]',
    ),
    [false, true, false, false],
  );

  // A saved name is filled in, and clearing it is allowed.
  before = await welcome("Alex");
  assert.equal(await e("document.activeElement.value"), "Alex");
  await press("Enter", 13, "\r");
  await done("Alex", before);
  await welcome("Alex");
  await e("document.activeElement.select()");
  await press("Delete", 46);
  await button("Open decks");
  await done("", before);

  // Customize keeps the typed name and shows the existing controls without changing them.
  before = await welcome();
  await type("DJ Honey");
  await click("[data-id=setup-decks-4]");
  await shot("welcome-name");
  await button("Customize");
  await until(
    `JSON.parse(localStorage["test.settings"]).values["room.joinDecks"]==="4"`,
  );
  await until(has("dialog[open] .setupGuide"));
  await shot("welcome-customize");
  assert.equal(await e(stored), "DJ Honey");
  assert.deepEqual(
    await e(
      '[...document.querySelectorAll("dialog[open] .firstRun .themeChoice option")].map(x=>x.value)',
    ),
    ["dark", "light", "system"],
  );
  await button("Start wizard");
  await until(has("[data-id=setup-deck-snap]"));
  assert.equal(await e(live), before);
  await button("Continue");
  await until(has("dialog[open] .setupLiveLoad"));
  assert.deepEqual(
    await e(`(()=>{const first=document.querySelector("dialog[open] .setupLiveLoad button");
      return [first.getAttribute("aria-label"),first.getAttribute("aria-pressed"),!!document.querySelector("dialog[open] input:not([type=checkbox])")]})()`),
    ["Live load", "true", false],
  );
  await button("Skip setup");
  await done("DJ Honey", before);

  // Reopening Welcome is a visit, never a reset of setup or Live load.
  const revisit = async () => {
    await e(
      `[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="File").click()`,
    );
    await until(
      `[...document.querySelectorAll("button")].some(b=>b.innerText.includes("Settings…"))`,
    );
    await e(
      `[...document.querySelectorAll("button")].find(b=>b.innerText.includes("Settings…")).click()`,
    );
    await until(has("[data-id=settings-general]"));
    await click("[data-id=settings-general]");
    const row = '[data-id="app.welcome"] .settingLine button';
    await until(has(row));
    await shot("settings-welcome");
    await click(row);
    await until(`document.activeElement?.matches("dialog[open] .welcomeName")`);
    assert.equal(await e("document.activeElement.value"), "DJ Honey");
    assert.equal(await e(`localStorage.getItem("selecta-setup-v1")`), "done");
  };
  await revisit();
  await press("Escape", 27);
  await done("DJ Honey", before);
  await revisit();
  await button("Customize");
  await until(has("dialog[open] .setupGuide"));
  await button("Start wizard");
  await until(has("[data-id=setup-deck-cue]"));
  await button("Back");
  await until(has("dialog[open] .setupGuide"));
  await button("Skip setup");
  await done("DJ Honey", before);

  // A room invite that arrives meanwhile waits for Welcome, then opens.
  await welcome();
  await e(`location.hash="join=ABC234"`);
  await delay(500);
  assert.ok(await e(has("dialog[open] .welcomeName")));
  await button("Open decks");
  await until(has("dialog[open]") + "&&!" + has(".welcomeName"));
  assert.equal(await e(has(feature)), false);

  // An update can add a feature to existing desks. It must not interrupt
  // playback or wait for a break in a set. Escape defers to another launch.
  await e('localStorage.removeItem("selecta.feature.vault-sync-v1")');
  await open("?features&playing");
  await delay(450);
  await e("snap.view.board.decks.forEach(d=>d.playing=false);snap.token++");
  await delay(500);
  assert.equal(await e(has(feature)), false);
  await open("?features");
  await until(has(feature));
  await shot("vault-upgrade");
  assert.ok(
    await e(
      'document.querySelector(".featureChoices").clientWidth>document.querySelector("dialog[open]").clientWidth*0.85',
    ),
  );
  await press("Escape", 27);
  assert.equal(await e(has("dialog[open]")), false);
  await open("?features");
  await individual();
  await open("?features");
  await delay(650);
  assert.equal(await e(has("dialog[open]")), false);

  // Anyone who finished setup never sees Welcome.
  await open("?");
  await delay(1000);
  assert.equal(await e(has("dialog[open]")), false);

  // Keeping the tray icon still closes the mixer.
  await e(
    'window.dispatchEvent(new CustomEvent("selecta-closing",{detail:["a deck is playing"]}))',
  );
  await until(has("[data-id=tray-prompt]"));
  const tray = await e(
    'document.querySelector("[data-id=tray-prompt]").innerText',
  );
  assert.match(
    tray,
    /Closing the window will stop audio, recording and output to OBS\./,
  );
  assert.match(tray, /clear the decks and leave any room you’re in\./);
  await click("[data-id=tray-cancel]");
  await until("!" + has("[data-id=tray-prompt]"));

  await call("Page.addScriptToEvaluateOnNewDocument", { source: updates });
  const pill = `document.querySelector("[data-id=title-update]")?.innerText`;
  const offer = "dialog[open] [data-id=update-offer]";
  const count = (action) => `updateCalls.filter(x=>x==="${action}").length`;
  const { line: summary } = releaseNotes();
  const withSummary = "&summary=" + encodeURIComponent(summary);
  const offeredSummary = () =>
    e(`document.querySelector("${offer} .updateDetail p")?.innerText ?? ""`);
  await open("?update=43&holdLibrary&newer=0.8.2" + withSummary);
  await until(has(offer) + `&&${pill}==="Downloading 43%"`);
  assert.equal(await offeredSummary(), summary);
  assert.equal(await e("up.pending"), false);
  assert.equal(await e("calls.includes('library')"), false);
  await e("finishLibrary()");
  await shot("update-offer");
  await click("[data-id=update-now]");
  await until(has("dialog[open] progress"));
  await shot("update-progress");
  assert.equal(await e("!!window.restarted"), false);
  await e("finish()");
  await until("window.restarted");
  assert.equal(
    await e(count("prepare")),
    0,
    "Update joins the current download",
  );

  // Not now lets it finish quietly. The corner always opens the dialog, even
  // if it became ready between the pointer going down and the click.
  await open("?update=43");
  await until(has(offer));
  assert.equal(await offeredSummary(), "");
  await button("Not now");
  await e("finish()");
  await until(`${pill}?.startsWith("Update ready")`);
  assert.equal(await e(has("dialog[open]") + "||!!window.restarted"), false);
  await click("[data-id=title-update]");
  await until(has(offer));
  assert.equal(await e("!!window.restarted"), false);
  await button("Restart");
  await until("window.restarted");

  // A set starting after Update revokes the requested restart. The transfer
  // can resume when idle, without forcing the DJ to relaunch.
  await open("?update=15");
  await until(has(offer) + "&&up.busy");
  await click("[data-id=update-now]");
  await e("snap.view.board.decks[0].playing=true;snap.token++");
  await until(
    'document.querySelector("[data-id=update-offer]").innerText.includes("Selecta will ask before restarting.")',
  );
  await e("pauseUpdate()");
  await until(`${pill}==="Update 0.8.1"`);
  await e("snap.view.board.decks[0].playing=false;snap.token++");
  await until(`${count("download")}===2&&up.busy`);
  await e("finish()");
  await until(`${pill}?.startsWith("Update ready")`);
  assert.equal(await e("!!window.restarted"), false);
  assert.equal(await e(count("prepare")), 0);

  // Downloading an incompatible room protocol does not select it.
  await open("?update=12&different");
  await until(has(offer));
  await e("finish()");
  await until(`${pill}?.startsWith("Update ready")`);
  assert.equal(await e("up.pending || !!window.restarted"), false);
  await click("[data-id=update-now]");
  await until("window.restarted");
  assert.equal(await e(count("prepare")), 1);
  assert.equal(await e(count("download")), 1);

  // Dismissing the offer while waiting withdraws the request to restart.
  await open("?update=20&different");
  await until(has(offer));
  await click("[data-id=update-now]");
  await button("Not now");
  await e("finish()");
  await until(`${pill}?.startsWith("Update ready")`);
  assert.equal(await e("up.pending || !!window.restarted"), false);

  // A failure stays in the popup and in the title bar, and can be tried again.
  await open("?update=43");
  await until(has(offer));
  await click("[data-id=update-now]");
  await e("fail()");
  await until(has("dialog[open] [role=alert]"));
  assert.equal(await e(pill), "Update 0.8.1");
  await shot("update-failed");
  await click("[data-id=update-now]");
  await until("up.busy");
  await e("finish()");
  await until("window.restarted");

  // No overlap, no popup at the next check. Test staying in the foreground
  // and returning after sleep, including a failed launch lookup.
  for (const mode of ["later", "offline"]) {
    await open("?update=43&" + mode + withSummary);
    await e('window.dispatchEvent(new Event("focus"))');
    assert.equal(await e(count("startup")), 1);
    await e(`advance(${mode === "offline"})`);
    await until(`${pill}==="Downloading 43%"`);
    assert.equal(await e(has(offer)), false);
    await e("advance()");
    assert.equal(await e(count("startup")), 2);
    assert.equal(await e(count("download")), 1);
    await click("[data-id=title-update]");
    await until(has(offer));
    assert.equal(await offeredSummary(), summary);
    await button("Not now");
    await e("finish()");
    await until(`${pill}?.startsWith("Update ready")`);
    assert.equal(await e(has(offer)), false);
  }

  // Slow launch checks can still offer an update, unless the DJ has moved on.
  await open("?update=19&hold&flx&slow=15000");
  await until("calls.includes('asio_drivers')");
  await e("reveal()");
  await until(has(offer));
  await open("?update=19&hold");
  await click("[data-id=audio]");
  await until(has("dialog[open]"));
  await e("reveal()");
  await until(`${pill}==="Downloading 19%"`);
  await click("[data-id=bus-close]");
  await delay(450);
  assert.equal(await e(has("dialog[open]")), false);
  for (const event of ["pointerdown", "blur"]) {
    await open("?update=19&hold");
    await e(
      `window.dispatchEvent(new Event("${event}"));window.dispatchEvent(new Event("focus"));reveal()`,
    );
    await until(`${pill}==="Downloading 19%"`);
    assert.equal(await e(has(offer)), false);
    assert.equal(await e(count("startup")), 1);
  }

  await open("?fresh&update=12");
  await until(has("dialog[open] .welcomeName"));
  await button("Open decks");
  await until(`${pill}==="Downloading 12%"`);
  assert.equal(await e(has("dialog[open]")), false);
  await open("?update=12&off");
  await e("advance()");
  assert.equal(await e(`!!${pill} || up.busy || ${has(offer)}`), false);

  // During a set, the first click stages the download. Only confirmation
  // after it finishes may close the desk and save that recording.
  for (const automatic of [true, false]) {
    await open("?update=22&recording" + (automatic ? "&automatic" : ""));
    await until(`${pill}==="Update 0.8.1"`);
    await click("[data-id=title-update]");
    await until(has(offer));
    await click("[data-id=update-now]");
    await until("up.busy");
    assert.equal(await e(count("prepare")), 1);
    assert.equal(await e("!!window.restarted"), false);
    await e("finish()");
    await until(
      'document.querySelector("[data-id=update-offer]").innerText.includes("On next launch")',
    );
    assert.equal(
      await e("document.activeElement?.textContent"),
      "On next launch",
    );
    assert.equal(await e(has("[data-id=update-dont-ask]")), false);
    assert.match(
      await e(`document.querySelector("${offer}").innerText`),
      automatic ? /save your background recording/ : /save your recording/,
    );
    assert.equal(await e("!!window.restarted"), false);
    await button("On next launch");
    assert.equal(await e("!!snap.record && !window.restarted"), true);
    await click("[data-id=title-update]");
    await until(has(offer));
    await click("[data-id=update-now]");
    await until("window.restarted");
    assert.deepEqual(await e("approvedSession.recording"), [
      "take-1",
      automatic,
    ]);
  }

  // A quiet desk can resume the transfer but must not open a late dialog.
  for (const [mode, step] of [
    ["playing", "Selecta will ask before restarting."],
    ["recording", "Selecta will ask before restarting."],
    ["inroom", "Leave the room before updating."],
  ]) {
    await open("?update=22&" + mode);
    await until(`${pill}==="Update 0.8.1"`);
    assert.equal(await e(has(offer)), false);
    assert.equal(await e(count("download")), 0);
    await click("[data-id=title-update]");
    await until(has(offer));
    assert.ok(
      await e(
        `document.querySelector("${offer}").innerText.includes("${step}")`,
      ),
      mode,
    );
    await button("Not now");
    await e(
      'snap.view.board.decks.forEach(d=>d.playing=false);snap.record=null;snap.room={...snap.room,role:"solo",group:undefined,online:false};snap.token++',
    );
    await until(`${pill}==="Downloading 22%"`);
    assert.equal(await e(has(offer)), false);
    assert.equal(await e(count("startup")), 1);
  }

  // Notify me finds it and leaves the download to the button.
  await open("?update=0&notify");
  await until(has(offer) + `&&${pill}==="Update 0.8.1"`);
  assert.equal(await e("up.busy"), false);
  await click("[data-id=update-dont-ask]");
  await button("Not now");

  // Never over a playing deck, and not after Don’t ask again.
  for (const query of ["?update=0&playing", "?update=0"]) {
    if (query.includes("playing"))
      await e(`localStorage.removeItem("selecta-update-ask")`);
    else await e(`localStorage.setItem("selecta-update-ask","off")`);
    await open(query);
    await until(`!!${pill}`);
    await delay(700);
    await shot("update-quiet");
    assert.equal(await e(has("dialog[open]")), false);
    await click("[data-id=title-update]");
    await until(has(offer));
    assert.equal(
      await e(`document.querySelector("[data-id=update-dont-ask]").checked`),
      !query.includes("playing"),
    );
  }
  await e(`localStorage.removeItem("selecta-update-ask")`);

  // An unresponsive local usage check cannot block a launch offer.
  await open("?update=41&holdUsage");
  await until(has(offer) + `&&${pill}==="Downloading 41%"`);
  await button("Not now");
  await e("finishUsage()");
  await delay(450);
  assert.equal(await e(has("dialog[open]")), false);

  // The usage switch is shown once, before anything is sent, then the update.
  const usage = "dialog[open] .selectaAnalytics input";
  const rows = `calls.filter(c=>c==="usage-row").length`;
  // Showing a preset or moving through setup must not override a privacy choice.
  await size(1100, 720);
  for (const text of [100, 125]) {
    await open("?fresh&usage&text=" + text);
    await until(has("dialog[open] .welcomeName"));
    await button("Customize");
    await until(
      has(usage) + `&&document.documentElement.dataset.textPercent==='${text}'`,
    );
    await shot(text === 100 ? "setup-usage" : "setup-usage-large");
    assert.equal(await e(rows), 0);
    assert.ok(
      await e(`(()=>{
      const page=document.querySelector(".setupPage").getBoundingClientRect();
      const consent=document.querySelector(".selectaAnalytics").getBoundingClientRect();
      return consent.top>=page.top && consent.bottom<=page.bottom;
    })()`),
      "The sharing controls and disclosure are visible together at " +
        text +
        "%",
    );
    assert.equal(
      await e('document.querySelectorAll(".selectaAnalytics input").length'),
      1,
    );
    assert.match(
      await e('document.querySelector(".selectaAnalytics p").textContent'),
      /names of settings/,
    );
  }
  await click(usage);
  await button("Start wizard");
  await until(has("[data-id=setup-deck-snap]"));
  await button("Back");
  await until(has(usage));
  assert.equal(await e(`document.querySelector('${usage}').checked`), false);
  await click("[data-id=setup-selecta]");
  await until("!document.querySelector('dialog[open]')");
  assert.equal(await e(rows), 0);
  await size(1440, 900);
  await e(`localStorage.removeItem("selecta.usage.v1")`);
  await open("?usage&update=43");
  await until(has(usage));
  await shot("usage-once");
  assert.equal(await e(rows), 0);
  await click("[data-id=usage-seen]");
  await until(has(offer));
  assert.ok((await e(rows)) > 0);
  // Playing at launch puts it off to the next start, not to the next pause.
  await e(`localStorage.removeItem("selecta.usage.v1")`);
  await open("?usage&playing");
  await delay(700);
  await e("snap.view.board.decks.forEach(d=>d.playing=false);snap.token++");
  await delay(700);
  assert.equal(await e(has("dialog[open]")), false);
  assert.equal(await e(rows), 0);
  // A startup room opens after it. Off stays off.
  await open("?usage&startroom&empty");
  await until(has(usage));
  await click(usage);
  await click("[data-id=usage-seen]");
  await until(has(".startupNotice"));
  assert.equal(await e(has("dialog[open]")), false);
  await open("?usage");
  await delay(1000);
  assert.equal(await e(has("dialog[open]")), false);
  assert.equal(await e(rows), 0);

  // A dialog opened while the drivers are read hides the offer, not loses it.
  await open("?flx&slow=1500");
  await until(`calls.includes("asio_drivers")`);
  await click("[data-id=audio]");
  await until(has("dialog[open]"));
  await delay(1700);
  assert.equal(await e(has(".audioNotice")), false);
  await click("[data-id=bus-close]");
  await until(has(".audioNotice"));

  // RGB in Rekordbox arrives over the untouched 3 Band, and only once.
  const color = `JSON.parse(localStorage["test.settings"]).values["view.waveColor"]`;
  await open("?rgb");
  await until(`${color}==="rgb"`);
  await e(
    `for(const [k,v] of Object.entries(localStorage))if(v.includes('"view.waveColor":"rgb"'))localStorage.setItem(k,v.replaceAll('"view.waveColor":"rgb"','"view.waveColor":"3band"'))`,
  );
  await open("?rgb");
  await delay(700);
  assert.equal(await e(color), "3band");

  // The crash message and the previous room's message are both readable.
  await open("?crash&startroom&empty");
  await until(has(".startupNotice") + "&&" + has("[data-id=crash-notice]"));
  await shot("notice-crash-room");
  assert.ok(
    await e(`(()=>{
      const box=q=>document.querySelector(q).getBoundingClientRect();
      return box("[data-id=crash-notice]").bottom<=box(".startupNotice").top})()`),
    "the room message covers the crash message",
  );

  // Eight decks are remembered, not four.
  for (const [n, checked, partly] of [
    [8, true, false],
    [4, false, true],
    [0, false, false],
  ]) {
    await open("?remember=" + n);
    await e(
      `[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="File").click()`,
    );
    await until(
      `[...document.querySelectorAll("button")].some(b=>b.innerText.includes("Settings…"))`,
    );
    await e(
      `[...document.querySelectorAll("button")].find(b=>b.innerText.includes("Settings…")).click()`,
    );
    await until(has("[data-id=settings-decks]"));
    // Only the close question that applies is offered.
    assert.deepEqual(
      await e(
        `["confirm_close","tray_ask"].map(k=>!!document.querySelector('[data-keys="'+k+'"]'))`,
      ),
      [true, false],
    );
    await click("[data-id=settings-decks]");
    await until(has("[data-id=load-sync]"));
    assert.deepEqual(
      await e(
        `(()=>{const x=document.querySelector("[data-id=load-sync]");return [x.checked,x.indeterminate]})()`,
      ),
      [checked, partly],
      n + " decks",
    );
  }
  assert.deepEqual(edge.logs, []);
  console.log("Notice checks passed. Pictures: " + suite.shots);
} finally {
  session.close();
}
