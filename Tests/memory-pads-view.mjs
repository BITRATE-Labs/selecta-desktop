// The Memory tab beside Hot Cue, in the built interface with a fake desk.
import assert from "node:assert/strict";
import console from "node:console";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { navigate, e, call, shot, until, install, dispose, size } =
  await openDesk("memory-pads");

// Fourteen cues on A, three on B, none on C. They are stored out of order.
function prepare() {
  const hz = 48000;
  const cue = (i, name, at, more) => ({
    key: "c" + i,
    name,
    at: Math.round(hz * at),
    slot: null,
    end: null,
    ...more,
  });
  const many = [
    cue(3, "Vocal", 44, { art: { ink: "sky", icon: "vocal" } }),
    cue(0, "", 11),
    cue(1, "Intro end", 22, { art: { ink: "mint", icon: "mark" } }),
    cue(2, "", 33, { end: hz * 35.5 }),
    cue(4, "Break", 88, { art: { ink: "violet", icon: "mark" } }),
    cue(5, "", 99),
    cue(6, "Long name for a drop", 121, { art: { ink: "gold", icon: "drop" } }),
    ...Array.from({ length: 7 }, (_, n) => cue(7 + n, "", 140 + n * 11)),
  ];
  const pads = [
    cue("h1", "First", 50, { slot: 0 }),
    cue("both", "Both", 60, { slot: 1, memory: true }),
  ];
  const song = (i) => snap.view.board.decks[i].id;
  catalog.local[song(0)] = {
    cues: [...many, pads[0]],
    hidden: [],
    pinned: [],
    styles: {},
  };
  catalog.local[song(1)] = {
    cues: [many[1], many[2], pads[1], pads[0]],
    hidden: [],
    pinned: [],
    styles: {},
  };
  catalog.jumps = [-1, 1, -4, 4, -16, 16, -64, 64];
  window.cueRequests = [];
  window.bankRequests = [];
  window.changed = () => {
    snap.token++;
    snap.generation++;
    window.dispatchEvent(new Event("desk-changed"));
  };
  window.setBank = (side, bank, page = 0) => {
    snap.pads.banks[side] = bank;
    snap.pads.pages[side] = page;
    snap.pads.chosen[side]++;
    changed();
  };
  const real = __TAURI_INTERNALS__.invoke;
  __TAURI_INTERNALS__.invoke = async (cmd, a) => {
    const req = a?.req;
    if (req?.cmd === "library") return structuredClone(await real(cmd, a));
    if (req?.cmd === "bank") {
      bankRequests.push(req);
      setBank(req.side, req.bank, req.page);
      return null;
    }
    if (req?.cmd === "control" && ["play", "pause"].includes(req.change.op)) {
      snap.view.board.decks[req.change.side].playing = req.change.op === "play";
      cueRequests.push(req.change.op);
      changed();
      return null;
    }
    if (req?.cmd === "binding") {
      const closed = { action: req.action, target: "", ticket: 1 };
      return {
        ports: [],
        bindings: {},
        factory: {},
        flx: [],
        session: req.action === "close" ? null : closed,
      };
    }
    if (req?.cmd !== "cues") return real(cmd, a);
    const d = snap.view.board.decks[req.side];
    const mine = (catalog.local[d.id] ??= {
      cues: [],
      hidden: [],
      pinned: [],
      styles: {},
    });
    cueRequests.push(req.action + (req.key ? ":" + req.key : ""));
    if (req.action === "go")
      d.pos = mine.cues.find((c) => c.key === req.key).at;
    if (req.action === "memory")
      mine.cues.push(cue("new" + mine.cues.length, "", d.pos / hz));
    if (req.action === "put")
      for (const { key, now } of req.puts) {
        const old = mine.cues.find((c) => c.key === key);
        mine.cues = mine.cues.filter((c) => c !== old);
        if (now) mine.cues.push({ ...old, memory: now.memory, slot: now.pad });
      }
    changed();
    return req.action === "put" ? req.puts : null;
  };
  window.by = (id) => document.querySelector('[data-id="' + id + '"]');
  window.bankOn = (i) => by("pad-mode-" + i).closest(".bank");
  window.tab = (i, k) => bankOn(i).querySelector('[data-bank="' + k + '"]');
  window.texts = (i) =>
    [...bankOn(i).querySelectorAll(".memoryPad span")].map(
      (x) => x.textContent,
    );
  window.tap = (el) =>
    el.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        isPrimary: true,
        button: 0,
      }),
    );
  window.near = (i, kind) =>
    bankOn(i).querySelector('[data-near="' + kind + '"] span')?.textContent;
  // Anything cut off at the edge of its tab, its pad or the bank.
  window.clipped = () =>
    [...document.querySelectorAll(".bank")].flatMap((bank) => {
      const box = bank.getBoundingClientRect();
      const bad = [];
      for (const b of bank.querySelectorAll(
        ".bankTab,.moreBanks,.padPage,.bankOptions,.bankKeys button",
      )) {
        const r = b.getBoundingClientRect();
        if (!r.width) continue;
        if (
          r.left < box.left - 1 ||
          r.right > box.right + 1 ||
          r.bottom > box.bottom + 1
        )
          bad.push([b.dataset.id ?? b.className, "outside"]);
        const label = [...b.querySelectorAll("span")].find(
          (s) => s.offsetWidth,
        );
        // A long name may end early, a time never.
        const time = b.closest(".memoryPad") && /^[\d:]+$/.test(b.innerText);
        if (time) {
          const text = document.createRange();
          text.selectNodeContents(label);
          const t = text.getBoundingClientRect();
          if (t.left < r.left - 0.1 || t.right > r.right + 0.1)
            bad.push([b.innerText, r.width, t.width]);
        }
        // A name that does not fit ends in an ellipsis, not in half a letter.
        if (
          b.closest(".memoryPad") &&
          label?.scrollWidth > label?.clientWidth &&
          getComputedStyle(label).textOverflow !== "ellipsis"
        )
          bad.push([b.innerText, "cut"]);
        if (!b.matches(".bankTab")) continue;
        const l = label?.getBoundingClientRect();
        if (!l || l.left < r.left - 0.6 || l.right > r.right + 0.6)
          bad.push([b.dataset.bank, label?.textContent, r.width, l?.width]);
      }
      return bad;
    });
}

