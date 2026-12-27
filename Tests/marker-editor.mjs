// Run after vite build. The real editor, waveform and keyboard handlers use
// an isolated profile, synthetic data and an in-memory desk.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openMarkerDesk } from "./marker-desk.mjs";

function fixture() {
  const k = id(0),
    hz = 48000;
  const cue = (key, name, seconds, slot = null) => ({
    key,
    name,
    at: hz * seconds,
    slot,
    end: null,
  });
  const mine = (catalog.local[k] = {
    cues: [cue("one", "First", 37, 0), cue("two", "Second", 39, 1)],
    hidden: [],
    styles: {},
  });
  const notes = {
    places: [cue("spot", "Place", 42)],
    on: { spot: { text: "A private line" }, one: { text: "CueSecret" } },
  };
  catalog.notes = { [k]: notes };
  const source = [
    cue("mem", "Verse", 43),
    cue("hot", "", 43, 11),
    cue("alt", "Other", 52, 0),
  ];
  catalog.linked.items[k] = {
    fields: {},
    cues: source,
    tempos: [],
    markers: [],
  };
  const drop = {
    at: hz * 40,
    kind: "drop",
    origin: "detected",
    bass_at: hz * 41,
  };
  songs[0].phrases = [drop];
  songs[0].primary_drop = drop.at;
  songs[0].marks.drop = snap.view.board.decks[0].marks.drop = drop.at;
  mine.phrases = [];
  snap.samples = [
    {
      index: 2,
      cut: { source: k, start: hz * 37, end: hz * 40 },
      marker: "one",
      name: "Sample",
    },
  ];
  window.requests = [];
  window.q = (s) => document.querySelector(s);
  window.by = (id) => q('[data-id="' + id + '"]');
  window.button = (text) =>
    [...document.querySelectorAll(".editorWorkspace button")].find(
      (b) => b.innerText.trim() === text,
    );
  window.input = () => q(".markerTitle input");
  window.last = () => requests.at(-1);
  function applyPut({ key, now: s }) {
    const remove = (c) => c.key !== key;
    delete notes.on[key];
    mine.cues = mine.cues.filter(remove);
    notes.places = notes.places.filter(remove);
    if (!s) return;
    if (s.note || s.hover) notes.on[key] = { text: s.note, hover: s.hover };
    if (source.some((c) => c.key === key)) {
      mine.hidden = mine.hidden.filter((x) => x !== key);
      if (s.hidden) mine.hidden.push(key);
      if (s.art) mine.styles[key] = s.art;
      else delete mine.styles[key];
    } else {
      s.at ??= snap.view.board.decks[0].pos;
      const dest = s.memory || s.pad != null ? mine.cues : notes.places;
      dest.push({
        key,
        at: s.at,
        end: s.end,
        slot: s.pad,
        name: s.name,
        art: s.art,
        memory: s.memory,
      });
    }
  }
  const real = __TAURI_INTERNALS__.invoke;
  __TAURI_INTERNALS__.invoke = async (cmd, a) => {
    if (cmd === "waveform") return new Uint8Array(6000).fill(80).buffer;
    const req = a?.req;
    if (req?.cmd === "library") return structuredClone(await real(cmd, a));
    if (req?.cmd === "sample_edit") {
      requests.push(req);
      return null;
    }
    if (req?.cmd !== "cues") return real(cmd, a);
    requests.push(req);
    if (window.fail) throw Error("Save failed");
    if (req.action === "phrases") {
      mine.phrases = req.phrases;
      mine.primary_drop = req.primary_drop;
      mine.phrase_anchor = req.phrase_anchor;
      songs[0].phrases = req.phrases.length
        ? req.phrases.flatMap((p) => (p.replacement ? [p.replacement] : []))
        : [drop];
      return null;
    }
    if (req.action !== "put") return null;
    for (const put of req.puts) applyPut(put);
    return req.puts;
  };
}

