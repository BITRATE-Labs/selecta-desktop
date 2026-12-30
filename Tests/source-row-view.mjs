// One list of all playlist sources and the row that scrolls it to each, used
// as a DJ would: mouse, keys, a controller,
// an agent and Ctrl+K, alone and in a room. Headless Edge, fake backend.
// Run `npm run build` first.
// Usage: node Tests/source-row-view.mjs [png folder] [site]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, installDesk, waitForDesk } from "./view-fixture.mjs";
import { selectionOutline } from "./selection-outline.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("row", process.argv[2]);
const server = await suite.serve(process.argv[3]);
let edge;
let checks = 0;
const same = (...values) => (checks++, assert.deepEqual(...values));
const store = "selecta-desktop.browser.2";
try {
  edge = await suite.open();
  const { call, evaluate: e, shot } = edge.page;
  await installDesk(
    call,
    mock +
      `
    if(ask.has("oneList"))catalog.playlists.length=1;
  `,
  );
  const motion = (value) =>
    call("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value }],
    });
  await motion("reduce");
  const until = waitForDesk(edge, { log: true });
  const open = async (query, keep = false) => {
    // The old page saves its panes on the way out, so clear them on the way in.
    const added = await call("Page.addScriptToEvaluateOnNewDocument", {
      source: keep ? "" : `localStorage.removeItem("${store}")`,
    });
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?empty${query}`,
    });
    await until(`!!document.querySelector("#sources-0 [data-source=all]")`);
    if (query.includes("linked"))
      await until(`document.querySelectorAll("[data-track]").length>3`);
    await call("Page.removeScriptToEvaluateOnNewDocument", added);
    await delay(400);
  };
  const linked = "&linked&clean&more&own";
  const party = async (count) => {
    await open(linked + "&people=" + count);
    await e("sharePeople()");
    await until("lent.length===0");
    await delay(200);
  };
  const width = async (px) => {
    await e(`(()=>{document.querySelector("#try")?.remove();const s=document.createElement("style");s.id="try";
      s.textContent=".paneBody{--side:${px}px!important}";document.head.append(s)})()`);
    await delay(300);
  };
  const click = async (selector) => {
    await e(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await delay(150);
  };
  const pick = (key) => click(`#sources-0 .sourceRow [data-pick="${key}"]`);
  const alex = "room-dj:dj-2:Alex";
  const jonas = "room-dj:dj-4:Jonas";
  const codes = { ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27 };
  const press = async (key, modifiers = 0) => {
    const windowsVirtualKeyCode = codes[key] ?? key.toUpperCase().charCodeAt(0);
    const code = codes[key] ? key : "Key" + key.toUpperCase();
    for (const type of ["rawKeyDown", "keyUp"])
      await call("Input.dispatchKeyEvent", {
        type,
        key,
        code,
        modifiers,
        windowsVirtualKeyCode,
      });
    await delay(120);
  };
  const field = `document.querySelector("[data-id=list-search-0]")`;
  const type = async (text) => {
    await e(
      `(()=>{const i=${field};i.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,${JSON.stringify(text)});i.dispatchEvent(new Event("input",{bubbles:true}))})()`,
    );
    await delay(200);
  };
  const row = () =>
    e(
      `[...document.querySelectorAll("#sources-0 .sourceRow button")].map(b=>b.dataset.pick??b.textContent)`,
    );
  const at = () =>
    e(
      `document.querySelector('#sources-0 .sourceRow [aria-pressed="true"]')?.dataset.pick`,
    );
  // The rows from the heading in view on, without those under it.
  const seen = `(()=>{const n=document.querySelector("#sources-0"),end=n.getBoundingClientRect().bottom-(n.querySelector(".sourceEdge.bottom")?.offsetHeight??0);
    return [...n.querySelectorAll(".sourceItem")].filter(r=>{const b=r.getBoundingClientRect(),y=b.y+b.height/2;
      return y>=end||r.contains(document.elementFromPoint(b.x+b.width/2,y))})})()`;
  const rows = (n = 99) =>
    e(
      `${seen}.slice(0,${n}).map(r=>r.innerText.trim().replace(/\\s*\\n\\s*/g," | "))`,
    );
  const indents = () =>
    e(`${seen}.map(r=>r.textContent+" "+parseFloat(r.style.paddingLeft))`);
  const scrolled = (to) =>
    to === undefined
      ? e(`document.querySelector("#sources-0").scrollTop`)
      : e(`document.querySelector("#sources-0").scrollTop=${to}`).then(() =>
          delay(150),
        );
  const branch = (name) =>
    e(
      `[...document.querySelectorAll("#sources-0 .sourceBranch")].find(b=>b.textContent===${JSON.stringify(name)}).click()`,
    ).then(() => delay(150));
  const chosen = () =>
    e(
      `document.querySelector('#sources-0 [data-source][aria-pressed="true"]')?.dataset.source`,
    );
  const burst = async (...moves) => {
    const nav = moves.map(([op, value = 1]) => ({ op, side: 0, value }));
    await e(`void(snap.navigation=${JSON.stringify(nav)})`);
    await until("!snap.navigation");
    await delay(120);
  };
  const knob = (op, value) => burst([op, value]);
  const driven = (klass) =>
    e(
      `document.querySelector(".${klass}")?.closest("[data-pane]").dataset.pane`,
    );
  const sourceOption = async (on) => {
    await click("[data-id=menu-File]");
    await click("[data-id=settings]");
    await click("[data-id=settings-controller]");
    const box = "[data-id=controller-back-sources]";
    same(await e(`document.querySelector("${box}")?.checked`), !on);
    await click(box);
    same(await e(`document.querySelector("${box}").checked`), on);
    await click("[data-id=settings-back]");
  };

  const find = async (name) => {
    await press("k", 2);
    await until(`document.activeElement?.dataset.id==="quick-find"`);
    await call("Input.insertText", { text: name });
    await delay(200);
    await press("Enter");
    await until(
      `document.querySelector('#sources-0 [aria-pressed="true"][data-source]')?.textContent==="${name}"`,
    );
  };

  // A fresh profile can create its first playlist in Selecta.
  await open("");
  same(await row(), ["you", "history"]);
  same(await rows(2), ["Selecta | 0", "History"]);
  await click('#sources-0 [data-section="you"]');
  await until('!!document.querySelector("[data-id=playlist-name]")');

  // A single local list has the same Selecta mark in both places.
  await open("&linked&clean&more&oneList");
  await width(230);
  await click('#sources-0 [data-source="mine-1"]');
  same((await row()).slice(0, 3), ["you", "xml", "beatport"]);
  same((await rows()).slice(0, 2), ["Selecta | 1", "Friday night"]);
  for (const selector of ['[data-pick="you"]', '[data-section="you"]'])
    same(
      await e(
        `document.querySelectorAll('#sources-0 ${selector} [data-mark="selecta"] rect').length`,
      ),
      4,
    );
  same(
    await e(
      'document.querySelector("#sources-0").innerText.includes("Other copies")',
    ),
    false,
  );
  await shot("one-local-playlist");

  // Back skips the source row unless the DJ asks for it.
  await open(linked);
  await burst(["backview"], ["backview"]);
  same(await driven("controllerPane"), "0");
  await selectionOutline(edge.page, ".shelf.controllerPane");
  await burst(["backview"], ["backview"], ["browse"]);
  same(await driven("controllerPane"), "1");
  await knob("browsepress");
  same(await driven("controllerTree"), "1");
  await burst(["browsepress"], ["browsepress"]);
  same(await e("!!document.querySelector('[data-pane=\"1\"] .search')"), true);
  same(await e("sent.some(r=>r.change?.op==='select')"), false);
  same(await e("document.querySelectorAll('.shelf').length"), 2);
  await knob("view");
  await until("!document.querySelector('.shelf')");
  await knob("browsepress");
  await until("document.querySelectorAll('.shelf').length===2");
  await sourceOption(true);
  await open(linked);
  await click('#sources-0 [data-section="xml"]');
  const closedXml = () =>
    e(
      `document.querySelector('#sources-0 [data-section="xml"]').getAttribute("aria-expanded")`,
    );
  await burst(["backview"], ["backview"]);
  same([await driven("controllerSources"), await at()], ["0", "you"]);
  await burst(["browse"], ["browse"], ["browse", -1]);
  same(
    [await at(), await closedXml(), await chosen()],
    ["xml", "false", "all"],
  );
  await shot("source-knob");
  // The press and first turn can arrive together from the controller.
  await burst(["load"], ["browse"]);
  same([await driven("controllerTree"), await closedXml()], ["0", "true"]);
  same(await chosen(), "xml");
  const trackSearch = `document.querySelector('[data-pane="0"] .search input')`;
  await e(trackSearch + ".focus()");
  await call("Input.insertText", { text: "Track 00042" });
  await delay(220);
  await open(linked, true);
  same([await chosen(), await at()], ["xml", "xml"]);
  same(await e(trackSearch + ".value"), "Track 00042");
  await knob("backview");
  // The bar follows the cursor into the next source while still in playlists.
  await knob("browse", 11);
  same(await at(), "beatport");
  await knob("backview");
  same([await driven("controllerSources"), await at()], ["0", "beatport"]);
  await knob("browse", 8);
  same(await at(), "history");
  await burst(["backview"], ["browse"]);
  same(await driven("controllerPane"), "1");
  await knob("browsepress");
  same(await driven("controllerSources"), "1");
  await knob("load");
  same(await driven("controllerTree"), "1");
  // History is available even with no local playlists.
  await open("");
  await burst(["backview"], ["backview"], ["backview"]);
  same(await driven("controllerPane"), "0");
  await sourceOption(false);

  // Alone: every playlist of the DJ's own, then the next source.
  await open(linked);
  same(await row(), ["you", "xml", "beatport", "paths", "history"]);
  same(await at(), "you");
  const all = await rows();
  same(all.slice(0, 4), [
    ...["Selecta | 14", "Friday night", "Warm up", "Peak time"],
  ]);
  same(all.slice(14, 19), [
    ...["Requests", "Rekordbox | 600", "All Rekordbox", "Year 0", "Year 1"],
  ]);
  // The Vault adds exactly one shortcut. Keep the rest within the old height.
  const vault = await e(
    `document.querySelector("#sources-0 [data-source=vault]").getBoundingClientRect().height`,
  );
  same(vault, 22);
  const top = `document.querySelector("#sources-0 .sourcesWindow").getBoundingClientRect().top-document.querySelector("#sources-0").getBoundingClientRect().top`;
  const height = await e(
    top +
      "-(document.querySelector('#sources-0 .sourceEdge.top')?.offsetHeight??0)",
  );
  console.log("The first source starts at " + height + " px");
  same(height - vault <= 96, true);
  await shot("alone");

  // A click scrolls to a source. Only real folders indent.
  const buttonTop = () =>
    e(
      `document.querySelector('#sources-0 [data-pick="paths"]').getBoundingClientRect().y`,
    );
  const still = await buttonTop();
  await pick("xml");
  same(await at(), "xml");
  same((await indents()).slice(0, 4), [
    ...["Rekordbox600 0", "All Rekordbox 0", "Year 0 0", "Year 1 0"],
  ]);
  // The short last one comes up to the row too. No button moves.
  await pick("paths");
  same([await at(), (await rows())[0]], ["paths", "Folders"]);
  same(await buttonTop(), still);
  await shot("last");
  // The source in view is lit while the list scrolls, and its heading stays.
  await pick("xml");
  const from = await scrolled();
  await scrolled(from + 100);
  same([await at(), (await rows())[0]], ["xml", "Rekordbox | 600"]);
  await scrolled(from - 100);
  same([await at(), (await rows())[0]], ["you", "Selecta | 14"]);
  // Selecting a row below another source must keep it under the pointer.
  const chooseVisible = async (key) => {
    const spot = `(()=>{const b=document.querySelector('#sources-0 [data-source="${key}"]');const {x,y,width,height}=b.getBoundingClientRect();return {x:x+width/2,y:y+height/2}})()`;
    const point = await e(spot);
    const offset = await scrolled();
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    for (const type of ["mousePressed", "mouseReleased"])
      await call("Input.dispatchMouseEvent", {
        type,
        button: "left",
        clickCount: 1,
        ...point,
      });
    await until(
      `document.querySelector('#sources-0 [data-source="${key}"]')?.getAttribute("aria-pressed")==="true"`,
    );
    await delay(220);
    same([await scrolled(), await e(spot), await at()], [offset, point, "you"]);
  };
  await chooseVisible("xml");
  await branch("Year 0");
  await branch("Month 0");
  await scrolled(from - 64);
  await chooseVisible("rk-list-0");
  await branch("Month 0");
  await branch("Year 0");
  await scrolled(1e6);
  same(await at(), "history");
  await scrolled(0);
  same(await at(), "you");
  // The list slides into place, unless the DJ wants no motion.
  const slides = (key) =>
    e(
      `(async()=>{const n=document.querySelector("#sources-0");n.querySelector('.sourceRow [data-pick="${key}"]').click();await 0;await 0;
        return n.getAnimations({subtree:true}).filter(a=>a.constructor===Animation).length})()`,
    );
  same(await slides("xml"), 0);
  await motion("no-preference");
  same(await slides("paths"), 1);
  await motion("reduce");
  // A heading folds its source where it stands. Its button unfolds it.
  await pick("xml");
  await branch("Year 0");
  await branch("Month 0");
  await scrolled(from + 180);
  await click('#sources-0 [data-section="xml"]');
  same(await rows(2), ["Rekordbox | 600", "Beatport | 4"]);
  await pick("you");
  await pick("xml");
  same((await rows()).slice(0, 5), [
    ...["Rekordbox | 600", "All Rekordbox", "Year 0", "Month 0", "Set 0"],
  ]);
  // Folds are remembered for this pane, and not for the other.
  await branch("Month 0");
  await branch("Year 0");
  await click('#sources-0 [data-section="xml"]');
  await delay(200);
  await open(linked, true);
  const shut = (pane) =>
    e(
      `document.querySelector('#sources-${pane} [data-section="xml"]').getAttribute("aria-expanded")`,
    );
  same([await shut(0), await shut(1)], ["false", "true"]);
  await click('#sources-0 [data-section="xml"]');
  await pick("xml");

  // Arrows in the empty field and on the row, round the ends.
  await e(`${field}.focus()`);
  await press("ArrowRight");
  same(await at(), "beatport");
  same(await e(`document.activeElement===${field}`), true);
  await press("ArrowLeft");
  await press("ArrowLeft");
  same(await at(), "you");
  await e(
    `document.querySelector('#sources-0 .sourceRow [aria-pressed="true"]').focus()`,
  );
  await press("ArrowLeft");
  same(await at(), "history");
  same(await e("document.activeElement.dataset.pick"), "history");
  await press("ArrowLeft");
  same(await at(), "paths");
  // With text in it, the arrows belong to the text.
  await type("fri");
  await press("ArrowRight");
  await press("Escape");
  same(await at(), "paths");

  // Ctrl+K scrolls to what it opens, in a folded source too.
  await click('#sources-0 [data-section="paths"]');
  await pick("xml");
  await click('#sources-0 [data-section="xml"]');
  await find("Set 433");
  same(await at(), "xml");

  // The knob: a press on a source folds it, another unfolds it.
  await open("&linked&clean&own&more");
  const aimed = () =>
    e(
      `(()=>{const a=document.querySelector("#sources-0 .aimed");return a?.dataset.section??a?.textContent})()`,
    );
  await knob("backview");
  for (let i = 0; i < 16; i++) await knob("browse");
  same([await aimed(), await chosen()], ["xml", "mine-14"]);
  await shot("knob");
  await knob("load");
  await knob("browse");
  same(await aimed(), "beatport");
  await knob("browse", -1);
  await knob("load");
  await knob("browse");
  same(await chosen(), "xml");
  // Folders are on the way: a press opens one, and another closes it.
  await knob("browse", 4);
  same([await aimed(), await chosen()], ["Year 3", "xml"]);
  await knob("load");
  await knob("browse");
  same(await aimed(), "Month 0");
  // The library changes in the background. The knob stays where it is.
  await e("snap.generation++;snap.token++");
  await delay(400);
  await knob("load");
  await knob("browse");
  same([await aimed(), await chosen()], [undefined, "rk-list-180"]);
  await knob("browse", -1);
  same(await aimed(), "Month 0");
  await knob("load");
  same(await e(`!!document.querySelector("[data-source=rk-list-180]")`), false);
  await knob("browse", -5);
  same(await chosen(), "xml");
  // On to a name and back to the same list: its tracks still load.
  await knob("browse", -2);
  await knob("browse");
  await knob("browse", -1);
  same([await aimed(), await chosen()], [undefined, "mine-14"]);
  await knob("load");
  same(await e(`!document.querySelector(".controllerTree")`), true);
  await knob("load");
  // The fake desk refuses the track, so it did get as far as the deck.
  await until(
    `document.body.textContent.includes("Deck 1 cannot load a track right now")`,
  );

  // From the source an icon scrolled to, and from what Ctrl+K opened.
  await knob("backview");
  await pick("beatport");
  await knob("browse");
  same(await chosen(), "beatport");
  await knob("browse", -1);
  same(await aimed(), "beatport");
  await find("Set 433");
  await knob("backview");
  await knob("browse");
  same([await aimed(), await chosen()], [undefined, "rk-list-434"]);

  // Three people: own playlists first.
  await party(3);
  await width(200);
  same(await row(), [
    ...["you", alex, "room-dj:dj-3:Mira", jonas],
    ...["xml", "beatport", "paths", "history"],
  ]);
  same((await rows()).slice(14, 18), [
    ...["Requests", "A | Alex | 17", "All tracks", "Warm up"],
  ]);
  await shot("room-three");
  await width(145);
  await shot("room-three-145");
  await width(200);
  await pick(alex);
  same((await indents()).slice(1, 9), [
    ...["All tracks 0", "Warm up 0", "Peak time 0", "Closers 0"],
    ...["After hours 0", "Rekordbox 0", "2026 8", "Set 1 16"],
  ]);
  await shot("friend");

  // A friend's exact name comes before the DJ's own that only contain it.
  await pick("xml");
  const place = await scrolled();
  await type("after hours");
  same(await rows(), [
    "A | After hours | Alex",
    "M | After hours | Mira",
    "J | After hours | Jonas",
  ]);
  await type("peak time");
  await shot("search");
  same((await rows())[0], "Peak time | Mine");
  await type("set 1");
  same(await rows(5), [
    ...["A | Set 1 | Alex", "M | Set 1 | Mira", "J | Set 1 | Jonas"],
    ...["Set 1 | Rekordbox", "A | Set 10 | Alex"],
  ]);
  // Found by folder: the folder is named.
  await type("year 3 180");
  same((await rows(1))[0], "Set 180 | Rekordbox · Year 3");
  const { nodes } = await call("Accessibility.getFullAXTree");
  const names = nodes
    .filter((n) => n.role?.value === "button")
    .map((n) => n.name?.value);
  same(names.includes("Set 180 · Rekordbox · Year 3"), true);
  same(names.includes("Alex") && names.includes("Rekordbox"), true);
  // Opening one and clearing goes back to where the DJ was.
  await press("Enter");
  same(await chosen(), "rk-list-180");
  await press("Escape");
  same([await at(), await scrolled()], ["xml", place]);
  // A source chosen during a search ends it.
  await type("set 1");
  await pick(jonas);
  same([await at(), await e(`${field}.value`)], [jonas, ""]);

  // Alex leaves from above the source in view. Nothing in it moves.
  await scrolled((await scrolled()) + 40);
  const before = [await rows(), await scrolled()];
  await e(`crew.shift()`);
  await until(`!document.querySelector('#sources-0 [data-pick="${alex}"]')`);
  same(await rows(), before[0]);
  same((await scrolled()) < before[1], true);
  // Another DJ takes that place in the room. They come after the others.
  await e(
    `crew.unshift({role:"dj-2",name:"Bea"});lend("dj-2",["All tracks"],["Bea's own"])`,
  );
  await until(
    `!!document.querySelector('#sources-0 [data-pick="room-dj:dj-2:Bea"]')`,
  );
  same((await row()).slice(1, 4), [
    "room-dj:dj-3:Mira",
    jonas,
    "room-dj:dj-2:Bea",
  ]);
  same([await at(), await rows()], [jonas, before[0]]);
  // Under the pointer nothing moves until it leaves.
  const { x, y } = await e(
    `(()=>{const r=document.querySelector('#sources-0 [data-pick="xml"]').getBoundingClientRect();return{x:r.x+9,y:r.y+9}})()`,
  );
  const point = (x, y) =>
    call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await point(x, y);
  await e(`crew.push({role:"dj-9",name:"Zoe"});lend("dj-9",["All tracks"])`);
  await until("lent.length===0");
  await delay(300);
  same((await row()).includes("room-dj:dj-9:Zoe"), false);
  await point(700, 700);
  await until(
    `!!document.querySelector('#sources-0 [data-pick="room-dj:dj-9:Zoe"],#sources-0 .moreSources')`,
  );

  // Eight people in a narrow list.
  await party(8);
  for (const px of [85, 110, 145, 200]) {
    await width(px);
    const seen = await row();
    for (const key of ["you", "xml"]) same(seen.includes(key), true);
    same(
      await e(
        `[...document.querySelectorAll("#sources-0 .sourceRow button")].every(b=>{const r=b.getBoundingClientRect(),n=document.querySelector("#sources-0").getBoundingClientRect();return r.right<=n.left+document.querySelector("#sources-0").clientWidth})`,
      ),
      true,
    );
    console.log(px + " px: " + seen.join(" "));
    await shot("room-eight-" + px);
  }
  await width(145);
  await click("#sources-0 .moreSources");
  await shot("room-eight-more");
  await click(`.sourceMenu [data-pick="${jonas}"]`);
  same([await at(), (await row()).includes(jonas)], [jonas, true]);
  await shot("room-eight-chosen");

  // An agent chooses by name, at the Play level.
  let asked = 0;
  const agent = async (route, input = {}) => {
    await e(
      `(()=>{window.agentSays=undefined;window.agentAsks=${JSON.stringify({ route, input: { level: "play", ...input } })};snap.agent_request=${++asked};snap.token++})()`,
    );
    await until("!!window.agentSays");
    const said = await e("window.agentSays");
    if (said.error) throw Error(said.error);
    await delay(150);
    return said.result;
  };
  await agent("act", {
    selector: "library.1.source.rekordbox",
    action: "click",
  });
  same(await at(), "xml");
  await agent("act", { selector: "library.1.source.more", action: "click" });
  await agent("act", { selector: "library.1.source.dj-9", action: "click" });
  same(await at(), "room-dj:dj-9:Noor");

  // Every source has a picture of its own, and its whole name as text.
  const every = linked + "&every&people=1";
  // Wide enough for all of them on one line. The list takes 35% of its pane.
  const screen = (deviceScaleFactor, width = 2800) =>
    call("Emulation.setDeviceMetricsOverride", {
      width,
      height: 900,
      deviceScaleFactor,
      mobile: false,
    });
  await screen(1);
  await open(every);
  await e("sharePeople()");
  await until("lent.length===0");
  await width(460);
  const keys = await row();
  same(keys.length, 17);
  const art = await e(
    `[...document.querySelectorAll("#sources-0 .sourceRow button svg")].map(s=>s.innerHTML)`,
  );
  same([art.length, new Set(art).size], [16, 16]);
  same(
    await e(
      `document.querySelectorAll('#sources-0 [data-pick="you"][aria-label="Selecta"] [data-mark="selecta"] rect').length`,
    ),
    4,
  );
  // Two letters say nothing. Only a person's initials are text.
  same(
    await e(
      `[...document.querySelectorAll("#sources-0 .sourceRow button")].map(b=>b.innerText.trim()).filter(Boolean)`,
    ),
    ["A"],
  );
  await shot("every");
  const full = await e(
    `[...document.querySelectorAll("#sources-0 .sourceRow button")].map(b=>b.getAttribute("aria-label"))`,
  );
  // The heading under the row, if its name is whole.
  const named = () =>
    e(
      `(()=>{const n=${seen}[0].querySelector(".sectionHead span[data-hint-clip]");return n&&n.scrollWidth<=n.clientWidth?n.textContent:null})()`,
    );
  // At 145 px the row folds, so the arrow keys choose there.
  for (const px of [460, 145]) {
    await width(px);
    await pick("you");
    await e(
      `document.querySelector('#sources-0 .sourceRow [aria-pressed="true"]').focus()`,
    );
    for (const [i, name] of full.entries()) {
      same(await at(), keys[i]);
      // The arrow leaves the longest name too little room at 145 px.
      if (px === 460) same(await named(), name);
      if (px === 460 || keys[i] === "itunes")
        await shot(`chosen-${px}-${i}-${keys[i].replace(/\W/g, "")}`);
      await press("ArrowRight");
    }
  }
  await width(200);
  // The name comes quickly, by mouse and by key, in both panes.
  const tip = `document.querySelector(".deckHint strong")?.textContent`;
  for (const pane of [0, 1]) {
    await e(`document.querySelector("#try")?.remove()`);
    await point(700, 890);
    await delay(200);
    const spot = await e(
      `(()=>{const r=document.querySelector('#sources-${pane} .sourceRow [data-pick="beatport"],#sources-${pane} .sourceRow [data-pick="xml"]').getBoundingClientRect();return{x:r.x+9,y:r.y+9}})()`,
    );
    const from = Date.now();
    await point(spot.x, spot.y);
    await until(`["Rekordbox","Beatport"].includes(${tip})`);
    const took = Date.now() - from;
    console.log("Hint after " + took + " ms");
    // The usual wait is 800 ms.
    same(took < 700, true);
    await shot("hint-" + pane);
  }
  await point(700, 890);
  await e(
    `document.querySelector('#sources-0 .sourceRow [aria-pressed="true"]').focus()`,
  );
  await press("ArrowLeft");
  await until(
    `${tip}===document.querySelector('#sources-0 .sourceRow [aria-pressed="true"]').dataset.hint`,
  );
  await shot("hint-key");
  // The list behind +N, with pictures and names.
  await width(145);
  await click("#sources-0 .moreSources");
  same(
    await e(
      `[...document.querySelectorAll(".sourceMenu button")].every(b=>b.querySelector("svg,.djAvatar")&&b.querySelector("b").textContent.length>2)`,
    ),
    true,
  );
  await shot("every-more");
  await press("Escape");
  await pick("xml");
  await e(
    `[...document.querySelectorAll("#sources-0 .sourceBranch")].find(b=>b.getAttribute("aria-expanded")==="false")?.click()`,
  );
  await delay(150);
  await e(
    `[...document.querySelectorAll("#sources-0 .sourceBranch")].find(b=>b.textContent==="Month 0"&&b.getAttribute("aria-expanded")==="false")?.click()`,
  );
  await delay(150);
  await click("#sources-0 [data-source=rk-list-0]");
  await until(`document.querySelectorAll(".referenceBadge").length>=2`);
  same(
    await e(
      `[...document.querySelectorAll("[data-pane='0'] .referenceBadge")].map(b=>b.querySelector("svg").dataset.mark+": "+b.textContent)`,
    ),
    ["beatport: Beatport link", "soundcloud: SoundCloud link"],
  );
  await shot("links");
  // As on a screen at 150% and 175%.
  for (const deviceScaleFactor of [1.5, 1.75]) {
    await screen(deviceScaleFactor);
    const at = "-" + deviceScaleFactor * 100;
    await width(460);
    await shot("every" + at);
    await e(
      `document.querySelector('#sources-0 .sourceRow [aria-pressed="true"]').focus()`,
    );
    for (const key of keys) {
      await pick(key);
      await shot("chosen" + at + "-" + key.replace(/\W/g, ""));
    }
    await point(700, 890);
    await delay(200);
    const r = await e(
      `(()=>{const r=document.querySelector('#sources-0 [data-pick="virtualdj"]').getBoundingClientRect();return{x:r.x+9,y:r.y+9}})()`,
    );
    await point(r.x, r.y);
    await until(`${tip}==="VirtualDJ"`);
    await shot("hint" + at);
    await point(700, 890);
    await width(145);
    await shot("every-narrow" + at);
    await click("#sources-0 .moreSources");
    await shot("every-more" + at);
    await press("Escape");
  }
  await screen(1, 1440);

  // The largest text: names whole, +N in line, and no row of its list cut.
  await open(every + "&text=225");
  await width(200);
  await pick("xml");
  same(await named(), "Rekordbox");
  same(
    await e(
      `(()=>{const mid=(q)=>{const r=document.querySelector("#sources-0 .sourceRow "+q).getBoundingClientRect();return r.y+r.height/2};return Math.abs(mid(".moreSources")-mid("[data-pick=xml]"))<1})()`,
    ),
    true,
  );
  await click("#sources-0 .moreSources");
  same(
    await e(
      `[...document.querySelectorAll(".sourceMenu button")].filter(b=>b.scrollHeight>b.clientHeight||b.querySelector("b").offsetHeight>b.clientHeight).length`,
    ),
    0,
  );
  await shot("large-text");
  await press("Escape");

  // A real picture once the People panel has fetched it.
  await e(`(()=>{const book=JSON.parse(localStorage.getItem("test.settings"));
    book.values["vrdex.pictures"]=true;
    localStorage.setItem("test.settings",JSON.stringify(book))})()`);
  await party(3);
  await width(200);
  same(await e(`!document.querySelector(".sourceRow img")`), true);
  await click("[data-id=room]");
  await until(`!!document.querySelector("#sources-0 .sourceRow img")`);
  await press("Escape");
  await shot("room-pictures");

  same(
    edge.logs.filter((l) => /exception|Error:/.test(l)),
    [],
  );
  console.log(checks + " checks passed. Pictures: " + suite.shots);
} finally {
  await suite.disconnectAndDiscard(edge, server);
}