const pins = ["jump", "hot", "memory", "loop", "sampler"];
const memory = (i) => e(`tab(${i},"memory").click()`);
const ready = (decks) =>
  until(
    `document.querySelectorAll(".bank").length===${decks}&&!!tab(0,"memory")`,
  );
const requests = (list) =>
  until(
    `JSON.stringify(cueRequests)===${JSON.stringify(JSON.stringify(list))}`,
  );
const reset = () => e("void (cueRequests.length=0)");

async function list() {
  await size(1920, 1080);
  await navigate("library=18&decks=4");
  await ready(4);
  assert.deepEqual(
    await e(
      "[...bankOn(0).querySelectorAll('.bankTab')].map(x=>x.dataset.bank)",
    ),
    pins,
  );
  for (const i of [0, 1, 2]) await memory(i);
  await until("texts(0).length===7");
  // In time order with the name or else the time, hot cues left out.
  await e("bankOn(0).querySelector('.padPage').click()");
  assert.deepEqual(await e("texts(1)"), ["00:11", "Intro end", "Both"]);
  assert.deepEqual(await e("texts(2)"), []);
  assert.equal(
    await e("bankOn(2).querySelectorAll('.bankKeys button').length"),
    1,
    "An empty list shows only the button that saves one",
  );
  // The hardware keeps its mode.
  assert.deepEqual(await e("[snap.pads.banks[0],bankRequests.length]"), [
    "jump",
    0,
  ]);
  await until("bankOn(0).querySelector('.padPage').textContent==='2'");
  assert.equal(await e("texts(0).length"), 7);
  await e("bankOn(0).querySelector('.padPage').click()");
  await until("texts(0)[1]==='Intro end'");
  assert.deepEqual(
    await e("texts(0)"),
    [
      "00:11",
      "Intro end",
      "00:33",
      "Vocal",
      "01:28",
      "01:39",
      "Long name for a drop",
    ].map((x) => (x === "01:28" ? "Break" : x)),
  );
  assert.deepEqual(await e("[near(0,'current'),near(0,'next')]"), [
    "00:33",
    "Vocal",
  ]);
  // The page follows a deck that runs past it.
  await e("snap.view.board.decks[0].pos=48000*145;changed()");
  await until("near(0,'next')==='02:31'");
  await shot("four-decks");
}