async function inspectOverview(read, until, agentView) {
  await until('q("[data-point=overview0]")?.dataset.bins');
  const point = (seconds, pointerType = "mouse", buttons = 0) =>
    read(`(() => {
      const wave = q("[data-point=overview0]");
      const box = wave.getBoundingClientRect();
      const width = wave.querySelector(".waveSurface").getBoundingClientRect().width;
      wave.dispatchEvent(new PointerEvent("pointermove", {
        bubbles: true, pointerType: "${pointerType}", buttons: ${buttons},
        clientX: box.left + wave.clientLeft + width * ${seconds} * 48000 / snap.view.board.decks[0].length,
        clientY: box.top + box.height / 2,
      }));
    })()`);
  const hint = 'q(".deckHint[role=tooltip]")';
  const before = await read("requests.length");
  await point(42);
  await until(hint + '?.textContent.includes("A private line")');
  assert.match(await read(hint + ".textContent"), /^Place/);
  assert.equal(await read(hint + '.hasAttribute("data-agent-secret")'), true);
  const controls = await agentView("ui");
  assert.match(controls, /deck\.1\.grid/);
  assert.doesNotMatch(controls, /A private line|CueSecret/);
  await point(37);
  await until(hint + '?.textContent.includes("CueSecret")');
  await point(150);
  await until("!" + hint);
  await point(42, "touch");
  await point(42, "mouse", 1);
  await delay(80);
  assert.equal(await read("!!" + hint), false);
  assert.equal(await read("requests.length"), before);
}

