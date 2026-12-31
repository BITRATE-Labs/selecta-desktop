// Shortcuts in the menus, the Settings key, the four stem buttons, Play all, Stop all
// and Unload all, and the library sliding in and out, in the real UI with a
// fake desk in headless Edge. Run `npm run build` first.
// Usage: node Tests/window-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, openWindow } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("window", process.argv[2]);
// Playing decks with a waveform, and a count of what the lanes draw.
const moving = `
const plain=__TAURI_INTERNALS__.invoke;
__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
  if(cmd!=="transport_view")return plain(cmd,a);
  const at=Math.round(performance.now()*48);
  return {at,load:[12,31],levels:snap.view.levels,decks:snap.view.board.decks.map(d=>({id:d.id,rev:1,pos:d.pos+(d.playing?at:0),speed:d.playing?1:0,remaining:0,loop_in:0,loop_out:0,starts:1}))};
};
// The lanes are drawn in a worker: it says when it did.
const lanes=window.lanes=[];new BroadcastChannel("lanes").onmessage=e=>lanes.push(e.data);
const orders=window.testOrder={requests:0,active:0,hold:false,held:0};
const Plain=Worker;window.Worker=class extends Plain{constructor(url,options){
  const sort=options?.name==="Track order";
  super(sort?url:URL.createObjectURL(new Blob(['import "'+new URL(url,location)+'";const c=new BroadcastChannel("lanes"),p=OffscreenCanvasRenderingContext2D.prototype,d=p.drawImage;let last=0;p.drawImage=function(...a){const at=performance.timeOrigin+performance.now();if(at-last>4)c.postMessage(last=at);return d.apply(this,a)}'],{type:"text/javascript"})),options);
  if(sort){
    orders.active++;this.sorting=true;
    this.addEventListener("message",event=>{
      if(orders.hold){orders.held++;event.stopImmediatePropagation()}
    })
  }
}
postMessage(...args){
  if(this.sorting)orders.requests++;
  super.postMessage(...args)
}
terminate(){if(this.sorting){orders.active--;this.sorting=false}super.terminate()}};
// Every frame of one slide, and when the lanes were drawn in that time.
window.slide=async()=>{
  const start=performance.now(),rows=[];lanes.length=0;
  const opening=!document.querySelector(".crate");let mounted,usable,both,started;
  const watch=new MutationObserver(()=>{
    if(opening&&document.querySelector(".crate [data-track]")){
      mounted=Math.round(performance.now()-start);watch.disconnect()
    }
  });
  if(opening)watch.observe(document.querySelector("main"),{childList:true,subtree:true});
  let ended;const end=e=>{if(e.target.matches(".crate"))ended=true};addEventListener("transitionend",end);
  document.querySelector("[data-id=toggleLibrary]").click();
  await new Promise(ok=>{const step=()=>{const now=performance.now()-start,c=document.querySelector(".crate"),t=c&&getComputedStyle(c).transform;
    if(opening&&!rows.length)
      started=!!ended||!!c?.getAnimations().some(a=>a.transitionProperty==="transform");
    rows.push([Math.round(now),c?t==="none"?0:Math.round(+t.split(",")[5].slice(0,-1)):null,document.querySelector(".stacked").offsetHeight]);
    if(opening&&c&&both==null){
      const ready=[...c.querySelectorAll("[data-pane]")].filter(p=>{
        const track=p.querySelector("[data-track]"),r=track?.getBoundingClientRect();
        return r&&track.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
      }).length;
      if(ready&&usable==null)usable=Math.round(performance.now()-start);
      if(ready===2)both=Math.round(performance.now()-start);
    }
    (ended&&(!opening||both!=null))||now>30000?ok():requestAnimationFrame(step)};requestAnimationFrame(step)});
  watch.disconnect();
  await new Promise(ok=>setTimeout(ok,300));
  removeEventListener("transitionend",end);
  return {ended,rows,started,mounted,usable,both,lanes:lanes.map(t=>Math.round(t-performance.timeOrigin-start))}};`;