async function calls() {
  await e("snap.view.board.decks[0].pos=48000*40;changed()");
  await until("near(0,'next')==='Vocal'");
  await reset();
  await e("tap(by('memory-0-4'))");
  await requests(["go:c4"]);
  await until("near(0,'current')==='Break'");
  await reset();
  await e("snap.view.board.decks[0].playing=true;changed()");
  await until("by('memory-0-1').dataset.hint.startsWith('Pause at Intro end')");
  await e("tap(by('memory-0-1'))");
  await requests(["pause", "go:c1"]);
  await until(
    "near(0,'current')==='Intro end'&&!snap.view.board.decks[0].playing",
  );
  // The controller's pad modes take the tab back.
  await e("setBank(0,'hot')");
  await until("tab(0,'hot').ariaPressed==='true'&&!texts(0).length");
  await memory(0);
  await until("texts(0).length===7");
  await e("tab(0,'hot').click()");
  await until("tab(0,'hot').ariaPressed==='true'");
}

// Looking at Memory and back leaves the controller's page alone.
async function back() {
  await e("setBank(0,'hot',1)");
  await until("by('page-0').textContent==='2'");
  await memory(0);
  await until("texts(0).length===7");
  await e("bankRequests.length=0;tab(0,'hot').click()");
  await until("tab(0,'hot').ariaPressed==='true'");
  assert.deepEqual(await e("[snap.pads.pages[0],bankRequests.length]"), [1, 0]);
}

// Hot Cue on the controller shows Hot Cue, also when the pads were on it.
async function again() {
  await e("setBank(0,'hot')");
  await until("by('page-0')?.textContent==='1'");
  await memory(0);
  await until("texts(0).length===7");
  await e("setBank(0,'hot')");
  await until("tab(0,'hot').ariaPressed==='true'&&!texts(0).length");
}

async function follows() {
  const pointer = (x, y) =>
    call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  const at = (seconds) =>
    e(`snap.view.board.decks[0].pos=48000*${seconds};changed()`);
  const turn = "bankOn(0).querySelector('.padPage')";
  await pointer(5, 5);
  await memory(0);
  await at(40);
  await until("near(0,'next')==='Vocal'");
  // Another track opens at the deck's place, whatever page was open.
  await e(`${turn}.click()`);
  await until("texts(0)[0]==='02:20'");
  await e(`(()=>{const d=snap.view.board.decks[0];
    catalog.local[snap.view.board.decks[3].id]=catalog.local[d.id];
    window.first=d.id;
    d.id=snap.view.board.decks[3].id;d.rev++;d.pos=0;changed()})()`);
  await until("near(0,'next')==='00:11'");
  // A page that the deck left under the pointer catches up afterwards.
  const [x, y] = await e(
    "(()=>{const r=by('memory-0-1').getBoundingClientRect();return [r.x+9,r.y+9]})()",
  );
  await pointer(x, y);
  await until("bankOn(0).matches(':hover')");
  await at(145);
  await until("snap.view.board.decks[0].pos===48000*145&&!near(0,'next')");
  assert.equal(await e("texts(0)[0]"), "00:11");
  await pointer(5, 5);
  await until("near(0,'next')==='02:31'");
  // A page that the DJ turned stays.
  await e(`${turn}.click()`);
  await until("texts(0)[0]==='00:11'");
  await pointer(x, y);
  await until("bankOn(0).matches(':hover')");
  await pointer(5, 5);
  await until("!bankOn(0).matches(':hover')");
  assert.equal(await e("texts(0)[0]"), "00:11");
  await e("snap.view.board.decks[0].id=first;changed()");
  await at(40);
  await until("near(0,'next')==='Vocal'");
  // Opening the tab shows the deck's place, also with the pointer there.
  await e("setBank(0,'hot')");
  await until("!texts(0).length");
  await pointer(x, y);
  await until("bankOn(0).matches(':hover')");
  await at(145);
  await until("bankOn(0).closest('.deck').innerText.includes('02:25')");
  await memory(0);
  await until("texts(0).length===7");
  assert.equal(await e("near(0,'next')"), "02:31");
  await pointer(5, 5);
  await at(40);
  await until("near(0,'next')==='Vocal'");
}