const { server, edge, discard } = await openMarkerDesk(
  "selecta-marker-editor-",
  process.argv[2],
);
try {
  const { call, evaluate: read, shot } = edge.page;
  const until = async (test) => {
    for (let i = 0; i < 100; i++) {
      if (await read("!!(" + test + ")")) return;
      await delay(40);
    }
    throw Error(
      "Timed out waiting for " +
        test +
        "\n" +
        (await read('q(".editorWorkspace")?.innerText')) +
        "\n" +
        edge.logs.join("\n"),
    );
  };
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: mock + ";(" + fixture.toString() + ")()",
  });
  const size = (width, height) =>
    call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  await size(1440, 900);
  await call("Page.navigate", {
    url: "http://127.0.0.1:" + server.address().port + "/index.html?library=1",
  });
  const click = async (expr) => {
    await until(expr + " && !" + expr + ".disabled");
    await read(expr + ".click()");
    await delay(40);
  };
  const id = (name) => click("by(" + JSON.stringify(name) + ")");
  const button = (name) => click("button(" + JSON.stringify(name) + ")");
  let asked = 0;
  async function agentView(route) {
    const command = JSON.stringify({ route, input: { level: "full" } });
    await read(
      "window.agentSays=undefined;window.agentAsks=" +
        command +
        ";snap.agent_request=" +
        ++asked +
        ";snap.token++",
    );
    await until("!!window.agentSays");
    const reply = await read("window.agentSays");
    assert.ok(reply.result, reply.error);
    return JSON.stringify(reply.result);
  }
  async function privateNotes() {
    for (const route of ["ui", "dialog"]) {
      const content = await agentView(route);
      assert.match(content, route === "ui" ? /deck\.1\.phrases/ : /Beatgrid/);
      assert.doesNotMatch(
        content,
        /A private line|CueSecret|New draft|Still here/,
      );
    }
  }
  const pin = async (selector) => {
    const node = "q(" + JSON.stringify(selector) + ")";
    await until("!!" + node);
    const [x, y] = await read(
      "(()=>{const r=" +
        node +
        ".getBoundingClientRect();return [r.x+1,r.y+r.height/2]})()",
    );
    for (const type of ["mousePressed", "mouseReleased"])
      await call("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        clickCount: 1,
      });
  };
  await inspectOverview(read, until, agentView);
  await id("edit0");
  await pin('.editorDetail [data-marker="cue:spot"] .editorTag');
  await until('input()?.value==="Place"');
  assert.deepEqual(
    await read(
      '[...document.querySelectorAll(".cueTabs>button")].map(b=>b.innerText)',
    ),
    ["Beatgrid", "Markers"],
  );
  assert.equal(await read('q("textarea").value'), "A private line");
  assert.equal(await read("sent.length"), 0);
  await shot("marker-place");
  const [x, y] = await read(
    `(()=>{const r=q('.editorDetail [data-marker="cue:spot"] .editorTag').getBoundingClientRect();return [r.x+8,r.y+8]})()`,
  );
  for (const point of [
    { x: 5, y: 5 },
    { x, y },
  ])
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await until('q(".deckHint")?.textContent.includes("A private line")');
  await privateNotes();
  const type = async (selector, text) => {
    await read("q(" + JSON.stringify(selector) + ").select()");
    await call("Input.insertText", { text });
  };
  const key = (key, code = key) =>
    call("Input.dispatchKeyEvent", { type: "keyDown", key, code });
  await type("textarea", "New draft");
  await privateNotes();
  await key("p", "KeyP");
  await key(" ", "Space");
  await key("Escape");
  await until('q("textarea")?.value==="A private line"');
  assert.deepEqual(await read("[requests.length,sent.length]"), [0, 0]);
  await read("window.fail=true");
  await type("textarea", "Still here");
  await read('q("textarea").blur()');
  await until('q(".markerNote [role=alert]")');
  assert.equal(await read('q("textarea").value'), "Still here");
  await read('window.fail=false;q("textarea").blur()');
  await until('!q(".markerNote [role=alert]") && requests.length===2');
  assert.equal(await read("last().puts[0].now.note"), "Still here");
  await id("assign-0");
  assert.deepEqual(
    await read("last().puts.map(p=>[p.key,p.now.pad,p.now.memory])"),
    [
      ["spot", 0, false],
      ["one", null, true],
    ],
  );
  await button("Undo");
  assert.deepEqual(
    await read("last().puts.map(p=>[p.key,p.now.pad,p.now.memory])"),
    [
      ["spot", null, false],
      ["one", 0, false],
    ],
  );
  await id("show-one");
  await privateNotes();
  await id("assign-1");
  assert.deepEqual(await read("last().puts.map(p=>p.now.pad)"), [1, 0]);
  await click('q(".markerMemory input")');
  assert.equal(await read("last().puts[0].now.memory"), true);
  await click('q(".editorRail [aria-label^=Next]")');
  await button("End here");
  await until("last().puts[0].now.end>last().puts[0].now.at");
  await id("ink-violet");
  await id("icon-drop");
  await button("On hover");
  await until("last().puts[0].now.hover");
  await shot("marker-cue");
  assert.equal(
    await read(
      "q(\".editorDetail [data-marker='cue:one'] .editorTag\").innerText",
    ),
    "",
  );
  await button("Remove");
  assert.equal(await read("last().puts[0].now"), null);
  await button("Undo");
  await until('input()?.value==="First"');
  assert.deepEqual(await read("last().puts[0].now.art"), {
    ink: "violet",
    icon: "drop",
  });

  await pin('.editorDetail [data-marker="cue:hot"]');
  await until('input()?.value==="Verse"');
  assert.equal(
    await read(
      'input().readOnly && by("assign-11").disabled && by("assign-11").ariaPressed==="true"',
    ),
    true,
  );
  await id("visibility-hot");
  assert.deepEqual(await read("last().puts.map(p=>[p.key,p.now.hidden])"), [
    ["hot", true],
    ["mem", true],
  ]);
  await button("Undo");
  await click('q(".editorRail [aria-label^=Next]")');
  await button("Move here");
  assert.deepEqual(
    await read("last().puts.map(p=>[p.now.memory,p.now.pad,p.now.hidden])"),
    [
      [true, 11, false],
      [false, 11, true],
      [true, null, true],
    ],
  );
  await button("Undo");
  await id("phrase-markers");
  await click('q(".phraseRow .editorShow")');
  await until('q(".markerCard").innerText.includes("Found by Selecta")');
  await shot("marker-phrase");
  await click('q(".editorRail [aria-label^=Next]")');
  await button("Move here");
  assert.equal(
    await read(
      "last().phrases[0].replacement.bass_at-last().phrases[0].replacement.at",
    ),
    48000,
  );
  await until('!q(".markerCard").innerText.includes("Found by Selecta")');
  await button("Undo");
  assert.equal(await read("last().phrases.length"), 0);
  await click('q(".markerMemory input")');
  await until(
    "last().puts?.[0].now.memory && last().puts[0].now.at === 40*48000",
  );
  await button("Undo");
  await until('q(".markerCard").innerText.includes("Found by Selecta")');
  await button("All");
  await button("Unlink");
  assert.deepEqual(
    await read("[last().index,last().unlink,last().cut.start]"),
    [2, "one", 37 * 48000],
  );
  await button("Notes");
  await id("store-cue");
  assert.equal(await read("last().puts[0].now.memory"), false);
  await type(".markerTitle input", "A name");
  await key("Enter");
  await until('last().puts[0].now.name==="A name"');
  await size(1024, 700);
  await delay(300);
  await shot("marker-small");
  assert.deepEqual(
    await read(
      '[...document.querySelectorAll(".markerCard,.markerBar,.markerRow,.editorEntries,.editorWorkspace")].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)',
    ),
    [],
  );
  // A single bounded history survives tab switches and drops old entries
  // in order. Reopen the covered import after restoring a removed marker.
  for (let i = 0; i < 31; i++) await button(i % 2 ? "Always" : "On hover");
  await id("editor-grid");
  await id("points0");
  for (let i = 0; i < 30; i++) await button("Undo");
  assert.equal(await read('button("Undo").disabled'), true);
  assert.equal(await read("last().puts[0].now.hover"), true);
  await button("All");
  await id("show-alt");
  await until(
    'input()?.value==="Other" && q(".cueList").textContent.includes("local cue on pad")',
  );
  await id("go-alt");
  assert.deepEqual(await read("[last().action,last().key]"), ["go", "alt"]);

  // The overview saves the hit under the pointer, not the playhead.
  await until(
    '!q(".editorWorkspace") && q("[data-point=overview0]")?.clientWidth > 0',
  );
  const count = await read("requests.length");
  await read(`(() => {
    const wave = q("[data-point=overview0]");
    const { left, width } = wave.getBoundingClientRect();
    wave.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, button: 2,
      clientX: Math.ceil(left + width * 41 * 48000 / snap.view.board.decks[0].length),
    }));
  })()`);
  await until("requests.length > " + count);
  const request = await read("last()");
  assert.equal(request.action, "put");
  assert.equal(request.puts.length, 1);
  const [put] = request.puts;
  assert.match(put.key, /^mine-[0-9a-f]{16}$/);
  assert.deepEqual(
    [request.cmd, request.side, request.id, request.rev],
    ["cues", 0, await read("snap.view.board.decks[0].id"), 1],
  );
  assert.equal(put.was, null);
  assert.equal(put.now.at, 41 * 48000);
  assert.notEqual(put.now.at, await read("snap.view.board.decks[0].pos"));
  assert.equal(put.now.memory, true);
  assert.equal(put.now.pad, null);
  assert.deepEqual(
    edge.logs.filter((l) => /Uncaught|Maximum update/.test(l)),
    [],
  );
  console.log(
    "Marker selection, note retry, swaps, loops, sampler, import copy and undo passed.",
  );
} finally {
  edge.close();
  server.close();
  server.closeAllConnections();
  if (process.argv[2]) await discard();
}
