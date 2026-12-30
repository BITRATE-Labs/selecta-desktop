// The webcam layer in the real UI and the real Stage page, in headless Edge
// with a made-up camera. Run `npm run build` first.
// Usage: node Tests/webcam-view.mjs [png folder] [camera.mjpeg]
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { controls } from "../web/cdp.mjs";
import { rig } from "./webcam-rig.mjs";

const temp = mkdtempSync(join(tmpdir(), "selecta-webcam-"));
const folder = resolve(process.argv[2] ?? temp);
const media = join(temp, "media");
mkdirSync(media);
// A logo with a hole beside it: the left half of a 2 x 1 picture is solid.
writeFileSync(
  join(media, "crew.png"),
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAYAAACinX6EAAAARklEQVR42u3QQREAMAzDsGb8OWcw+qhMwHdK285iSbL5f3M8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABwoQ+f3ARADuPpCAAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const r = await rig(folder, { video: process.argv[3], media });
let checks = 0;
const ok = (value, what) => (checks++, assert.ok(value, what));
const same = (a, b, what) => (checks++, assert.deepEqual(a, b, what));
try {
  const { page } = r.edge;
  const { click, size } = controls(page);
  const e = page.evaluate;
  const until = async (what, test, ms = 15000) => {
    const began = performance.now();
    while (performance.now() - began < ms) {
      if (await test()) return performance.now() - began;
      await delay(20);
    }
    await page.shot("timeout");
    console.error(r.edge.logs.slice(-8).join("\n"), r.desk.sent.slice(-6));
    throw Error("Timed out: " + what);
  };
  const press = async (text, inside = ".vjDesk:not(.vjHidden)") => {
    await until("button " + text, () =>
      e(`(()=>{document.querySelectorAll("[data-test]").forEach(b=>b.removeAttribute("data-test"));
      const b=[...document.querySelectorAll(${JSON.stringify(inside)}+" button")].find(b=>b.textContent.trim()===${JSON.stringify(text)}&&!b.disabled&&b.getClientRects().length&&!b.closest("[inert]"));
      if(b)b.dataset.test="";return !!b})()`),
    );
    await click("[data-test]");
  };
  const status = () =>
    e(`document.querySelector(".cameraFields [role=status]")?.textContent`);
  // A busy PC can need ten seconds to start the browser's camera service.
  const says = (text) =>
    until(text, async () => (await status())?.startsWith(text), 60000);
  const running = () => e(`opened.filter(t=>t.readyState==="live").length`);
  const open = async () => {
    await page.call("Page.navigate", { url: r.origin + "/index.html" });
    await until("the window", () =>
      e(`!!document.querySelector('[data-agent="visuals.open"]')`),
    );
    // The camera sign can appear beside this button and move it.
    await until("Visuals", async () => {
      if (await e(`!!document.querySelector('[data-agent="visuals.layout"]')`))
        return true;
      await click('[data-agent="visuals.open"]');
      await delay(500);
    });
  };
  const { obs } = r;
  await obs.call("Page.navigate", { url: r.stage + "?live=simple" });
  /** Mean change between two moments, or colour, of a part of a page. */
  const look = (p, [x, y, w, h]) =>
    p.evaluate(`(()=>{const c=document.querySelector("canvas"),k=c.width/1280;
      const o=new OffscreenCanvas(32,18).getContext("2d");o.drawImage(c,${x}*k,${y}*k,${w}*k,${h}*k,0,0,32,18);
      return [...o.getImageData(0,0,32,18).data].filter((_,i)=>i%4<3)})()`);
  const differ = (a, b) =>
    a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;
  await size(1440, 900);
  await page.call("Page.bringToFront");
  await open();
  await click('[data-agent="visuals.layout"]');

  // An agent's click adds the layer and opens nothing.
  await until("the layer buttons", () =>
    e(
      `[...document.querySelectorAll(".layerTools button")].some(b=>b.textContent==="Webcam")`,
    ),
  );
  await e(
    `[...document.querySelectorAll(".layerTools button")].find(b=>b.textContent==="Webcam").click()`,
  );
  await says("Camera off");
  await e(
    `[...document.querySelectorAll(".cameraFields button")].find(b=>b.textContent==="Turn on").click()`,
  );
  await delay(400);
  same(await running(), 0, "a script opened a camera");
  same(r.desk.sent.filter((s) => s.action === "open").length, 0);
  ok(
    await e(
      `[...document.querySelectorAll("button")].filter(b=>/Turn on|Turn off/.test(b.textContent)).every(b=>b.closest("[data-agent-secret]"))`,
    ),
    "every camera switch is hidden from agents",
  );

  // The DJ's own click does.
  await press("Turn on", ".cameraFields");
  await says("Camera on");
  same(await running(), 1);
  same(r.desk.count, 0, "Preview pictures stay in the window");
  await press("Rounded", ".cameraFields");
  await page.shot("editor");
  // A scripted Take is refused. A real one goes to OBS.
  await click('[data-agent="visuals.switch"]');
  await until("Take", () => e(`!document.querySelector(".vjTake").disabled`));
  await e(`document.querySelector(".vjTake").click()`);
  await delay(300);
  same(r.desk.shows, {});
  ok(
    /your own Take/.test(
      await e(`document.querySelector(".vjWarning")?.textContent`),
    ),
  );
  await click(".vjTake");
  await until("Program", () => r.desk.shows.simple);
  await until("frames in OBS", () => r.desk.count > 3);
  await delay(800);
  await page.shot("switcher");
  await obs.shot("obs");

  // A light picture under it, so the camera's own dark parts still count.
  const zones = [
    { id: "main", rect: [0, 0, 1280, 720], content: "blank", color: "#e8f0e0" },
    {
      id: "a",
      rect: [40, 40, 400, 400],
      content: "webcam",
      shape: "round",
      overlay: true,
      inset: 0,
    },
    {
      id: "b",
      rect: [600, 40, 600, 300],
      content: "webcam",
      shape: "logo",
      src: "crew.png",
      overlay: true,
      inset: 0,
    },
  ];
  const take = async (change) => {
    r.desk.shows.simple = {
      revision: r.desk.shows.simple.revision + 1,
      fadeMs: 0,
      layout: {
        name: "Two",
        size: [1280, 720],
        background: "#e8f0e0",
        zones: zones.map((z) => ({ ...z, ...change?.[z.id] })),
      },
    };
    await delay(900);
  };
  const back = (px) =>
    differ(
      px,
      px.map((_, i) => [232, 240, 224][i % 3]),
    );
  const face = [200, 200, 80, 80];
  const shown = async () => back(await look(obs, face)) > 10;
  const clear = async () => back(await look(obs, face)) < 2;
  // Timed in the page, with the page's own longest wait beside it: on a full
  // processor the picture can only leave when the page gets a turn. The one-second rule itself is in
  // Tests/stage-camera.test.mjs.
  const clears = async (what, act) => {
    const seen = obs.evaluate(`new Promise(done=>{
      const c=document.querySelector("canvas"),o=new OffscreenCanvas(1,1).getContext("2d",{willReadFrequently:true});
      const began=performance.now();let last=began,gap=0;
      const look=()=>{const t=performance.now(),k=c.width/1280;gap=Math.max(gap,t-last);last=t;
        o.drawImage(c,200*k,200*k,80*k,80*k,0,0,1,1);const [r,g,b]=o.getImageData(0,0,1,1).data;
        if(Math.abs(r-232)+Math.abs(g-240)+Math.abs(b-224)<6||t-began>60000)done({at:Date.now(),gap});
        else requestAnimationFrame(look)};
      requestAnimationFrame(look)})`);
    r.desk.off = 0;
    const pressed = Date.now();
    await act();
    const { at, gap } = await seen;
    const ms = at - (r.desk.off || pressed);
    console.log(
      `${what} to a clear picture in OBS: ${Math.round(ms)} ms (longest wait of the page ${Math.round(gap)} ms)`,
    );
    await until(what + " to leave nothing", clear, 3000);
    checks++;
    ok(ms < 5000 + 4 * gap, what + " took " + ms);
  };
  await take();
  await until("the camera in OBS", shown);
  checks++;

  // Minimised: pictures go on. A window that waits for its screen sends none.
  const perSecond = async () => {
    const before = r.desk.count;
    await delay(3000);
    return (r.desk.count - before) / 3;
  };
  const normal = await perSecond();
  const { windowId } = await page.call("Browser.getWindowForTarget");
  await page.call("Browser.setWindowBounds", {
    windowId,
    bounds: { windowState: "minimized" },
  });
  const rate = await perSecond();
  console.log(
    `Pictures a second: ${normal.toFixed(1)}, minimised ${rate.toFixed(1)}`,
  );
  ok(rate > 3, "a minimised window keeps sending");
  await page.call("Browser.setWindowBounds", {
    windowId,
    bounds: { windowState: "normal" },
  });
  await page.call("Page.bringToFront");
  // Visuals closed: the same.
  await click('[data-agent="visuals.close"]');
  const closed = await perSecond();
  console.log(`Visuals closed: ${closed.toFixed(1)}`);
  ok(closed > 3, "closing Visuals keeps the camera on");
  ok(
    await e(
      `!!document.querySelector(".cameraButton.on")?.getClientRects().length`,
    ),
    "the sign stays on the deck view",
  );

  // And in a small window or with large text, where the header drops words.
  for (const [width, text] of [
    [1366, "normal"],
    [1240, "normal"],
    [1024, "normal"],
    [1440, "largest"],
  ]) {
    await size(width, 768);
    await e(`document.documentElement.dataset.text=${JSON.stringify(text)}`);
    await delay(300);
    ok(
      await e(
        `(()=>{const b=document.querySelector(".cameraButton.on"),r=b.getBoundingClientRect();
        return b.textContent==="Camera live · Turn off"&&r.left>=0&&r.right<=innerWidth&&b.scrollWidth<=b.clientWidth+1&&
        [.1,.5,.9].every(k=>document.elementFromPoint(r.x+r.width*k,r.y+r.height/2)===b)})()`,
      ),
      `the sign is whole at ${width}, ${text}`,
    );
    await page.shot("sign-" + width + "-" + text);
  }
  await e(`document.documentElement.dataset.text="normal"`);
  await size(1440, 900);

  // Off from the deck view, and OBS clears.
  ok(
    /^rgb\(74, 22, 32\)$/.test(
      await e(
        `getComputedStyle(document.querySelector(".cameraButton")).backgroundColor`,
      ),
    ),
    "the sign is red on the deck view",
  );
  // A double click turns it off, and not on again.
  await clears("Off", async () => {
    const [x, y] = await e(
      `(()=>{const r=document.querySelector(".cameraButton").getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`,
    );
    for (const clickCount of [1, 2])
      for (const type of ["mousePressed", "mouseReleased"])
        await page.call("Input.dispatchMouseEvent", {
          ...{ type, x, y, button: "left", clickCount },
        });
  });
  same(await running(), 0, "the device is closed");
  // The sign takes no click in its first second.
  await delay(1100);
  await click(".cameraButton");
  await until("on again", shown);

  // Faults. OBS never holds a face.
  await click('[data-agent="visuals.open"]');
  await click('[data-agent="visuals.layout"]');
  const selectCamera = () =>
    click('.vlItem:has([aria-label="Hide layer Webcam1"]) .vlPick');
  await selectCamera();
  await says("Camera live");
  await clears("Pulled out", () =>
    e(
      `fault="NotFoundError";opened.at(-1).stop();opened.at(-1).dispatchEvent(new Event("ended"))`,
    ),
  );
  await says("Camera unplugged");
  await e(
    `fault="";navigator.mediaDevices.dispatchEvent(new Event("devicechange"))`,
  );
  await says("Camera live");
  same(await running(), 1, "one camera after a replug");
  await press("Turn off", ".cameraFields");
  ok(
    !(await e(`document.activeElement.closest(".cameraFields")`)),
    "a key after Turn off does not turn it on",
  );
  // Program has a webcam, so a second layer waits for the clear word.
  await press("Webcam", ".layerTools");
  await delay(1100);
  same(await running(), 0, "adding a layer never goes live by itself");
  await press("Undo");
  await selectCamera();
  await e(`fault="NotReadableError"`);
  await press("Go live", ".cameraFields");
  await says("Another program is using the camera");
  await e(`fault=""`);
  await says("Camera live");
  await press("Turn off", ".cameraFields");
  await r.permit("denied");
  await delay(1100);
  await press("Go live", ".cameraFields");
  await says("Windows blocks the camera");
  ok(
    await e(
      `[...document.querySelectorAll(".vjWarning button")].some(b=>b.textContent==="Open camera settings")`,
    ),
  );
  await e(
    `document.querySelector(".cameraFields").scrollIntoView({block:"center"})`,
  );
  await delay(300);
  await page.shot("blocked");
  await r.permit("granted");
  await press("Try again", ".cameraFields");
  await says("Camera live");

  // Two surfaces at once, one crop each, from one camera.
  await take();
  await until("the camera in OBS", shown);
  ok(back(await look(obs, [42, 42, 30, 30])) < 2, "its corners are clear");
  ok(back(await look(obs, [630, 100, 200, 200])) > 10, "the logo is filled");
  ok(back(await look(obs, [940, 100, 200, 200])) < 2, "its hole is clear");
  same(await running(), 1, "one camera for both");
  await obs.shot("two");
  const plain = await look(obs, [100, 100, 280, 280]);
  for (const [what, change] of [
    ["crop", { zoom: 3, panX: 1 }],
    ["mirror", { mirror: true, zoom: 2, panX: 0.6 }],
    ["effects", { stack: ["mono", "zoom"] }],
    ["opacity", { opacity: 0.3 }],
    ["move", { rect: [200, 300, 400, 400] }],
    ["mask", { mask: "crew.png" }],
  ]) {
    await take({ a: change });
    await until(
      what + " to change the picture",
      async () => differ(await look(obs, [100, 100, 280, 280]), plain) > 4,
    );
    checks++;
  }
  await take({ a: { border: 0.06, glow: 1, borderColor: "#ff0000" } });
  await until("a red border", async () => {
    const ring = await look(obs, [232, 86, 16, 8]);
    return ring[0] > ring[1] * 1.3;
  });
  checks++;

  // Green screen, with a video of a DJ before one: the wall goes, the DJ stays.
  await take({ a: { shape: "full" } });
  const wall = [44, 60, 30, 30];
  const seen = await look(obs, wall);
  const color = [0, 1, 2]
    .map((c) => seen.filter((_, i) => i % 3 === c))
    .map((v) => Math.round(v.reduce((a, b) => a + b) / v.length));
  if (process.argv[3] && color[1] > 1.5 * Math.max(color[0], color[2])) {
    const key =
      "#" + color.map((v) => v.toString(16).padStart(2, "0")).join("");
    await take({ a: { shape: "full", key, keyStrength: 0.8 } });
    await until(key + " to go", async () => back(await look(obs, wall)) < 6);
    ok(back(await look(obs, face)) > 10, "the DJ stays");
    checks++;
    await obs.shot("key");
  }

  // What is live is saved by itself. Exported and opened on another PC.
  await until("the save", () => r.desk.library.simple);
  // Saving can move the page under a click. Ask again until it lands.
  await until("the export", async () => {
    await press("Export");
    return r.desk.exported;
  });
  const saved = await e(`localStorage.getItem("selecta-camera")`);
  ok(saved.length > 10);
  const labels = await e(
    `navigator.mediaDevices.enumerateDevices().then(l=>l.map(d=>d.label).filter(Boolean))`,
  );
  ok(labels.length, "the browser names its cameras");
  const written = JSON.stringify([
    r.desk.exported,
    r.desk.library,
    r.desk.shows,
    r.desk.sent,
  ]);
  for (const word of [saved, ...labels])
    ok(
      !written.includes(JSON.stringify(word).slice(1, -1)),
      "a layout or request names the camera",
    );
  same(
    r.desk.exported.layout.zones.find((z) => z.id === "Webcam1")?.content,
    "webcam",
  );

  // The window closes: OBS clears by itself.
  await take();
  await until("the camera in OBS", shown);
  await clears("Window closed", () =>
    page.call("Page.navigate", { url: "about:blank" }),
  );
  // Restarted: off, and it says so.
  r.desk.camera.on = false;
  await open();
  same(await running(), 0, "off after a restart");
  same(
    await e(`document.querySelector(".vjBar .cameraButton").textContent`),
    "Camera off · Go live",
  );
  await delay(1100);
  await click(".vjBar .cameraButton");
  await until("on after a restart", async () => (await running()) === 1);
  await click(".vjBar .cameraButton");
  // The same layout on another PC, which has never chosen a camera.
  await e(`localStorage.clear()`);
  r.desk.camera.start = true;
  // No click here: the sign can appear under it, and would turn it off.
  await page.call("Page.navigate", { url: r.origin + "/index.html" });
  await until(
    "the start choice",
    () => e(`window.opened?.filter(t=>t.readyState==="live").length===1`),
    60000,
  );
  checks++;
  const errors = r.edge.logs.filter(
    (l) => /error|exception/i.test(l) && !/409|404|favicon|about:blank/.test(l),
  );
  same(errors, []);
  console.log(`Webcam layer passed, ${checks} checks`);
} finally {
  r.close();
}
