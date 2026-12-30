// Ctrl+K in the real UI with a fake backend, in headless Edge: its keys,
// where Enter lands, the same through the agent, and speed with 100,000
// tracks. Run `npm run build` first.
// Usage: node Tests/quick-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  viewFixture,
  installDesk,
  openWindow,
  waitForDesk,
} from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("quick", process.argv[2]);
const session = await openWindow(suite);
let checks = 0;
const same = (...args) => (checks++, assert.deepEqual(...args));
try {
  const { server, edge, call, e, shot } = session;
  await installDesk(call, mock);
  const until = waitForDesk(edge, { attempts: 150, picture: "search-timeout" });
  const codes = {
    ArrowLeft: 37,
    ArrowUp: 38,
    ArrowRight: 39,
    ArrowDown: 40,
    Enter: 13,
    Escape: 27,
    Home: 36,
    End: 35,
  };
  const modifier = { Alt: 1, Ctrl: 2, Shift: 8 };
  // Real key presses, so the text field keeps its own cursor keys.
  const key = async (combo) => {
    const parts = combo.split("+");
    const name = parts.pop();
    const press = {
      key: name,
      code:
        name in codes
          ? name
          : (/\d/.test(name) ? "Digit" : "Key") + name.toUpperCase(),
      windowsVirtualKeyCode: codes[name] ?? name.toUpperCase().charCodeAt(0),
      modifiers: parts.reduce((n, m) => n + modifier[m], 0),
    };
    await call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...press });
    await call("Input.dispatchKeyEvent", { type: "keyUp", ...press });
    await e("new Promise(r=>requestAnimationFrame(()=>setTimeout(r)))");
  };
  const type = async (text) => {
    await call("Input.insertText", { text });
    await e("new Promise(r=>requestAnimationFrame(()=>setTimeout(r)))");
  };
  const open = (query) =>
    call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html${query}`,
    });
  const search = async (text) => {
    await key("Ctrl+k");
    await until(`document.activeElement?.dataset.id==="quick-find"`);
    if (text) await type(text);
  };
  const closed = () => until(`!document.querySelector("dialog[open]")`);
  // The first Escape clears the text.
  const shut = async () => {
    await key("Escape");
    if (await e(`!!document.querySelector("dialog[open]")`))
      await key("Escape");
    await closed();
  };
  const look = () =>
    e(`(()=>{const q=s=>document.querySelector(s),i=q("[data-id=quick-find]");
      const on=q('.quickFind [aria-selected="true"]');
      return {filter:q('.quickFilters [aria-pressed="true"]').firstChild.data,
        cursor:i.selectionStart,focus:document.activeElement===i,
        row:on?.querySelector("b").textContent??null,
        active:i.getAttribute("aria-activedescendant")===(on?.id??null),
        rows:document.querySelectorAll('.quickFind [role=row][aria-selected]').length,
        heads:[...document.querySelectorAll(".quickFind h3")].map(h=>h.textContent),
        status:q(".quickFind [role=status]").textContent,
        go:q(".quickFind .quickActions .primary").textContent.trim()}})()`);
  const pick = async (id) => {
    const want = JSON.stringify("quick-setting-" + id);
    for (let n = 0; n < 100; n++) {
      if (
        await e(
          `document.querySelector('.quickFind [aria-selected="true"] button')?.dataset.id===${want}`,
        )
      )
        return key("Enter");
      await key("ArrowDown");
    }
    throw Error("Not listed: " + id);
  };

  await open("?library=60&empty");
  await until(`!!document.querySelector(".mixer [data-id],.mixer button")`);
  await until(`document.querySelectorAll("[data-track]").length>3`);

  // The compact toolbar opens the same search as the keyboard shortcut.
  const titleSearch = 'document.querySelector("[data-id=title-search]")';
  same(
    await e(`${titleSearch}.getAttribute("aria-keyshortcuts")`),
    "Control+K",
  );
  same(await e(`${titleSearch}.getBoundingClientRect().width > 0`), true);
  same(
    await e(`(()=>{const preset=document.querySelector("[data-id=display-preset]");
      return [preset.getAttribute("aria-label"),preset.clientWidth>28&&preset.clientWidth<=50,
        preset.querySelector("svg").getBoundingClientRect().width>0]})()`),
    ["Display preset", true, true],
  );
  const presetButton = 'document.querySelector("[data-id=display-preset]")';
  await e(`${presetButton}.click()`);
  await until('document.activeElement?.dataset.id==="display-preset-keyboard"');
  same(
    await e(
      `[...document.querySelectorAll('.presetMenu:popover-open button')].map(b=>[b.textContent,b.querySelector("svg").getBoundingClientRect().width>0])`,
    ),
    [
      ["Keyboard & Mouse", true],
      ["Controller", true],
      ["Practice", true],
      ["Review", true],
    ],
  );
  same(
    await e(
      `${presetButton}.querySelector("svg").getBoundingClientRect().width>0 && ${presetButton}.getAttribute("aria-expanded")==="true"`,
    ),
    true,
  );
  await shot("presets");
  await key("ArrowUp");
  same(await e("document.activeElement.dataset.id"), "display-preset-review");
  await key("Home");
  await key("ArrowDown");
  same(
    await e("document.activeElement.dataset.id"),
    "display-preset-controller",
  );
  await key("Escape");
  await until(
    `document.activeElement===${presetButton} && !document.querySelector(".presetMenu:popover-open")`,
  );
  await e(`${titleSearch}.click()`);
  await until(`document.activeElement?.dataset.id==="quick-find"`);
  await type("audio settings");
  same((await look()).row, "Audio");
  await key("ArrowLeft");
  same((await look()).row, "Audio");
  await key("Enter");
  await until(
    `document.querySelector(".settingsPage [aria-current]")?.dataset.id==="settings-audio"`,
  );
  await shut();
  await search("keyboard shortcuts");
  await key("ArrowLeft");
  await key("ArrowLeft");
  same((await look()).row, "Keyboard shortcuts");
  await key("Enter");
  await until(
    `!!document.querySelector("dialog[open]") && !document.querySelector(".quickFind")`,
  );
  await shut();

  // With no text: tracks only, as before.
  await search("");
  let now = await look();
  same([now.filter, now.rows, now.heads], ["All", 65, []]);
  same(now.go, "Load Enter");

  // One group each, tracks first.
  await type("night");
  now = await look();
  same(now.heads, ["Tracks", "Playlists"]);
  same([now.rows, now.row], [10, "Night Drive 0"]);
  await shut();

  // Plain arrows change the filter and leave the text cursor alone.
  await search("key lock");
  await shot("search-all");
  now = await look();
  same(now.heads, ["Tracks", "Playlists", "Settings"]);
  same(now.go, "Load Enter");
  for (const [press, filter] of [
    ["ArrowRight", "Tracks"],
    ["ArrowRight", "Playlists"],
    ["ArrowRight", "Actions"],
    ["ArrowRight", "Settings"],
    ["ArrowRight", "All"],
    ["ArrowLeft", "Settings"],
    ["ArrowLeft", "Actions"],
    ["Alt+ArrowLeft", "Playlists"],
  ]) {
    await key(press);
    now = await look();
    same(
      [now.filter, now.cursor, now.focus, now.active],
      [filter, 8, true, true],
    );
  }
  same([now.status, now.go], ["Playlists, 1 result", "Open Enter"]);
  await key("Ctrl+ArrowLeft");
  now = await look();
  same([now.filter, now.cursor], ["Playlists", 4]);
  await key("Home");
  same((await look()).cursor, 0);
  await key("Shift+ArrowRight");
  now = await look();
  same([now.filter, now.focus], ["Playlists", true]);
  same(
    await e(`document.querySelector("[data-id=quick-find]").selectionEnd`),
    1,
  );
  // A click on a filter keeps the text field focused.
  await e(`(()=>{const b=document.querySelector("[data-id=quick-filter-all]");
    const r=b.getBoundingClientRect();window.at=[r.x+9,r.y+9]})()`);
  const [x, y] = await e("at");
  for (const kind of ["mousePressed", "mouseReleased"])
    await call("Input.dispatchMouseEvent", {
      type: kind,
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
  now = await look();
  same([now.filter, now.focus], ["All", true]);
  await shut();

  // The chosen row stays chosen while the filter still lists it.
  await search("night");
  await key("ArrowDown");
  await key("ArrowDown");
  const row = (await look()).row;
  same(row, "Night Drive 2");
  await key("ArrowRight");
  now = await look();
  same([now.filter, now.row], ["Tracks", row]);
  await key("ArrowRight");
  await shot("search-playlists");
  now = await look();
  same([now.rows, now.row], [61, "Night 0"]);
  await key("ArrowUp");
  same((await look()).row, "Night 0");
  await shut();

  // The count read out covers every match, not only the rows drawn.
  await search("night");
  same((await look()).status, "All, 121 results");
  await shut();

  // Option moves by word on a Mac.
  await call("Emulation.setUserAgentOverride", {
    userAgent: await e("navigator.userAgent"),
    platform: "MacIntel",
  });
  await open("?library=60&empty");
  await until(`document.querySelectorAll("[data-track]").length>3`);
  await search("key lock");
  await key("Alt+ArrowLeft");
  same((await look()).filter, "All");
  await call("Emulation.setUserAgentOverride", {
    userAgent: await e("navigator.userAgent"),
    platform: "Win32",
  });
  await open("?library=60&empty");
  await until(`navigator.platform==="Win32"&&!document.querySelector("dialog[open]")
    &&document.querySelectorAll("[data-track]").length>3`);

  // Double-clicking a playlist over the crossfader never moves it.
  const fader =
    await e(`(()=>{const r=document.querySelector(".cross [role=slider],.cross input[type=range]").getBoundingClientRect();
    return [r.x+r.width*.3,r.y+r.height/2]})()`);
  const twice = async () => {
    for (const clickCount of [1, 2])
      for (const type of ["mousePressed", "mouseReleased"])
        await call("Input.dispatchMouseEvent", {
          type,
          x: fader[0],
          y: fader[1],
          button: "left",
          clickCount,
        });
    await delay(150);
  };
  const crossed = `sent.filter(r=>r.change.op==="cross").length`;
  await search("night");
  await key("ArrowRight");
  await key("ArrowRight");
  same(
    await e(
      `!!document.elementFromPoint(${fader}).closest('.quickFind [role=row][aria-selected]')`,
    ),
    true,
  );
  await twice();
  await closed();
  same(await e("sent.length"), 0);
  same(
    await e(
      `/^Night \\d+$/.test(document.querySelector('.sourceList [data-source][aria-pressed="true"]')?.textContent)`,
    ),
    true,
  );
  // The same press works a moment later.
  await delay(1000);
  await twice();
  assert.ok(await e(crossed));

  // Alt and a number loads a track, and leaves a playlist alone.
  const loads = `sent.flatMap(r=>r.change.op==="select"?[[r.change.side,songs.find(s=>s.id===r.change.id)?.title]]:[])`;
  await e("snap.room.online=true;snap.token++");
  await search("night");
  await key("ArrowRight");
  await key("ArrowRight");
  await key("Alt+2");
  same((await look()).filter, "Playlists");
  await delay(150);
  same(await e(loads), []);
  await key("ArrowLeft");
  await key("Alt+2");
  await closed();
  await until(`${loads}.length`);
  same(await e(loads), [[1, "Night Drive 0"]]);

  // Enter on a playlist in a closed folder opens it, and the tree shows it.
  const tree = (name) =>
    `(()=>{const n=document.querySelector("[data-pane='0'] .sourceList").getBoundingClientRect();
      const b=[...document.querySelectorAll("[data-pane='0'] .sourceList button")].find(b=>b.textContent===${JSON.stringify(name)});
      if(!b)return null;const r=b.getBoundingClientRect();
      return {inside:r.top>=n.top-1&&r.bottom<=n.bottom+1,on:b.getAttribute("aria-pressed"),open:b.getAttribute("aria-expanded")}})()`;
  // Its own source, with every folder closed.
  await e(
    `document.querySelector("[data-pane='0'] .sourceRow [data-pick=xml]").click()`,
  );
  for (const name of ["Older", "2026"]) {
    await until(`!!${tree(name)}`);
    await e(
      `[...document.querySelectorAll("[data-pane='0'] .sourceBranch")].find(b=>b.textContent===${JSON.stringify(name)}&&b.ariaExpanded==="true")?.click()`,
    );
    await until(`${tree(name)}.open==="false"`);
  }
  await until(`${tree("2026")}.open==="false"&&!${tree("Key lock drums")}`);
  // Focus in the pane's own search must not swallow the arrows afterwards.
  await e(`(()=>{const i=document.querySelector("[data-pane='0'] input[aria-label=Search]");i.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,"zzz");
    i.dispatchEvent(new Event("input",{bubbles:true}))})()`);
  await until(`!document.querySelector("[data-pane='0'] [data-track]")`);
  const opened = async () => {
    await search("key lock drums");
    await key("Enter");
    await closed();
    await until(`${tree("Key lock drums")}?.on==="true"`);
    await delay(100);
    same(await e(tree("Key lock drums")), {
      inside: true,
      on: "true",
      open: null,
    });
  };
  await opened();
  await shot("search-opened-playlist");
  same(
    await e(`[document.querySelector("[data-pane='0'] input[aria-label=Search]").value,
      document.activeElement===document.body,
      document.querySelectorAll("[data-pane='0'] [data-track]").length>3]`),
    ["", true, true],
  );
  const chosen = `document.querySelector("[data-pane='0'] [data-track].selected")?.dataset.track??null`;
  const first = await e(chosen);
  await key("ArrowDown");
  assert.notEqual(await e(chosen), first);
  // Again while it is already open, with its folder closed since.
  await e(`document.querySelector("[data-pane='0'] .sourceList").scrollTop=0`);
  await until(`!!${tree("2026")}`);
  await e(
    `[...document.querySelectorAll("[data-pane='0'] .sourceBranch")].find(b=>b.textContent==="2026").click()`,
  );
  await until(`!${tree("Key lock drums")}`);
  await opened();

  // Enter on a setting opens Settings there.
  const focus = `document.activeElement.closest(".found")?.textContent??null`;
  await search("key lock on load");
  await key("ArrowLeft");
  await shot("search-settings");
  await key("Enter");
  await until(`!!document.querySelector(".settingsBody .found")`);
  await shot("search-opened-setting");
  assert.match(await e(focus), /Key lock on load/);
  same(
    await e(
      `document.querySelector(".settingsPage [aria-current]").dataset.id`,
    ),
    "settings-decks",
  );
  await until(`!document.querySelector(".found")`);
  await shut();

  // A layout switch is shown, never flipped.
  await search("crossfader");
  await key("ArrowLeft");
  const box = `document.querySelector(".preferences [data-id=pref-cross]")`;
  await pick("view.cross");
  await until(`!!${box}?.closest(".found")`);
  await shot("search-opened-layout");
  same(await e(`[${box}.checked,document.activeElement===${box}]`), [
    true,
    true,
  ]);

  // Every setting it lists lands on its row or switch. The fake backend has
  // no answers for most panels, so two stand for those.
  const panels = ["display.textSize", "view.waveColor"];
  await search("");
  await key("ArrowLeft");
  const ids = await e(
    `[...document.querySelectorAll('.quickFind [data-id^="quick-setting-"]')].map(b=>[b.dataset.id.slice(14),b.querySelector("b").textContent])`,
  );
  assert.ok(ids.length > 60, String(ids.length));
  await shut();
  for (const [id, label] of ids) {
    // Settings itself opens on no row. window-view.mjs presses it.
    if (id === "settings") continue;
    if (label.endsWith("…") && !panels.includes(id)) continue;
    await search("");
    await key("ArrowLeft");
    await e(
      `document.querySelector('[data-id="quick-setting-${id}"]').click()`,
    );
    const lands = label.endsWith("…")
      ? `!document.querySelector(".quickFind")&&!!document.querySelector("dialog[open],.preferences")`
      : `[...document.querySelectorAll(".found")].some(f=>f.textContent.includes(${JSON.stringify(label)}))`;
    await until(lands).catch((error) => {
      throw Error(id + ": " + error.message);
    });
    checks++;
    await key("Escape");
    await until(`!document.querySelector("dialog[open],.preferences")`);
  }

  // The same through the agent's own route.
  let ask = 0;
  const agent = async (route, input = {}) => {
    await e(
      `(()=>{window.agentSays=undefined;window.agentAsks=${JSON.stringify({ route, input: { level: "full", ...input } })};snap.agent_request=${++ask};snap.token++})()`,
    );
    await until("!!window.agentSays");
    const said = await e("window.agentSays");
    if (said.error) throw Error(said.error);
    return said.result;
  };
  await agent("act", { action: "key", value: "Ctrl+K" });
  await until(`!!document.querySelector(".quickFind")`);
  await agent("act", {
    selector: "quick-find",
    action: "set",
    value: "warm up",
  });
  await agent("act", {
    selector: "quick-find",
    action: "key",
    value: "ArrowRight",
  });
  await agent("click", { selector: "quick-filter-playlists" });
  const seen = (await agent("ui")).controls;
  same(
    seen.filter((c) => c.selector.startsWith("quick-")).map((c) => c.selector),
    [
      "quick-find",
      "quick-filter-all",
      "quick-filter-tracks",
      "quick-filter-playlists",
      "quick-filter-actions",
      "quick-filter-settings",
      "quick-list-mine-2",
    ],
  );
  await agent("click", { selector: "quick-list-mine-2" });
  await closed();
  await until(`${tree("Warm up")}?.on==="true"`);
  checks++;

  // A Beatport playlist opens its own folder and no other.
  // The profile is new, so Beatport starts closed.
  await open("?library=60&empty&beatport");
  await until(`!!document.querySelector("[data-pane='0'] .sourceList")`);
  await e(
    `document.querySelector("[data-pane='0'] .sourceRow [data-pick=beatport]").click()`,
  );
  await until(`!!${tree("Not cached yet (1)")}`);
  for (const [name, uncached] of [
    ["My Beatport picks", "false"],
    ["Cached picks", "false"],
    ["Uncached picks", "true"],
  ]) {
    await search(name);
    await key("ArrowRight");
    await key("ArrowRight");
    await key("Enter");
    await closed();
    await until(`${tree(name)}?.on==="true"`);
    await delay(100);
    same(
      [
        (await e(tree(name))).inside,
        (await e(tree("Not cached yet (1)"))).open,
      ],
      [true, uncached],
    );
  }

  // At large text sizes the rightmost menus used to open off the window.
  await open("?library=60&empty&text=225");
  for (const width of [760, 930]) {
    await session.size(width, 720);
    await until('document.querySelector(".menuTrigger")?.offsetWidth > 0');
    await e('document.querySelector(".menuTrigger").focus()');
    await key("ArrowDown");
    await until('document.activeElement.dataset.id==="menu-File"');
    same(
      await e(`[...document.querySelectorAll(".menuBar > div > button")].every(b=>{
         const r=b.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;
      })`),
      true,
      "Menu titles fit at " + width,
    );
    for (const name of [
      "File",
      "Profiles",
      "View",
      "Decks",
      "Library",
      "Session",
      "Help",
    ]) {
      await e(`document.querySelector("[data-id=menu-${name}]").click()`);
      await until(`!!document.querySelector(".menuList[aria-label=${name}]")`);
      same(
        await e(`(()=>{const m=document.querySelector(".menuList"), r=m.getBoundingClientRect();
          return r.left>=0&&r.right<=innerWidth&&m.scrollWidth<=m.clientWidth+1})()`),
        true,
        name + " fits at " + width,
      );
    }
    await key("Escape");
  }
  await session.size(1440, 900);

  // Speed with a large library. The filter keys never search the tracks.
  await open("?library=100000&empty");
  await until(`document.querySelectorAll("[data-track]").length>3`);
  await delay(1500);
  await search("");
  await e(`(()=>{window.scans=0;const f=Array.prototype.filter;
    Array.prototype.filter=function(...a){if(this.length>90000)scans++;return f.apply(this,a)}})()`);
  const timed = (work) =>
    e(
      `(async()=>{const i=document.querySelector("[data-id=quick-find]");const t=performance.now();${work};
        await new Promise(r=>requestAnimationFrame(()=>setTimeout(r)));return performance.now()-t})()`,
    );
  const typing = [];
  for (const text of ["n", "ni", "nig", "nigh", "night", "night 9", "key"])
    typing.push(
      await timed(
        `Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,${JSON.stringify(text)});i.dispatchEvent(new Event("input",{bubbles:true}))`,
      ),
    );
  same(await e("scans"), 7);
  const steps = [];
  for (let i = 0; i < 8; i++)
    steps.push(
      await timed(
        `i.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true,cancelable:true}))`,
      ),
    );
  same(await e("scans"), 7);
  const ms = (list) => list.map((n) => n.toFixed(0)).join(", ") + " ms";
  console.log(
    "100,000 tracks, key to screen. Typing " +
      ms(typing) +
      ". Filters " +
      ms(steps),
  );
  same(edge.logs, []);
  console.log(checks + " Ctrl+K checks passed. Pictures: " + suite.shots);
} finally {
  session.close();
}
