import { setTimeout as delay } from "node:timers/promises";
import { controls } from "../web/cdp.mjs";

export async function checkMonitors(suite) {
  const { e, call, edge, expect, same, ok, shot, open, resize } = suite;
  const { click, key, hover } = controls(edge.page);
  const get = (q) => `document.querySelector('${q}')`;
  const pane = (source) => `[data-monitor="${source}"]`;
  const master = pane("master"),
    visuals = pane("visuals");
  const grip = (q) => q + " .waveMonitorGrip";
  const width = (q) => e(get(q) + ".clientWidth");
  const press = (q) => e(get(q) + ".click()");
  const setting = (key) =>
    `JSON.parse(localStorage.getItem("test.settings")).values["${key}"]`;
  const showPicker = async (host) => {
    if (!(await e("!!" + get(host + " .monitorOptions:popover-open"))))
      await click(host + " .monitorPicker");
  };
  const pick = async (source, side, host = "footer") => {
    await showPicker(host);
    const q = host + ' [data-id="monitor-' + source + "-" + side + '"]';
    await click(q);
    await expect(get(q) + '.ariaPressed === "true"');
  };
  const close = () =>
    e(`document.querySelector(".monitorOptions:popover-open")?.hidePopover()`);
  const layout = async (left, right, saved) => {
    await expect(setting("visuals.dock") + " === " + JSON.stringify(saved));
    same(
      await e(`(() => {
      const lane = document.querySelector(".stacked > :first-child").getBoundingClientRect();
      const panels = [...document.querySelectorAll(".deckProgram")];
      const boxes = panels.map(p => p.getBoundingClientRect());
      const head = document.querySelector(".stacked .playheadGrip");
      const rect = head.getBoundingClientRect();
      const playhead = lane.left + lane.width * Number(head.ariaValueNow) / 100;
      return {
        left: panels.filter((_,i)=>boxes[i].right<=lane.left+.5).map(p=>p.dataset.monitor).sort(),
        right: panels.filter((_,i)=>boxes[i].left>=lane.right-.5).map(p=>p.dataset.monitor).sort(),
        fit: Math.abs(boxes.reduce((w,b)=>w+b.width,lane.width)-document.querySelector(".stacked").clientWidth)<1,
        playhead: Math.abs(rect.left+rect.width/2-playhead)<2,
        count: panels.length
      };
    })()`),
      {
        left,
        right,
        fit: true,
        playhead: true,
        count: left.length + right.length,
      },
      saved,
    );
  };
  await open(1366, 768);
  await expect("!!" + get("footer .monitorPicker"));
  same(await e("window.readBands"), 0);
  const fullMix = `snap.view.board.output={upward:true, compressor:true, limiter:true, ceiling:-1.5};
    Object.assign(snap.view.levels,{boost:2,compression:1,limiting:0.5});snap.token++`;
  await e(fullMix);
  await pick("master", "right");
  await layout([], ["master"], "bars");
  const curve = get(master + " .spectrumCurve");
  await expect(
    `window.readBands>2 && [...${curve}.querySelectorAll("g path")].every(p => p.getAttribute("d")?.split(" Q").length===31) && ${curve}.querySelectorAll("g path").length===2`,
  );
  await expect(`(()=> {
    const [cut,lift] = ${curve}.querySelectorAll("g path");
    return Math.abs(cut.getPointAtLength(0).y-lift.getPointAtLength(0).y-12.25)<0.15;
  })()`);
  same(await e("window.startedStage"), 0);
  await close();
  // Hold one request open. Opening the sound controls must not create a second reader.
  const pending = await e(
    "window.holdBands=new Promise(done=>window.releaseBands=done);window.readBands+1",
  );
  await expect("window.readBands===" + pending);
  await press("[data-id=output-master]");
  await expect("!!document.querySelector('#master-panel .spectrumCurve')");
  same(await e("window.readBands"), pending);
  await e("window.releaseBands();window.holdBands=null");
  await expect(
    `!!document.querySelector("#master-panel .spectrumCurve g path[d]")`,
  );
  // Change only the three band readings. Both views must update in lockstep.
  await e(`snap.view.board.output.multiband=true;
    snap.view.levels.bands=[[1,4,1],[2,1,0],[0,2,3]];snap.token++`);
  await expect(`(()=> {
    const paths = q=>[...document.querySelectorAll(q+" .spectrumCurve g path")];
    const [cut,lift] = paths(".deckProgram");
    return Math.abs(cut.getPointAtLength(0).y-lift.getPointAtLength(0).y-22.75)<0.15 &&
      paths("#master-panel").every((p,i)=>p.getAttribute("d")===[cut,lift][i].getAttribute("d"));
  })()`);
  await e(`Object.assign(snap.view.board.output,{rider:true,rider_max:1});
    Object.assign(snap.view.levels,{rider:6.1,rider_state:"cutting",limiting:1.1,bands:[[0,0,0],[0,0,0],[0,0,0]]});snap.token++`);
  await expect(`[".deckProgram","#master-panel"].every(q=>{
    const [cut,lift] = document.querySelectorAll(q+" .spectrumCurve g path");
    return Math.abs(cut.getPointAtLength(0).y-lift.getPointAtLength(0).y-25.2)<0.15;
  })`);
  await shot("master-auto-gain");
  await key("Escape");
  await expect("!document.querySelector('#master-panel')");
  for (const w of [1366, 1024, 1920]) {
    await resize(w, 800);
    await delay(180);
    ok(
      await e(`(() => {
      const f=document.querySelector("footer"), lane=document.querySelector(".stacked > :first-child");
      return ${get(master)}.clientWidth>140 && lane.clientWidth>innerWidth*.7 && f.scrollWidth<=f.clientWidth+1;
    })()`),
      "Master and footer at " + w,
    );
    if (w === 1366) await shot("visuals-master");
  }

  await pick("visuals", "left");
  await expect(
    `!!document.querySelector('.deckProgram iframe[aria-label="Program output"]')`,
  );
  await layout(["visuals"], ["master"], "visuals-left-master-right");
  await expect(`[...document.querySelectorAll(".waveMonitorGrip")].every(g=>{
    const r=g.getBoundingClientRect(), p=g.parentElement.getBoundingClientRect();
    return r.height===p.height && r.width>=6 && r.left>=p.left && r.right<=p.right;
  })`);
  await e(
    `window.monitorFrame=document.querySelector(".deckProgram iframe");window.monitorGraph=${curve};true`,
  );
  await shot("wave-monitors");
  await pick("master", "left");
  await layout(["master", "visuals"], [], "both-left");
  await pick("visuals", "right");
  await layout(["master"], ["visuals"], "master-left-visuals-right");
  await close();
  await press(master + " .monitorTools button");
  await layout([], ["master", "visuals"], "both-right");
  same(
    await e(
      `monitorFrame===document.querySelector(".deckProgram iframe") && monitorGraph===${curve}`,
    ),
    true,
  );
  same(await e("window.startedStage"), 1);
  await press(visuals + " .monitorTools button");
  await layout(["visuals"], ["master"], "visuals-left-master-right");

  const drag = async (panel, dx, cancel = false, handle = grip(panel)) => {
    const start = await width(panel);
    const left = await e(get(panel) + '.classList.contains("left")');
    const { x, y } = await hover(handle);
    const mouse = (type, x) =>
      call("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
        pointerType: "mouse",
      });
    await mouse("mousePressed", x);
    await mouse("mouseMoved", x + dx);
    const next = start + (left ? dx : -dx);
    await expect(get(panel) + ".clientWidth===" + next);
    if (handle !== grip(panel)) same(await width(visuals), next);
    if (cancel) await key("Escape");
    await mouse("mouseReleased", x + dx);
    await expect(get(panel) + ".clientWidth===" + (cancel ? start : next));
  };
  const aspect = () =>
    expect(`(() => {
    const frame=document.querySelector(".deckProgram iframe").getBoundingClientRect();
    const box=${get(visuals)}.getBoundingClientRect();
    return Math.abs(frame.width-frame.height*16/9)<1 &&
      Math.abs(frame.width-Math.min(box.width,box.height*16/9))<1;
  })()`);
  await aspect();
  const prior = await width(master);
  await drag(visuals, -160);
  await aspect();
  same(await width(master), prior);
  const videoWidth = await width(visuals);
  await drag(master, 50, true);
  await drag(master, 80);
  await key("ArrowLeft");
  await expect(get(master) + ".clientWidth===" + (prior - 68));
  same(await width(visuals), videoWidth);
  const showPreview = async () => {
    await e(
      'window.output.senders=[{name:"preview",venue:"simple",size:[320,180]}];true',
    );
    await expect(
      '!!document.querySelector(".deckProgram canvas[data-shown=true]")',
    );
  };
  // A preview supplied by the existing local output must fit in the same box.
  await showPreview();
  await expect(
    `!document.querySelector(".deckProgram iframe") && Math.abs(document.querySelector(".deckProgram canvas").clientHeight-${videoWidth}*9/16)<1`,
  );
  await hover("footer .monitorPicker");
  await shot("wave-monitors-resized");
  await press("[data-id=layout-lock]");
  await expect("!document.querySelector('.waveMonitorGrip')");
  await press("[data-id=layout-lock]");
  await expect("document.querySelectorAll('.waveMonitorGrip').length===2");
  await expect(
    setting("view.masterMonitorWidth@keyboard.stack") + "===" + (prior - 68),
  );
  await expect(
    setting("view.visualsMonitorWidth@keyboard.stack") + "===" + videoWidth,
  );
  same(await e('window.streamCalls.includes("start")'), false);
  const changeLayout = (libraryDock, footerDock) =>
    e(`window.__TAURI_INTERNALS__.invoke("request", {req:{cmd:"settings", set:{
    "view.libraryDock@keyboard.stack":"${libraryDock}",
    "view.footerDock@keyboard.stack":"${footerDock}"
  }}}).then(()=>true)`);
  const arrange = async (input, order) => {
    await showPicker("footer");
    await e(get("footer [data-id=monitor-layout]") + ".focus()");
    await key(input);
    await expect(
      setting("visuals.monitorLayout") + "===" + JSON.stringify(order),
    );
  };
  const column = async (side, top) => {
    same(
      await e(`(() => {
      const box=q=>document.querySelector(q).getBoundingClientRect();
      const stack=box(".stacked"), lane=box(".stacked > :first-child");
      const m=box('[data-monitor="master"]'), v=box('[data-monitor="visuals"]');
      const h=box(".waveMonitorGrip"), pic=box(".deckProgram .stageMonitor");
      return {
        side: m.right<=lane.left ? "left" : m.left>=lane.right ? "right" : "overlap",
        top: m.top<v.top ? "master" : "visuals",
        fit: m.left===v.left && m.width===v.width && m.width+lane.width===stack.width &&
          Math.abs(m.top-v.top)>=m.height && m.height+v.height+1===stack.height,
        grip: document.querySelectorAll(".waveMonitorGrip").length===1 &&
          h.height===stack.height && (h.right===lane.left || h.left===lane.right),
        plot: box(".deckProgram .spectrumCurve").height>=22,
        frame: Math.abs(pic.width-Math.min(v.width,v.height*16/9))<1 && Math.abs(pic.width-pic.height*16/9)<1
      }
    })()`),
      { side, top, fit: true, grip: true, plot: true, frame: true },
    );
  };
  const shared = ".stacked > .waveMonitorGrip";
  const columnWidth = setting("view.monitorColumnWidth@keyboard.stack");
  await e(
    'window.columnPicture=document.querySelector(".deckProgram canvas");true',
  );
  await pick("master", "left");
  await arrange("ArrowDown", "master-above");
  await column("left", "master");
  await shot("wave-column-left");
  await close();
  const autoWidth = await width(master);
  await drag(master, 60, false, shared);
  await key("ArrowLeft");
  await expect(columnWidth + "===" + (autoWidth + 48));
  await arrange("ArrowDown", "visuals-above");
  await column("left", "visuals");
  await pick("master", "right");
  await layout(["visuals"], ["master"], "visuals-left-master-right");
  same(
    await e('!!document.querySelector("footer [data-id=monitor-layout]")'),
    false,
  );
  same(await width(master), prior - 68);
  same(await width(visuals), videoWidth);
  await pick("visuals", "right");
  await column("right", "visuals");
  await close();
  await shot("wave-column-right");
  await drag(master, -28, true, shared);
  await drag(master, -28, false, shared);
  const userWidth = autoWidth + 76;
  await expect(columnWidth + "===" + userWidth);
  await press("[data-id=layout-lock]");
  await expect("!document.querySelector('.waveMonitorGrip')");
  await press("[data-id=layout-lock]");
  await expect("!!" + get(shared));
  await arrange("Home", "side-by-side");
  await layout([], ["master", "visuals"], "both-right");
  same(await width(master), prior - 68);
  same(await width(visuals), videoWidth);
  await arrange("ArrowDown", "master-above");
  await column("right", "master");
  same(
    await e(
      `window.columnPicture===document.querySelector(".deckProgram canvas") && window.monitorGraph===${curve}`,
    ),
    true,
  );
  same(await e("window.startedStage"), 1);
  await close();
  const stackHeight = (value) =>
    e(
      `window.__TAURI_INTERNALS__.invoke("request",{req:{cmd:"settings",set:{"view.waveHeight@keyboard.stack":${value}}}}).then(()=>true)`,
    );
  await stackHeight(84);
  await open(1366, 768);
  await e(fullMix);
  await expect('!!document.querySelector(".deckProgram iframe")');
  same(await width(master), userWidth);
  same(await e('document.querySelector(".stacked").clientHeight'), 84);
  await click(shared);
  await key("End");
  await expect(
    columnWidth +
      "===Math.floor(document.querySelector('.stacked').clientWidth*.38)",
  );
  await column("right", "master");
  await key("Home");
  await expect(columnWidth + "===112");
  await column("right", "master");
  await showPreview();
  await hover("footer .monitorPicker");
  await shot("wave-column-compact");
  await e(
    get(shared) + '.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))',
  );
  await expect(columnWidth + "===undefined");
  same(await width(visuals), autoWidth);
  await arrange("Home", "side-by-side");
  await pick("visuals", "left");
  await close();
  await stackHeight(144);
  await changeLayout("right", "top");
  await open(1920, 800);
  await expect(`!!document.querySelector('.deckProgram iframe')`);
  await e(fullMix);
  await expect(
    'document.querySelector(".workspaceBody").dataset.library==="right"',
  );
  await layout(["visuals"], ["master"], "visuals-left-master-right");
  same(await width(master), prior - 68);
  same(await width(visuals), videoWidth);
  same(await e("window.startedStage"), 0);
  await resize(1024, 768);
  await expect(get(master) + ".clientWidth<=256");
  await aspect();
  await click(grip(master));
  await key("Home");
  await expect(get(master) + ".clientWidth===112");
  await expect(`(() => {
    const caption=${get(master + " figcaption")};
    return caption.textContent.includes("Lift") && caption.scrollWidth<=caption.clientWidth;
  })()`);
  await hover("footer .monitorPicker");
  await shot("wave-monitors-narrow");
  await key("End");
  await expect(get(master) + ".clientWidth===256");
  await e(
    get(grip(master)) +
      `.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))`,
  );
  await expect(
    setting("view.masterMonitorWidth@keyboard.stack") + "===undefined",
  );
  await pick("master", "off");
  await expect(
    'document.querySelector(".monitorOptions:popover-open").getBoundingClientRect().top>=document.querySelector("footer .monitorPicker").getBoundingClientRect().bottom',
  );
  await layout(["visuals"], [], "left");
  const stopped = await e("window.readBands");
  await delay(220);
  same(await e("window.readBands"), stopped);
  await pick("visuals", "right");
  await layout([], ["visuals"], "right");
  await pick("visuals", "off");
  await pick("master", "left");
  await layout(["master"], [], "bars-left");
  await close();
  await changeLayout("below", "bottom");
  await open(1366, 768);
  await expect('!!document.querySelector(".deckProgram.left .busSpectrum")');
  await layout(["master"], [], "bars-left");
  await press(master + " .monitorTools button:last-child");
  await layout([], [], "off");
  same(await e('window.streamCalls.includes("start")'), false);
  same(await e("window.startedStage"), 0);
  await press("[data-id=visuals]");
  await expect('!!document.querySelector(".vjVisuals")');
  const opened = await e("window.startedStage");
  await pick("master", "right", ".vjDesk");
  await pick("visuals", "left", ".vjDesk");
  same(await e("window.startedStage"), opened);
  await close();
  await press('[data-agent="visuals.close"]');
  await expect('!!document.querySelector(".deckProgram.left")');
  await layout(["visuals"], ["master"], "visuals-left-master-right");
  await pick("visuals", "off");
  await pick("master", "off");
  await close();
  same(await e('window.streamCalls.includes("start")'), false);
}