// MIDI mapping offers the real pads and one place to save a memory cue.
async function mapping() {
  const count = (name) =>
    `document.querySelectorAll('.mapPick[data-id^="target-a.${name}"]').length`;
  await memory(0);
  await until("texts(0).length===7");
  await e("by('map-decks').click()");
  await until("!!document.querySelector('.mapPick')");
  await shot("mapping");
  assert.deepEqual(await e(`[${count("padhold")},${count("memory")}]`), [8, 1]);
  await e("by('learn-done').click()");
  await until("texts(0).length===7");
}

async function edits() {
  await reset();
  await e("tap(by('memory-2-7'))");
  await requests(["memory"]);
  await until("texts(2).join()==='00:42'");
  await reset();
  await e("by('memory-remove-2-0').click()");
  await until("!!by('confirm-remove-marker')");
  await shot("remove");
  assert.deepEqual(await e("cueRequests"), []);
  await e("by('confirm-remove-marker').click()");
  await until("!texts(2).length");
  // A cue on a pad as well keeps its pad.
  await e("by('memory-remove-1-2').click()");
  await until("!!by('confirm-remove-marker')");
  await e("by('confirm-remove-marker').click()");
  await until("texts(1).length===2");
  assert.equal(
    await e(
      "catalog.local[snap.view.board.decks[1].id].cues.find(c=>c.key==='cboth').slot",
    ),
    1,
  );
}

async function foreignDeck() {
  await e(`joinRoom();
    const d=snap.view.board.decks[1];
    snap.room.group.decks[1]={id:d.id,rev:d.rev,title:"Late Signal",artist:"",key:"4A",frames:d.length,cue:0,drop:0,cue_source:"dj-2",focus:0,waiting:false,incomplete:false,failed:false,waiting_on:[],prepared:1,pages:1,available:[0,1],deck_cues:{saved:[[48000*60,null,null],[48000*11,null,null],[48000*50,0,null]]}};
    changed()`);
  await until("by('memory-1-0')?.disabled");
  assert.deepEqual(
    await e(
      "[...bankOn(1).querySelectorAll('.bankKeys button')].map(b=>b.disabled&&b.className!=='memoryRemove')",
    ),
    [true, true, true],
  );
}

async function customised() {
  const store = (tabs) =>
    e(
      `(()=>{const s=JSON.parse(localStorage["test.settings"]);s.values["decks.padTabs"]=${JSON.stringify(tabs)};localStorage["test.settings"]=JSON.stringify(s);localStorage.removeItem("selecta.memoryPads")})()`,
    );
  await store(["hot", "sampler"]);
  await navigate("library=18&decks=4&custom");
  await until(
    "!!document.querySelector('.bankTab')&&location.search.includes('custom')",
  );
  const tabs =
    "[...bankOn(0).querySelectorAll('.bankTab')].map(x=>x.dataset.bank)";
  assert.deepEqual(await e(tabs), ["hot", "sampler", "jump"]);
  await e(
    "(()=>{const x=by('pad-mode-0');x.value='memory';x.dispatchEvent(new Event('change',{bubbles:true}))})()",
  );
  await until("texts(0).length===7");
  assert.deepEqual(await e(tabs), ["hot", "sampler", "memory"]);
  await store(pins);
}

