// The footer's sound load meter, the warning that grows out of it, the panel
// behind both and the count of late frames, in the
// real UI with a fake desk in headless Edge. Run `npm run build` first.
// Usage: node Tests/health-view.mjs [png folder]
import assert from "node:assert/strict";
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
const temp = mkdtempSync(join(tmpdir(), "selecta-health-"));
const shots = resolve(process.argv[2] ?? temp);
mkdirSync(shots, { recursive: true });
// The desk's own words, from the output of its test on the real mixer.
const sound = {
  kind: "sound-close",
  serious: false,
  text: "Sound close to cutting out",
  since: Date.now() - 48000,
  reading: ["Load", "74%, worst 96%"],
  cause: "Windows is saving power",
  do: "Plug in, or turn off energy saver",
};
const disk = {
  kind: "disk",
  serious: false,
  text: "Recording drive is nearly full",
  since: Date.now() - 300000,
  reading: ["Space left", "42 min of recording"],
  do: "Free some space on that drive",
};
const behind = {
  kind: "room-behind",
  serious: true,
  text: "This PC can’t keep up with the room",
  since: Date.now() - 9000,
  reading: ["Behind the room", "1.4 s"],
  cause: "The processor is busy",
  do: "Close other programs",
};
const late = {
  kind: "room-link",
  serious: false,
  text: "Room sound is arriving late",
  since: Date.now() - 20000,
  reading: ["Interruptions", "2 in the last 3 min"],
};
// Sound on two decks, so the meters draw, and a note of what is logged.
const playing = `
window.logged=[];window.load=[12,31];
const report=window.report={build:{app:"0.7.12",network:{major:1,minor:1}},audio:{driver:"WASAPI",running:true,output_hz:48000,last_block_frames:480,cue_isolated:true},
  midi:{inputs:0,learned:0,listening:false,messages:0,events:[]},session:{kind:"solo",playing:2},
  health:{items:[],numbers:{sound_load:12,sound_worst:31,sound_worst_5min:38,sound_running:true,playing:2,
    sound_history:Array.from({length:60},(_,i)=>i===22?38:Math.round(13+4*Math.sin(i/3)+(i*7)%5)),room_delay_ms:24,room_buffer_ms:40,behind_ms:0,record_minutes:1656,window_late:0,
    on_battery:false,charge:null,saving_power:false,cpu:34,free_mb:14100,total_mb:32560,selecta_cpu:6,selecta_mb:1340},earlier:[{kind:"sound-close",text:"Sound close to cutting out",count:2,last:Date.now()-1500000}]}};
const plain=__TAURI_INTERNALS__.invoke, begun=performance.now();
__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
  if(cmd==="request"&&a.req.cmd==="features")return {...await plain(cmd,a),installation:"portable",development:true};
  if(cmd==="request"&&a.req.cmd==="log")logged.push(a.req);
  if(cmd==="waveform")return new Promise(()=>{});
  if(cmd==="request"&&a.req.cmd==="diagnostics"&&a.req.action==="performance"&&window.performancePanel)return window.performancePanel();
  if(cmd==="request"&&a.req.cmd==="diagnostics")return structuredClone(report);
  if(cmd!=="transport_view"||!new URLSearchParams(location.search).has("playing"))return plain(cmd,a);
  const at=Math.round((performance.now()-begun)*48),b=snap.view.board;
  return {at,load:window.load,decks:b.decks.map((d,i)=>({id:d.id,rev:1,pos:d.pos+(d.playing?at:0),speed:d.playing?1:0,remaining:0,loop_in:0,loop_out:0,starts:1})),
    levels:{...snap.view.levels,a:.5,b:.4,master:.5,pre_fader:[.5,.4,0,0,0,0,0,0],pre_rms:[.3,.3,0,0,0,0,0,0]}};
};`;
const server = await serve(resolve("dist"));
let edge;
try {
  edge = await browser(join(temp, "profile"), shots, [
    "--mute-audio",
    "--disable-gpu",
  ]);
  const { call, evaluate: e, shot } = edge.page;
  const size = (width, height) =>
    call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  const until = async (test) => {
    for (let n = 0; n < 150; n++) {
      if (await e(test)) return delay(300);
      await delay(100);
    }
    throw Error("Timed out: " + test);
  };
  const say = (items) => e(`void (snap.health=${JSON.stringify(items)})`);
  const note = `document.querySelector(".healthNote")`;
  const line = `document.querySelector(".healthNote .trouble")`;
  const dismiss = `document.querySelector("[data-id=health-dismiss]")`;
  const meter = `document.querySelector(".loadMeter")`;
  const box = (what) =>
    e(
      `(()=>{const r=${what}.getBoundingClientRect();return [r.left,r.top,r.right,r.bottom].map(x=>Math.round(x*10)/10)})()`,
    );
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source: mock + playing,
  });
  await size(1440, 900);
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?playing&library=60`,
  });
  await until(
    `!!document.querySelector(".mixer")&&!!document.querySelector(".loadMeter")`,
  );
  await e("joinRoom()");
  await delay(1500);
  assert.equal(await e(line + "===null"), true, "nothing while all is well");
  await shot("health-quiet");

  // The meter: an even scale with a mark for the recent worst. Only the
  // canvas is drawn again, so its place and size, and its neighbours, stay.
  const drawn = `(()=>{const c=${meter}.querySelector("canvas"),d=c.getContext("2d").getImageData(0,c.height>>1,c.width,1).data;return Array.from({length:c.width},(_,x)=>"#"+[0,1,2].map(n=>d[x*4+n].toString(16).padStart(2,"0")).join(""))})()`;
  const wanted = (now, worst, bar, mark, width) => {
    const row = Array.from({ length: width }, (_, x) =>
      x < Math.round(now * width)
        ? bar
        : x === 0 || x === width - 1
          ? "#465260"
          : "#0b0f15",
    );
    const at = Math.round(worst * (width - 2));
    return row.fill(mark, at, at + 2);
  };
  const [grey, light, amber, red] = [
    "#7f90a3",
    "#dbe4ee",
    "#ffbd55",
    "#ff7182",
  ];
  const row = await e(drawn);
  assert.ok(row.length > 20, "the meter has a size");
  assert.deepEqual(row, wanted(0.12, 0.31, grey, light, row.length));
  const footer = `JSON.stringify([...document.querySelectorAll("footer *")].filter(x=>!x.closest(".loadMeter canvas,.healthNote")).map(x=>{const r=x.getBoundingClientRect();return [r.left,r.width]}))`;
  const still = await e(footer);
  for (const [load, want] of [
    [
      [74, 96],
      [0.74, 0.96, amber, amber],
    ],
    [
      [138, 340],
      [1, 1, red, red],
    ],
    [
      [0, 0],
      [0, 0, grey, light],
    ],
  ]) {
    await e(`void (load=${JSON.stringify(load)})`);
    await delay(300);
    assert.deepEqual(await e(drawn), wanted(...want, row.length));
    assert.equal(await e(footer), still, "nothing moved at " + load);
  }
  assert.ok(await e(`${meter}.dataset.hint.startsWith("Load 0%")`));
  // The same reading again touches nothing.
  await e(
    `void (window.touched=0,new MutationObserver(x=>touched+=x.length).observe(${meter},{attributes:true,subtree:true}))`,
  );
  await delay(500);
  assert.equal(await e("touched"), 0);
  await e(`void (load=[12,31])`);

  // Hold each synthetic reading so the first scan can be checked separately
  // from its processor comparison without relying on rendering speed.
  await e(`
    window.pendingPerformance=[];
    window.performancePanel=()=>new Promise(done=>pendingPerformance.push(done));
    window.answerPerformance=(cpu,mb,sampling)=>{
      const reply=structuredClone(report);
      Object.assign(reply.health.numbers,{selecta_cpu:cpu,selecta_mb:mb,selecta_sampling:sampling});
      pendingPerformance.shift()(reply);
    };
  `);
  await e(meter + ".click()");
  const state = `document.querySelector(".healthNow [role=status]")?.innerText`;
  const cpu = `document.querySelector(".healthNow tbody tr:first-child td")?.innerText`;
  const memory = `document.querySelector(".healthNow tbody tr:last-child td")?.innerText`;
  const pc = `document.querySelector(".healthNow thead th:last-child")`;
  await until(`pendingPerformance.length===1 && ${state}==="Measuring…"`);
  await e("answerPerformance(null,759,true)");
  await until(`${cpu}==="Measuring…" && ${memory}==="759 MB"`);
  const column = await box(pc);
  await until("pendingPerformance.length===1");
  await e("answerPerformance(0,759,false)");
  await until(`${cpu}==="0%" && !${state}`);
  assert.deepEqual(await box(pc), column, "PC readings stay in place");
  await until("pendingPerformance.length===1");
  await e("answerPerformance(null,null,undefined)");
  await until(
    `${cpu}==="Unavailable" && ${memory}==="Unavailable" && !${state}`,
  );
  assert.deepEqual(
    await box(pc),
    column,
    "unsupported readings keep the same layout",
  );
  await e(`document.querySelector('[data-id="health-close"]').click()`);
  await until(`!document.querySelector("dialog[open]")`);
  await e("delete window.performancePanel");

  // All is well, and a click still opens the panel.
  await e(meter + ".click()");
  await until(`!!document.querySelector(".healthNow dl")`);
  const panel = await e(`document.querySelector(".healthPanel").innerText`);
  for (const words of [
    "12% now",
    "38% worst in 5 min",
    "24 ms · 40 ms buffer",
    "18.0 GB of 31.8 GB",
  ])
    assert.ok(panel.replace(/\s+/g, " ").includes(words), words + panel);
  assert.ok(!/Recording|What to do|Power|Late frames/.test(panel), panel);
  await shot("health-panel-well");
  await e(`document.querySelector("dialog[open] button").click()`);
  await until(`!document.querySelector("dialog[open]")`);

  const places = `JSON.stringify([...document.querySelectorAll("footer button,footer select,footer input")].filter(x=>!x.closest(".healthNote")).map(x=>Math.round(x.getBoundingClientRect().left)))`;
  const before = await e(places);
  await say([sound, disk]);
  await e(
    "void (load=[74,96],Object.assign(report.health.numbers,{sound_load:74,sound_worst:96,sound_worst_5min:96,record_minutes:42,on_battery:true,charge:61,saving_power:true,cpu:71}),report.health.numbers.sound_history.splice(48,12,41,52,60,55,68,72,70,81,96,78,74,76))",
  );
  await until(`!!${line}`);
  // It stands on the meter.
  const anchored = async (why) => {
    const [n, m] = [await box(note), await box(meter)];
    assert.ok(n[2] === m[2] && n[3] < m[1] && m[1] - n[3] < 12, why);
  };
  assert.deepEqual(
    await e(
      `[${line}.innerText.replace(/\\s+/g," "),${line}.parentElement.role,${line}.dataset.kinds,document.querySelectorAll("footer [role=alert]").length]`,
    ),
    ["Sound close to cutting out +1", "status", "sound-close disk", 0],
  );
  assert.equal(await e(places), before, "no control moved");
  await anchored("at 1440");
  await shot("health-warning");
  // Everything in the footer stays inside it, at every size.
  for (const [w, h] of [
    [1100, 720],
    [1280, 720],
    [1366, 768],
    [1920, 1080],
    [1440, 900],
  ]) {
    await size(w, h);
    await delay(300);
    assert.ok(
      await e(
        `(()=>{const r=${note}.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.closest(".health")!==null&&[...document.querySelector("footer").children].every(x=>x.getBoundingClientRect().right<=innerWidth+1)})()`,
      ),
      `the line fits at ${w}`,
    );
    await anchored("at " + w);
    await shot("health-warning-" + w);
  }
  // The last row of a long library tree can be scrolled clear of the line.
  const tree = `document.querySelector(".sourceList")`;
  for (let n = 0; n < 3; n++) {
    await e(
      `${tree}.querySelectorAll('[aria-expanded="false"]').forEach(b=>b.click())`,
    );
    await delay(200);
  }
  await e(`void (${tree}.scrollTop=1e6)`);
  await delay(300);
  const [scrolled, last, top] = await e(
    `[${tree}.scrollTop,Math.max(-1,...[...${tree}.querySelectorAll(".sourcesWindow button")].map(b=>b.getBoundingClientRect().bottom)),${note}.getBoundingClientRect().top]`,
  );
  assert.ok(
    scrolled > 0 && last > 0 && last <= top,
    `row ${last} under the line ${top}`,
  );
  await e(`void (${tree}.scrollTop=0)`);
  const key = (name) =>
    Promise.all(
      ["keyDown", "keyUp"].map((type) =>
        call("Input.dispatchKeyEvent", {
          type,
          key: name,
          code: name,
          windowsVirtualKeyCode: name === "Escape" ? 27 : 13,
          text: name === "Enter" && type === "keyDown" ? "\r" : undefined,
        }),
      ),
    );
  await e(line + ".focus()");
  await key("Enter");
  await until(`!!document.querySelector("dialog[open] .healthPanel")`);
  assert.ok(await e(`document.activeElement.closest("dialog")!==null`));
  await until(`!!document.querySelector(".healthNow dl")`);
  assert.ok(
    await e(
      `!/worst 96%|Space left/.test(document.querySelector(".healthPanel").innerText)`,
    ),
  );
  assert.match(
    await e(`document.querySelector(".healthNow").innerText`),
    /Recording space\s+42 min/,
  );
  await shot("health-panel");
  await key("Escape");
  await until(`!document.querySelector("dialog[open]")`);

  // Late room sound: a cause and a tip only when there is one.
  await say([
    {
      ...late,
      cause: "A track is being sent",
      do: "Wait until the track is sent",
    },
  ]);
  await e(line + ".click()");
  const words = `document.querySelector(".healthPanel section").innerText.replace(/\\s+/g," ")`;
  await until(words + `.includes("Likely cause A track is being sent")`);
  await shot("health-late-sending");
  await say([late]);
  await until(`!${words}.includes("What to do")`);
  assert.match(await e(words), /Interruptions 2 in the last/);
  await shot("health-late");
  await key("Escape");
  await until(`!document.querySelector("dialog[open]")`);
  await say([sound, disk]);
  await until(`${line}?.innerText.includes("Sound close")`);

  // Acknowledge the current warnings from Performance.
  await e(line + ".click()");
  await until(`!!document.querySelector("[data-id=health-hide]")`);
  await e(`document.querySelector("[data-id=health-hide]").click()`);
  await until(`!${line}`);
  await say([{ ...behind }, sound]);
  await until(`!!${line}`);
  assert.deepEqual(
    await e(`[${line}.innerText.trim(),${line}.parentElement.role]`),
    [behind.text, "alert"],
  );
  await shot("health-serious");

  // The red dropout warning can be dismissed directly, even with a second
  // issue underneath it. A new reading for the same incident stays quiet.
  const drop = {
    ...sound,
    kind: "sound-drop",
    text: "Sound may be cutting out",
    serious: true,
  };
  await say([drop, behind]);
  await until(`${line}?.innerText.includes("cutting out")`);
  assert.equal(await e(dismiss + ".ariaLabel"), "Dismiss warning");
  assert.equal(
    await e(
      `getComputedStyle(${line}).color===getComputedStyle(${note}).color&&getComputedStyle(${line}).color!==getComputedStyle(${note}).backgroundColor`,
    ),
    true,
    "warning text contrasts with the red background",
  );
  assert.ok(
    await e(
      `(()=>{const b=${dismiss},r=b.getBoundingClientRect();return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})()`,
    ),
  );
  await shot("health-drop");
  await e(dismiss + ".click()");
  await until(`${line}?.innerText.trim()===${JSON.stringify(behind.text)}`);
  assert.equal(await e('!!document.querySelector("dialog[open]")'), false);
  await say([{ ...drop, reading: ["Load", "121%"] }]);
  await until(`!${line}`);
  await e(meter + ".click()");
  await until(`${words}?.includes("Sound may be cutting out")`);
  await key("Escape");
  await until('!document.querySelector("dialog[open]")');
  await say([{ ...drop, since: Date.now() }]);
  await until(`!!${dismiss}`);
  await e(dismiss + ".focus()");
  await key("Enter");
  await until(`!${line}`);
  assert.equal(await e(`document.activeElement===${meter}`), true);
  await say([disk]);
  await until(`!!${dismiss}`);
  await e(dismiss + ".click()");
  await until(`!${line}`);
  await say([{ ...disk, serious: true }]);
  await until(`${note}.role==="alert"`);
  await say([behind]);
  await until(`${line}?.innerText.includes("keep up")`);
  // Without the library the line is in the footer itself, beside the meter.
  await e(`document.querySelector("[data-id=toggleLibrary]").click()`);
  await delay(600);
  assert.ok(
    await e(
      `(()=>{const r=${note}.getBoundingClientRect(),f=document.querySelector("footer").getBoundingClientRect();return r.top>=f.top&&r.bottom<=f.bottom&&r.right<=${meter}.getBoundingClientRect().left})()`,
    ),
  );
  await shot("health-no-library");
  // The deck selector only appears with Bass swap or Double countdown.
  // Exercise it explicitly even when both start disabled in this layout.
  const pair = `document.querySelector('footer select[aria-label="Deck pair"]')`;
  const enablePair = async () => {
    const click = async (id) => {
      const control = `document.querySelector('[data-id="${id}"]')`;
      await until(`!!${control}`);
      await e(control + ".click()");
    };
    await click("viewPrefs");
    await click("options-Mixer");
    const toggle = `document.querySelector('[data-id="pref-swap"]')`;
    await until(`!!${toggle}`);
    if (!(await e(toggle + ".checked"))) await click("pref-swap");
    await click("doneView");
    await until(`${pair}?.options.length>1`);
  };
  await enablePair();

  // Nothing in the footer lies over anything else, whatever is in it.
  const clear = `(() => {
    const footer = document.querySelector("footer");
    const controls = [...footer.querySelectorAll("button,select,input,.state")]
      .filter(b => b.getBoundingClientRect().width && !(b.closest(".healthNote") && footer.querySelector(".libraryLayoutSlot")))
      .map(b => [b, b.getBoundingClientRect()]);
    const bad = [];
    controls.forEach(([a, r], i) => {
      if (r.left < -1 || r.right > innerWidth + 1) bad.push("past the edge " + (a.innerText || a.ariaLabel));
      controls.slice(i + 1).forEach(([b, q]) => {
        if (a.contains(b) || b.contains(a)) return;
        if (r.right > q.left + 1 && q.right > r.left + 1 &&
            r.bottom > q.top + 1 && q.bottom > r.top + 1)
          bad.push([a.innerText || a.ariaLabel, b.innerText || b.ariaLabel]);
      });
    });
    return bad;
  })()`;
  const footers = async (name) => {
    for (const [w, h] of [
      [1100, 720],
      [1440, 900],
      [1920, 1080],
    ]) {
      await size(w, h);
      await delay(400);
      const f = await box(`document.querySelector("footer")`);
      const { data } = await call("Page.captureScreenshot", {
        format: "png",
        clip: {
          x: 0,
          y: f[1] - 40,
          width: w,
          height: f[3] - f[1] + 40,
          scale: 1,
        },
      });
      writeFileSync(join(shots, `health-footer-${name}-${w}.png`), data, {
        encoding: "base64",
      });
      const cut = await e(`(()=>{
        const select=${pair}, parent=select.parentElement, copy=select.cloneNode(true);
        copy.style.cssText="position:absolute;visibility:hidden";
        parent.append(copy);
        const width=copy.offsetWidth;
        copy.remove();
        const field=select.getBoundingClientRect(), holder=parent.getBoundingClientRect();
        const visible=Math.min(field.right,holder.right)-Math.max(field.left,holder.left);
        return Math.max(width,1)-visible;
      })()`);
      assert.ok(cut < 1, `${name} at ${w} cuts the deck pair by ${cut}`);
      // A warning moves nothing, and nothing lies over anything else.
      assert.deepEqual(await e(clear), [], `${name} at ${w}`);
      const items = await e("snap.health??null");
      if (items && name.includes("no-library")) {
        const compact = await e(`(()=>{
          const b=${line},label=b.querySelector('span');
          const icon=b.querySelector('svg').getBoundingClientRect();
          const bounds=b.getBoundingClientRect();
          return {width:label.getBoundingClientRect().width,opacity:getComputedStyle(label).opacity,offset:Math.abs((icon.left+icon.right-bounds.left-bounds.right)/2),hint:b.dataset.hint};
        })()`);
        assert.ok(compact.hint);
        if (compact.width < 56) {
          assert.equal(
            compact.opacity,
            "0",
            "keep a partial word out of a tight footer",
          );
          assert.ok(
            compact.offset < 1,
            "center the warning sign without moving the close button",
          );
        } else assert.equal(compact.opacity, "1");
      }
      const place = `JSON.stringify([...document.querySelectorAll("footer :is(button,select,input)")].filter(x=>!x.closest(".healthNote")).map(x=>Math.round(x.getBoundingClientRect().left*10)))`;
      const now = await e(place);
      await say(items ? undefined : [behind]);
      await until(items ? `!${line}` : `!!${line}`);
      assert.equal(await e(place), now, `${name} at ${w} stays`);
      await say(items ?? undefined);
      await until(items ? `!!${line}` : `!${line}`);
    }
    await size(1440, 900);
  };
  // Show the optional deck pair selector as well as the default controls.
  await e(`document.querySelector(".layoutButton").click()`);
  await until(`!!document.querySelector("[data-id=options-Mixer]")`);
  await e(`document.querySelector("[data-id=options-Mixer]").click()`);
  await until(`!!document.querySelector("[data-id=pref-swap]")`);
  await e(
    `document.querySelector("[data-id=pref-swap]:not(:checked)")?.click()`,
  );
  await e(`document.querySelector("[data-id=options-Decks]").click()`);
  await e(`document.querySelector("[data-id=doneView]").click()`);
  await until(`!!document.querySelector("footer .pair select")`);
  await footers("no-library");
  await e("void (snap.audio.choice.microphone='x')");
  await footers("no-library-mic");
  await e(`document.querySelector("[data-id=toggleLibrary]").click()`);
  await footers("mic");
  for (const [w, h] of [
    [1100, 720],
    [1440, 900],
  ]) {
    await size(w, h);
    await e("void (snap.audio.local.mic=0)");
    await until(`!!document.querySelector("[data-id=enable-mic]")`);
    await delay(300);
    const pinned = await box(meter);
    for (const [mic, word] of [
      [1, "On air"],
      [2, "On air"],
    ]) {
      await e(`void (snap.audio.local.mic=${mic})`);
      await until(
        `document.querySelector("[data-id=mute-mic]")?.innerText.trim()==="${word}"`,
      );
      assert.deepEqual(await box(meter), pinned, `${word} moved it at ${w}`);
    }
  }
  await e("void (snap.audio.local.mic=0)");
  await e("void (snap.audio.choice.microphone=undefined)");
  await say(undefined);
  await e("void (load=[12,31])");
  await footers("well");

  // Hiding the meter lets other labels return. The warning stays anchored
  // to its place in the refitted footer without displacing those controls.
  await e(`document.querySelector(".layoutButton").click()`);
  await until(`!!document.querySelector("[data-id=pref-loadMeter]")`);
  assert.equal(
    await e(`document.querySelector("[data-id=pref-loadMeter]").checked`),
    true,
  );
  await e(`document.querySelector("[data-id=pref-loadMeter]").click()`);
  await until(`!${meter}`);
  const at = await box(`document.querySelector("footer .health")`);
  const withoutMeter = await e(places);
  await say([behind]);
  await until(`!!${line}`);
  assert.equal((await box(note))[2], at[2]);
  assert.equal(await e(places), withoutMeter);
  await shot("health-meter-hidden");
  await e(`document.querySelector("[data-id=pref-loadMeter]").click()`);
  await until(`!!${meter}`);
  await e(`document.querySelector("[data-id=doneView]").click()`);
  await say([{ ...sound, since: Date.now() }]);
  await until(`${line}?.innerText.includes("Sound close")`);
  await say(undefined);
  await until(`!${line}`);

  // Diagnostics keeps the number and what went wrong earlier.
  await e(
    `[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="Help").click()`,
  );
  const report = `[...document.querySelectorAll("button")].find(b=>b.innerText.includes("Diagnostics…"))`;
  await until(`!!${report}`);
  await e(`${report}.click()`);
  await until(`!!document.querySelector("[data-id=diagnostic-health] li")`);
  await shot("health-diagnostics");
  await key("Escape");

  // Large text.
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?playing&library=60&text=150`,
  });
  await until(`!!${meter}`);
  await enablePair();
  await e("joinRoom()");
  await say([behind]);
  await until(`!!${line}`);
  await footers("large");
  await e(`document.querySelector("[data-id=toggleLibrary]").click()`);
  await footers("large-no-library");
  await e(`document.querySelector("[data-id=toggleLibrary]").click()`);
  await say(undefined);

  // A window that keeps up reports nothing. One held up 90 ms at a time does.
  const reports = `logged.filter(l=>l.action==="frames")`;
  await e("void (logged.length=0)");
  await delay(12000);
  const calm = await e(reports);
  await e(
    `void (window.jam=setInterval(()=>{const t=performance.now();while(performance.now()-t<90);},100))`,
  );
  await delay(22000);
  await e("clearInterval(jam)");
  const slow = (await e(reports)).slice(calm.length);
  console.log("keeping up:", calm, "held up:", slow);
  assert.ok(
    calm.every((r) => r.late < 20),
    "a window that keeps up",
  );
  assert.ok(slow.some((r) => r.late >= 20));
  // This check reads the meter back. The app never does.
  assert.deepEqual(
    edge.logs.filter((l) => !l.includes("willReadFrequently")),
    [],
  );
  console.log("Sound load meter and warning checks passed. Pictures: " + shots);
} finally {
  edge?.close();
  server.close();
  // The browser needs a moment to let go of its profile.
  try {
    rmSync(join(temp, "profile"), {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  } catch {
    // Still held on a busy PC. An error here would hide a failed check.
  }
}
