// Exercise real controls against the isolated desk in a headless browser.
// Run after building the desktop frontend.
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  buttonInsets,
  viewFixture,
  openWindow,
  viewport,
} from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const suite = viewFixture("preferences", process.argv[2]);
const session = await openWindow(suite);
try {
  const { server, edge, call, e, shot } = session;
  const node = (q) => "document.querySelector(" + JSON.stringify(q) + ")";
  const byId = (id) => node('[data-id="' + id + '"]');
  const value = (k) =>
    "JSON.parse(localStorage['test.settings']).values[" +
    JSON.stringify(k) +
    "]";
  const wait = async (condition) => {
    for (let i = 0; i < 80; i++) {
      if (await e("!!(" + condition + ")")) return;
      await delay(100);
    }
    await shot("preferences-timeout");
    throw Error("Timeout waiting for " + condition);
  };
  const click = async (control) => {
    await wait(control);
    await e(control + ".scrollIntoView({block:'nearest'})");
    await e(control + ".click()");
    await delay(100);
  };
  const choose = async (control, val) => {
    await wait(control);
    await e(
      "(s => {s.value=" +
        JSON.stringify(val) +
        "; s.dispatchEvent(new Event('change',{bubbles:true}));})(" +
        control +
        ")",
    );
    await delay(100);
  };
  const button = (name) =>
    "[...document.querySelectorAll('button')].find(b=>b.innerText.includes(" +
    JSON.stringify(name) +
    "))";
  const settings = async () => {
    await click(button("File"));
    await click(button("Settings…"));
    await wait(byId("settings-general"));
    // Ready to type right away.
    await wait("document.activeElement===" + byId("settings-search"));
  };
  const noOverflow = async (q) => {
    const widths = await e(
      "[...document.querySelectorAll(" +
        JSON.stringify(q) +
        ")].map(r=>r.scrollWidth-r.clientWidth)",
    );
    assert.ok(
      widths.length && widths.every((w) => w <= 1),
      q + " overflow " + widths.join(", "),
    );
  };
  await call("Page.enable");
  await call("Emulation.setFocusEmulationEnabled", { enabled: true });
  await viewport(call, 1100, 720);
  await call("Page.addScriptToEvaluateOnNewDocument", {
    source:
      mock +
      "\nlocalStorage.setItem('selecta-room-defaults',JSON.stringify({listed:true}));",
  });
  await call("Page.navigate", {
    url: "http://127.0.0.1:" + server.address().port + "/index.html",
  });
  await wait(node(".mixer"));
  await settings();
  await click(byId("settings-controller"));
  await wait(node(".pickupLegend small"));
  const legend =
    await e(`[...document.querySelectorAll('.pickupLegend small')].map(label=>{
    const style=getComputedStyle(label), mark=getComputedStyle(label,'::before');
    return [style.display,parseFloat(style.columnGap),parseFloat(mark.width),mark.borderTopStyle];
  })`);
  assert.deepEqual(
    legend.map((item) => item[3]),
    ["dashed", "solid"],
  );
  for (const [display, gap, width] of legend) {
    assert.ok(["flex", "inline-flex"].includes(display));
    assert.ok(
      gap >= 6 && width >= 12,
      "Leave space between each position marker and its label",
    );
  }
  await noOverflow(".pickupLegend");
  await shot("controller-positions");
  await click(byId("settings-general"));
  const notation = node('[data-id="view.camelot"] select');
  assert.equal(await e("!!" + byId("reset-view.camelot")), false);
  await choose(notation, "musical");
  await wait(value("view.camelot") + " === false");
  await choose(notation, "wheel");
  await wait(value("view.camelot") + " === true");
  await noOverflow(".settingRow");
  await shot("preferences-row");
  await click(byId("reset-view.camelot"));
  await wait(value("view.camelot") + " === undefined");
  assert.equal(await e(notation + ".value"), "wheel");
  await choose(notation, "musical");
  await click(byId("settings-library"));
  const minimum = byId("analysis-min"),
    maximum = byId("analysis-max");
  await wait(minimum);
  await wait(byId("desktop-visit"));
  assert.equal(await e(byId("visit-code") + "===null"), true);
  assert.equal(await e(minimum + ".value"), "90");
  assert.equal(await e(maximum + ".value"), "200");
  // Escape discards both pending inputs without closing Settings or
  // applying either value. With no draft, Escape closes the dialog.
  const escape = async () => {
    for (const type of ["rawKeyDown", "keyUp"])
      await call("Input.dispatchKeyEvent", {
        type,
        code: "Escape",
        key: "Escape",
        windowsVirtualKeyCode: 27,
      });
  };
  await e(
    `${minimum}.focus();${minimum}.value="120";${maximum}.focus();${maximum}.value=""`,
  );
  await escape();
  assert.equal(await e(minimum + ".value"), "90");
  assert.equal(await e(maximum + ".value"), "200");
  assert.equal(await e(value("analysis_bpm")), undefined);
  await e(minimum + ".focus()");
  await escape();
  await wait("!" + byId("settings-library"));
  await settings();
  await click(byId("settings-library"));
  const limits = async (min, max) => {
    await e(
      "((a,b)=>{ a.focus();a.value=" +
        JSON.stringify(min) +
        ";b.focus();b.value=" +
        JSON.stringify(max) +
        ";b.blur();})(" +
        minimum +
        "," +
        maximum +
        ")",
    );
    await delay(150);
  };
  await limits("", "170");
  await wait(byId("reset-analysis_bpm"));
  assert.deepEqual(await e(value("analysis_bpm")), { min: null, max: 170 });
  await limits("30.5", "170");
  await wait(node(".bpmLimits [role=alert]"));
  assert.deepEqual(await e(value("analysis_bpm")), { min: null, max: 170 });
  await limits("160", "100");
  await wait(node(".bpmLimits [role=alert]"));
  assert.deepEqual(await e(value("analysis_bpm")), { min: null, max: 170 });
  await limits("", "");
  assert.deepEqual(await e(value("analysis_bpm")), { min: null, max: null });
  await limits("110", "");
  assert.deepEqual(await e(value("analysis_bpm")), { min: 110, max: null });
  await noOverflow(".settingRow");
  await shot("preferences-analysis");
  await click(byId("reset-analysis_bpm"));
  await wait(value("analysis_bpm") + " === undefined");
  assert.equal(await e(minimum + ".value"), "90");
  assert.equal(await e(maximum + ".value"), "200");
  await click(byId("settings-recording"));
  const format = node('[data-id="record.format"] select');
  await choose(format, "audio");
  await wait(value("record.format") + " === 'audio'");
  await click(byId("reset-page"));
  await wait(value("record.format") + " === undefined");
  assert.equal(await e(format + ".value"), "both");
  assert.equal(await e(value("view.camelot")), false);
  await click(byId("settings-back"));
  await click(byId("viewPrefs"));
  await click(byId("options-Waves"));
  await click(byId("pref-overview"));
  await choose(byId("wave-color"), "rgb");
  await wait(value("view.waveColor") + " === 'rgb'");
  await wait(node('[data-id^="reset-view.overview@"]'));
  await noOverflow(".prefChoice");
  await shot("preferences-waves");
  await click(byId("resetView"));
  await wait("!" + node('[data-id^="reset-view.overview@"]'));
  assert.equal(await e(value("view.waveColor")), "rgb");
  assert.equal(await e(value("view.camelot")), false);
  await click(byId("doneView"));
  await settings();
  await click(byId("settings-advanced"));
  assert.ok(await e("!!" + byId("live-eject")));
  assert.equal(
    await e("document.body.innerText.includes('Wait for room audio')"),
    false,
  );
  await click(byId("reset-all"));
  await e(byId("reset-all-confirm") + ".scrollIntoView({block:'nearest'})");
  await shot("preferences-confirm");
  await click(node(".resetAll button:not([data-id])"));
  assert.equal(await e(value("view.camelot")), false);
  await click(byId("reset-all"));
  await click(byId("reset-all-confirm"));
  await wait(value("view.camelot") + " === undefined");
  assert.equal(await e(value("view.waveColor") + " === undefined"), true);
  assert.equal(await e(value("room.listed")), true);
  const history = await e("JSON.parse(localStorage['test.settings']).about");
  for (const page of ["general", "recording", "advanced", "layout.Waves"])
    assert.ok(history.seen[page], page);
  assert.deepEqual(history.touched, []);
  await viewport(call, 760, 400);
  await call("Page.navigate", {
    url: "http://127.0.0.1:" + server.address().port + "/index.html?text=225",
  });
  await wait('document.documentElement.dataset.textPercent==="225"');
  await click(byId("title-settings"));
  await wait(byId("reset-page"));
  assert.ok(
    Math.min(...(await e(buttonInsets('[data-id="reset-page"]')))) >= 10,
  );
  await noOverflow(".settingsBody, .settingsHeading, .settingLine");
  await click(byId("settings-decks"));
  await noOverflow(".settingsBody, .pickupSettings");
  assert.deepEqual(edge.logs, []);
  console.log("Settings reset and page history checks passed.");
} finally {
  session.close();
}