const session = await openWindow(suite);
try {
  const { server, edge, call, e, shot, size } = session;
  const until = async (test) => {
    for (let n = 0; n < 150; n++) {
      if (await e(test)) return delay(100);
      await delay(50);
    }
    await shot("window-timeout");
    throw Error("Timed out: " + test);
  };
  const open = async (query) => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html${query}`,
    });
    await until(
      `!!document.querySelector(".mixer")&&document.querySelectorAll("[data-track]").length>3`,
    );
    await delay(500);
  };
  const key = async (name, code, modifiers = 0) => {
    const press = { key: name, code, modifiers };
    await call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...press });
    await call("Input.dispatchKeyEvent", { type: "keyUp", ...press });
    await delay(150);
  };
  const click = (id) =>
    e(`document.querySelector('[data-id="${id}"]').click()`);
  const settings = `!!document.querySelector(".settingsPage")`;
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: mock + moving,
  });
  await size(1440, 900);
  await open("?library=60&playing");

  const early = 'document.querySelector("[data-id=live-entry]")';
  const drop = 'document.querySelector("[data-id=live-entry-drop]")';
  assert.equal(await e(early + '.getAttribute("aria-pressed")'), "false");
  assert.equal(await e(drop + '.getAttribute("aria-pressed")'), "true");
  await click("live-entry");
  await until(early + '.getAttribute("aria-pressed")==="true"');
  await click("live-entry");
  assert.equal(await e(drop + '.getAttribute("aria-pressed")'), "false");
  for (const [w, h] of [
    [1024, 720],
    [1280, 720],
    [1440, 900],
  ]) {
    await size(w, h);
    await delay(130);
    assert.ok(
      await e(
        `(()=>{
          const d=${drop},e=${early},l=document.querySelector('[data-id=live-load]');
          const left=d.getBoundingClientRect(),right=e.getBoundingClientRect();
          return Math.abs(l.getBoundingClientRect().right-left.left)<=1.1
            &&Math.abs(left.right-right.left)<1&&left.top===right.top
            &&right.right<=innerWidth&&right.height>0&&right.bottom<=innerHeight
            &&[d,e].every(b=>b.scrollWidth<=b.clientWidth+1);
        })()`,
      ),
    );
  }
  await click("live-load");
  await until("!" + early);
  await click("live-load");
  await until(early + '?.getAttribute("aria-pressed")==="true"');
  await click("live-entry-drop");
  await until(drop + '.getAttribute("aria-pressed")==="true"');

  await key("f", "KeyF", 2);
  await until("document.activeElement?.dataset.id==='quick-find'");
  await call("Input.insertText", { text: "search again" });
  await key("k", "KeyK", 2);
  assert.deepEqual(
    await e(
      "[document.activeElement.selectionStart,document.activeElement.selectionEnd,document.querySelectorAll('dialog[open]').length]",
    ),
    [0, 12, 1],
  );
  await e(
    "document.querySelector('dialog[open] .popHead button[aria-label=Close]').click()",
  );
  await until("!document.querySelector('dialog[open]')");
  // A native text menu is allowed. A waveform or an image gets no browser menu.
  assert.deepEqual(
    await e(`(()=>{
    const allowed=el=>el.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}));
    const dummy=document.createElement("img");
    document.body.append(dummy);
    dummy.addEventListener("contextmenu", e=>e.stopPropagation());
    const results=[allowed(document.querySelector("input[aria-label=Search]")),allowed(dummy),
      dummy.dispatchEvent(new Event("dragstart",{bubbles:true,cancelable:true}))];
    dummy.remove();return results
  })()`),
    [true, false, false],
  );

  // Ctrl and the comma, wherever that key is on the keyboard.
  await key(",", "Comma", 2);
  assert.ok(await e(settings), "opens");
  await key(",", "KeyM", 2);
  assert.ok(!(await e(settings)), "closes");
  await e(`document.querySelector("input[aria-label=Search]").focus()`);
  await key(",", "Comma", 2);
  assert.ok(await e(settings), "opens from a text field");
  assert.ok(
    await e(`document.activeElement.closest(".settingsPage,dialog")!=null`),
  );
  await key(",", "Comma", 2);
  await key("k", "KeyK", 2);
  await until(`!!document.querySelector(".quickFind")`);
  await key(",", "Comma", 2);
  assert.ok(!(await e(settings)), "not over another window");
  await call("Input.insertText", { text: "settings" });
  await delay(200);
  await shot("window-search-settings");
  assert.equal(
    await e(
      `document.querySelector('[data-id="quick-setting-settings"] kbd').textContent`,
    ),
    "Ctrl+,",
  );
  await click("quick-setting-settings");
  await until(settings);
  await key(",", "Comma", 2);
  // Not while a deck's Cue is held.
  const hold = (type) =>
    call("Input.dispatchKeyEvent", { type, key: "s", code: "KeyS" });
  await e("document.activeElement.blur()");
  await hold("rawKeyDown");
  await key(",", "Comma", 2);
  assert.ok(!(await e(settings)), "not while Cue is held");
  await hold("keyUp");

  // Keyboard navigation skips disabled items and wraps in both directions.
  await e(`document.querySelector('[data-id="menu-File"]').focus()`);
  for (const [name, menu, index] of [
    ["ArrowDown", "File", 0],
    ["ArrowUp", "File", -1],
    ["ArrowDown", "File", 0],
    ["ArrowLeft", "Help", 0],
    ["ArrowRight", "File", 0],
  ]) {
    await key(name, name);
    await until(
      `document.querySelector('[data-id="menu-${menu}"]').ariaExpanded === "true" &&
        document.activeElement === Array.from(document.querySelectorAll(".menuList button:enabled")).at(${index})`,
    );
  }
  await key("Escape", "Escape");
  await until(
    `!document.querySelector(".menuList") && document.activeElement.dataset.id === "menu-File"`,
  );

  // The menus name the same keys, in one column at the right.
  for (const [menu, wanted] of [
    ["File", { "Settings…": ["Ctrl+,", "Control+,"] }],
    ["Decks", { "Load selection on 1": ["1", "1"] }],
    [
      "Library",
      { "Search…": ["Ctrl+K", "Control+K"], "Find track": ["F", "F"] },
    ],
    ["Help", { "Keyboard shortcuts": ["?", "?"] }],
  ]) {
    await click("menu-" + menu);
    await until(`!!document.querySelector(".menuList")`);
    const rows = await e(
      `[...document.querySelectorAll(".menuList button")].flatMap(b=>{const k=b.querySelector("kbd");return k?[[[...b.childNodes].filter(n=>n.nodeType===3).map(n=>n.data).join(""),k.textContent,b.getAttribute("aria-keyshortcuts"),Math.round(k.getBoundingClientRect().right)]]:[]})`,
    );
    for (const [name, [shown, spoken]] of Object.entries(wanted))
      assert.deepEqual(
        rows.find((r) => r[0] === name)?.slice(1, 3),
        [shown, spoken],
        name,
      );
    assert.equal(new Set(rows.map((r) => r[3])).size, 1, menu + " column");
    await shot("window-menu-" + menu.toLowerCase());
    await click("menu-" + menu);
  }
  await key("?", "Slash", 8);
  await until(`!!document.querySelector(".keyNotes")`);
  const list = await e(`document.querySelector(".keyNotes").innerText`);
  for (const k of ["Ctrl+K", "Ctrl+,", "F", "?"])
    assert.ok(list.includes(k), k + " in " + list);
  await shot("window-shortcuts");
  await key("Escape", "Escape");
  await e(`document.querySelector("dialog[open] [aria-label=Close]")?.click()`);

  // The four stem buttons keep their place and size. Bass waits for Studio.
  const row = (i) =>
    e(
      `[...document.querySelectorAll('.quickParts [data-stem]')].filter(b=>b.dataset.id.startsWith("part-${i}-")).map(b=>[b.ariaLabel.split(" ")[0],b.disabled,b.innerText,b.getAttribute("aria-description")])`,
    );
  const places = (i) =>
    e(
      `[...document.querySelectorAll('.quickParts [data-stem]')].filter(b=>b.dataset.id.startsWith("part-${i}-")).map(b=>{const r=b.getBoundingClientRect();return [r.left,r.width]})`,
    );
  const names = ["Drums", "Vocal", "Instruments", "Bass"];
  const instant = (why) =>
    names.map((n) => [n, n === "Bass", "", n === "Bass" ? why : null]);
  assert.deepEqual(await row(0), instant("Studio unavailable"));
  const still = await places(0);
  await e(
    `void (snap.stems={available:true,decks:n8(i=>({id:id(i),rev:1,ready:[],preparing:i===0}))},snap.token++)`,
  );
  await delay(400);
  assert.deepEqual(await row(0), instant("Preparing"));
  assert.deepEqual(await row(2), instant("Not prepared"));
  await shot("window-stems-instant");
  await e(
    `void (snap.view.board.decks[0].detail={from:0,until:999},snap.token++)`,
  );
  await delay(400);
  assert.deepEqual(
    await row(0),
    names.map((n) => [n, false, "", null]),
  );
  assert.deepEqual(await places(0), still, "nothing moves");
  // Each button still sends the part it stood for: Inst without the bass.
  await e("void (sent.length=0)");
  for (const bit of [1, 2, 16, 8]) await click("part-0-" + bit);
  await click("part-2-4");
  await delay(300);
  assert.deepEqual(
    await e(`sent.map(r=>[r.change.side,r.change.op,r.change.value])`),
    [
      [0, "toggle_part", 1],
      [0, "toggle_part", 2],
      [0, "toggle_part", 16],
      [0, "toggle_part", 8],
      [2, "toggle_part", 4],
    ],
  );
  await e(
    `void (snap.view.board.decks[0].parts=19,snap.view.board.decks[0].detail=undefined,snap.token++)`,
  );
  await click("parts-0");
  await delay(400);
  const tools = await e(
    `document.querySelector(".partTools:popover-open").innerText`,
  );
  assert.ok(tools.includes("Bass is in Inst here"), tools);
  assert.ok(!/\bOther\b/.test(tools), tools);
  await shot("window-stems-panel");
  await key("Escape", "Escape");
  for (const [w, h] of [
    [1100, 720],
    [1920, 1080],
    [3840, 2090],
  ]) {
    await size(w, h);
    await delay(400);
    assert.deepEqual(
      (await row(1)).map((r) => [r[0], r[2]]),
      names.map((n) => [n, ""]),
    );
    await shot("window-" + w);
  }
  await size(1440, 900);

  // Play all works in both modes. Stop and Unload are Practice only.
  // All three affect only this DJ's decks, even with open control.
  const moves = `sent.map(r=>[r.change.side,r.change.op])`;
  await open("?library=60&playing");
  await e(
    `void (snap.view.board.decks.forEach(d=>d.owner="solo"),snap.view.board.sampler={mask:1,level:1},snap.token++)`,
  );
  await delay(400);
  await click("play-all");
  await until("window.lastStart?.decks.length===2");
  assert.deepEqual(await e("lastStart.decks.map(d=>d[0])"), [2, 3]);
  await e("void (lastStart = null)");
  await click("stop-all");
  await until("window.stops?.length === 1");
  assert.deepEqual(
    await e("stops[0].decks"),
    await e("[0,1,2,3].map(i=>[i,id(i),1])"),
  );
  assert.deepEqual(await e("[stops[0].sampler,stops[0].unload]"), [
    true,
    false,
  ]);
  assert.deepEqual(await e(moves), [], "stop is one transport press");
  await e("joinRoom()");
  await e(
    "void (snap.room.group.settings.open_control=true,snap.view.board.decks[0].playing=true,snap.view.board.decks[1].playing=true,snap.view.board.decks[2].owner='dj-1',snap.token++,sent.length=0)",
  );
  await delay(400);
  await shot("window-practice");
  await key("x", "KeyX");
  await until("window.mixPairs?.length === 1");
  assert.deepEqual(
    await e("mixPairs[0].decks"),
    await e("[0,1].map(i=>[i,id(i),1])"),
  );
  assert.deepEqual(await e("[mixPairs[0].action,mixPairs[0].on,sent.length]"), [
    "bass",
    1,
    0,
  ]);
  // Open control does not give Play all another DJ's stopped deck. Skip
  // decks already playing and pending audio, even beyond the visible pair.
  await e(`void (snap.view.board.decks[2].playing=false,
    snap.view.board.decks[3].playing=false,
    Object.assign(snap.view.board.decks[4],{owner:"dj-1",id:id(4),length:0}),
    Object.assign(snap.view.board.decks[7],{owner:"dj-1",id:id(7),length:48000,playing:false}),
    snap.token++)`);
  await delay(300);
  await click("play-all");
  await until("window.lastStart?.decks.length===2");
  assert.deepEqual(
    await e("lastStart.decks"),
    await e("[[2,id(2),1],[7,id(7),1]]"),
  );
  assert.deepEqual(await e(moves), [], "one coordinated start");
  await e(
    "void (snap.view.board.decks[4].id=blank,snap.view.board.decks[7].id=blank,snap.token++,sent.length=0)",
  );
  await delay(300);
  assert.equal(
    await e(`document.querySelector('[data-id="room"]').dataset.hint`),
    "Hosted by Selecta",
  );
  await click("unload-all");
  await until("window.stops.length === 2");
  assert.deepEqual(
    await e("stops[1].decks"),
    await e("[[0,id(0),1],[2,id(2),1]]"),
  );
  assert.deepEqual(await e("[stops[1].sampler,stops[1].unload]"), [
    false,
    true,
  ]);
  assert.deepEqual(
    await e(moves),
    [],
    "paused before eject inside the same command",
  );
  // One playing deck, in a room: ask first, unless Shift is held.
  const ejecting = `!!document.querySelector(".liveEject")`;
  const one = "[[0,id(0),1]]";
  await click("eject0");
  await until(ejecting);
  await shot("eject-playing");
  assert.equal(await e("stops.length"), 2, "asks first");
  await click("cancel-eject-0");
  await until("!" + ejecting);
  await click("eject0");
  await click("confirm-eject-0");
  await until("stops.length === 3");
  assert.deepEqual(await e("stops[2].decks"), await e(one));
  assert.equal(await e("stops[2].unload"), true);
  await e(
    `void document.querySelector("[data-id=eject0]").dispatchEvent(new MouseEvent("click",{bubbles:true,shiftKey:true}))`,
  );
  await until("stops.length === 4");
  assert.deepEqual(await e("stops[3].decks"), await e(one));
  assert.equal(await e(ejecting), false);
  // The DJ's own choice skips the question, until another DJ is here.
  await e("void (snap.deck_settings.live_eject=true,snap.token++)");
  await delay(300);
  await click("eject0");
  await until(ejecting);
  await click("cancel-eject-0");
  await e(
    "void (window.others=snap.room.group.people.splice(1),others[0].access='listener',snap.room.group.people.push(others[0]),snap.token++)",
  );
  await delay(300);
  await click("eject0");
  await until("stops.length === 5");
  assert.equal(await e(ejecting), false);
  await e(
    "void (others[0].access='member',snap.deck_settings.live_eject=false,snap.token++)",
  );
  await delay(300);
  await click("toolbar-performance");
  await until(`!document.querySelector("[data-id=stop-all]")`);
  assert.ok(await e(`!!document.querySelector("[data-id=play-all]:enabled")`));
  assert.ok(!(await e(`!!document.querySelector("[data-id=unload-all]")`)));
  await click("play-all");
  await until("window.lastStart?.decks.length===1");
  assert.deepEqual(
    await e("lastStart.decks"),
    await e("[[2,snap.view.board.decks[2].id,1]]"),
  );
  await e("void (snap.checking[2]=true,snap.token++)");
  await until('document.querySelector("[data-id=play-all]").disabled');
  await click("toolbar-practice");

  // A hardware lock on the second EQ must also protect the first channel.
  await e('localStorage.removeItem("test.settings")');
  await open("?library=60&playing&locked");
  await e(
    "void (snap.view.board.decks.forEach(d=>d.owner='solo'),snap.midi_targets=['b.low'],snap.token++)",
  );
  await delay(400);
  await key("x", "KeyX");
  await until("document.body.innerText.includes('locked to hardware')");
  assert.deepEqual(await e("[window.mixPairs?.length??0,sent.length]"), [0, 0]);

  await e('localStorage.removeItem("test.settings")');

  // The lanes keep running while the library slides, also on a slow PC with a
  // 4K window. The decks take their new size before or after, not during.
  await size(3840, 2090);
  await open("?library=2000&playing");
  const ordered = `!testOrder.active && [...document.querySelectorAll(".crate [data-pane]")].filter(p=>p.querySelector("[data-track]")).length===2`;
  await until(ordered);
  const initialSorts = await e("testOrder.requests");
  assert.ok(initialSorts > 0, "large collections sort in a worker");
  await call("Emulation.setCPUThrottlingRate", { rate: 4 });
  await delay(1500);
  for (const way of ["out", "in", "out", "in"]) {
    const { ended, rows, lanes, started, mounted, usable, both } =
      await e("slide()");
    assert.ok(ended, "it slides " + way);
    if (way === "in") {
      assert.ok(started, "the opening slide starts on the first frame");
      assert.ok(
        usable >= mounted,
        "first track accepts a click after mounting",
      );
      assert.ok(both >= usable, "both panes have a reachable track");
      console.log(
        `Library in, processor slowed 4 times: first track mounted at ${mounted} ms, reachable at ${usable} ms, both panes at ${both} ms`,
      );
    }
    const below = Math.max(...rows.map(([, y]) => y ?? 0));
    const moving = rows.filter(([, y]) => y > 0 && y < below);
    // On a busy PC one frame can last the whole slide. So only print the gap.
    if (!moving.length) continue;
    assert.equal(
      new Set(moving.map((r) => r[2])).size,
      1,
      "the decks keep their size while it slides " + way,
    );
    const [from, to] = [moving[0][0], moving.at(-1)[0]];
    const drawn = lanes.filter((t) => t >= from - 20 && t <= to + 20);
    const gap = Math.max(...drawn.slice(1).map((t, n) => t - drawn[n]));
    console.log(
      `Library ${way}, processor slowed 4 times: moves from ${from} to ${to} ms after the press, lanes drawn ${drawn.length} times, at most ${gap} ms apart`,
    );
  }
  await call("Emulation.setCPUThrottlingRate", { rate: 1 });
  await until(ordered);
  assert.equal(
    await e("testOrder.requests"),
    initialSorts,
    "reopening the same collection reuses its completed order",
  );
  // Halfway, and pressed again halfway: it turns round where it is.
  await size(1440, 900);
  await delay(500);
  for (const way of ["out", "in"]) {
    await e(
      `new Promise(ok=>{document.querySelector("[data-id=toggleLibrary]").click();const look=()=>{const a=document.querySelector(".crate")?.getAnimations()[0];if(!a)return requestAnimationFrame(look);a.pause();a.currentTime=60;requestAnimationFrame(()=>requestAnimationFrame(ok))};look()})`,
    );
    await shot("window-library-" + way);
    assert.deepEqual(
      await e(
        // The existing deck playback lights run independently of the slide.
        "document.getAnimations().filter(a=>!(a.id==='sweepPlay' && a.effect.target.matches('.playGlint'))).map(a=>a.transitionProperty??a.animationName)",
      ),
      ["transform"],
    );
    await e(`document.querySelector(".crate").getAnimations()[0].play()`);
    await until(
      way === "in"
        ? `!document.querySelector(".crate").getAnimations().length`
        : `!document.querySelector(".crate")`,
    );
  }
  await click("toggleLibrary");
  await delay(60);
  await click("toggleLibrary");
  await until(
    `getComputedStyle(document.querySelector(".crate")).transform==="none"`,
  );
  // Changing pane counts leaves the mounted library in place and at rest.
  for (const [split, count, rows] of [
    ["one", 1, 1],
    ["splitY", 2, 2],
    ["quad", 4, 2],
    ["splitX", 2, 1],
  ]) {
    await click("panes-" + split);
    await until(
      `document.querySelectorAll(".crate [data-pane]").length===${count}`,
    );
    assert.deepEqual(
      await e(`[document.querySelector(".crate").getAnimations().length,
        Number(document.querySelector("main").dataset.paneRows ?? 1)]`),
      [0, rows],
    );
  }
  // F opens a closed library with its search ready, and shifts nothing.
  await click("toggleLibrary");
  await until(`!document.querySelector(".crate")`);
  await key("f", "KeyF");
  await delay(500);
  assert.deepEqual(
    await e(
      `[document.activeElement.ariaLabel,document.querySelector("main").scrollTop,document.scrollingElement.scrollTop,Math.round(document.querySelector("footer").getBoundingClientRect().bottom)]`,
    ),
    ["Search", 0, 0, 900],
  );
  await e("document.activeElement.blur()");
  // Without motion it is simply there or not.
  await call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await click("toggleLibrary");
  assert.equal(
    await e(
      `new Promise(ok=>requestAnimationFrame(()=>ok(!!document.querySelector(".crate"))))`,
    ),
    false,
  );
  await click("toggleLibrary");
  await until(`!!document.querySelector(".crate [data-track]")`);
  assert.deepEqual(
    await e(`(()=>{const c=document.querySelector(".crate");
      return [c.getAnimations().length,getComputedStyle(c).transform,c.inert]})()`),
    [0, "none", false],
  );
  // Withhold one worker reply and close before the sort is applied. The next open
  // must use the new direction and finish the interrupted work.
  const requests = await e("testOrder.requests");
  await e("testOrder.hold=true");
  await click("sort-title");
  await until(`testOrder.active===1 && testOrder.held===1`);
  await click("toggleLibrary");
  await until(`!document.querySelector(".crate") && !testOrder.active`);
  await e("testOrder.hold=false");
  await click("toggleLibrary");
  await until(ordered);
  assert.equal(await e("testOrder.requests"), requests + 2);
  assert.equal(
    await e(`document.querySelector("[data-id=sort-title]").dataset.sort`),
    "descending",
  );
  assert.deepEqual(edge.logs, []);
  console.log("Window checks passed. Pictures: " + suite.shots);
} finally {
  session.close();
}