async function sizes() {
  for (const [decks, w, h, text] of [
    [2, 1920, 1080, 100],
    [2, 1366, 768, 100],
    [2, 1366, 768, 150],
    [4, 1366, 768, 100],
    [4, 1366, 768, 175],
    [4, 1024, 640, 100],
    [2, 760, 432, 100],
    [2, 760, 432, 175],
    [4, 760, 432, 100],
    [4, 760, 432, 150],
    [4, 760, 432, 175],
    [6, 1920, 1080, 100],
    [6, 1920, 1080, 175],
    [8, 1920, 1080, 100],
    [8, 1920, 1080, 175],
    [8, 1366, 768, 100],
  ]) {
    await size(w, h);
    await navigate(`library=18&decks=${decks}&text=${text}`);
    await until(
      `location.search.includes("decks=${decks}&text=${text}")&&document.querySelectorAll(".bank").length>=2`,
    );
    await e(
      "void [0,1,2].forEach(i=>by('pad-mode-'+i)&&tab(i,'memory').click())",
    );
    await until("texts(0).length===7");
    await e("bankOn(0).querySelector('.memoryTime').textContent='12:34'");
    const bad = await e("clipped()");
    await shot(["size", decks, w, text].join("-"));
    console.log(decks, w, text, JSON.stringify(bad));
    assert.deepEqual(bad, []);
    if (w === 1366 && text === 100 && decks < 8) {
      // Names as large as on the hot cue pads, each behind its sign.
      await e("tab(1,'hot').click()");
      await until("!!bankOn(1).querySelector('.assigned span')");
      const [name, hot, sign] = await e(`(()=>{
        const size=(i,s)=>parseFloat(getComputedStyle(bankOn(i).querySelector(s)).fontSize);
        return [size(0,".memoryPad span"),size(1,".assigned span"),bankOn(0).querySelector(".cueSign").offsetHeight];
      })()`);
      assert.ok(name <= hot && sign > 10, [name, hot, sign].join());
    }
    // A click in the middle of a pad is always its cue, never Remove.
    assert.ok(
      await e(
        `(()=>{const p=by('memory-0-2');p.focus();const r=p.getBoundingClientRect();return p.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`,
      ),
    );
  }
}

async function wide() {
  const press = async (id) => {
    await until(`!!by("${id}")`);
    await e(`by("${id}").click()`);
  };
  await size(3840, 2160);
  await navigate("library=18&decks=2&wide");
  await ready(2);
  for (const id of ["viewPrefs", "options-Decks", "pref-widePads", "doneView"])
    await press(id);
  const list = (i) =>
    `[...document.querySelectorAll(".quickBank.memory")][${i}]`;
  await e("void [0,1].forEach(i=>tab(i,'jump').click())");
  await until(`${list(0)}?.querySelectorAll(".memoryPad span").length===7`);
  await shot("wide");
  // A mode appears once: beside Play or among the extra pads.
  await memory(0);
  await until(
    "texts(0).length===7&&document.querySelectorAll('.quickBank.memory').length===1",
  );
  await until(
    "bankOn(0).closest('.instruments').querySelectorAll('.quickBank').length===3",
  );
  await shot("wide-memory");
  await reset();
  await e(`tap(${list(0)}.querySelectorAll(".memoryPad > button")[0])`);
  await requests(["go:c0"]);
  await press("viewPrefs");
  await press("options-Decks");
  await press("pref-widePads");
  await press("doneView");
}

async function light() {
  await e(
    `(()=>{const s=JSON.parse(localStorage["test.settings"]);s.values["display.theme"]="light";localStorage["test.settings"]=JSON.stringify(s)})()`,
  );
  await size(1920, 1080);
  await navigate("library=18&decks=4&light");
  await until(
    "location.search.includes('light')&&document.querySelectorAll('.bank').length===4",
  );
  await e("void [0,1].forEach(i=>tab(i,'memory').click())");
  await until("texts(0).length===7");
  // The button that removes a cue covers nothing until the pointer is there.
  assert.equal(await e("by('memory-remove-0-2').offsetWidth"), 0);
  await e("by('memory-0-2').focus()");
  await until("by('memory-remove-0-2').offsetWidth===16");
  await e(
    "snap.view.board.decks[1].loop_in=48000*22;snap.view.board.decks[1].pos=48000*23;changed()",
  );
  await shot("light");
}

try {
  await install(mock + `if(catalog)(${prepare})();`);
  await list();
  await calls();
  await back();
  await again();
  await follows();
  await mapping();
  await edits();
  await foreignDeck();
  await customised();
  await sizes();
  await wide();
  await light();
  console.log("Memory tab: order, pages, calls, save, remove and sizes passed");
} finally {
  await dispose();
}
