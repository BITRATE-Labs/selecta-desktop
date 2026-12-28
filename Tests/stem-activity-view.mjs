// Run after npm run build. No local stem engine, profile or audio device.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { navigate, call, e, shot, size, until, install, dispose } =
  await openDesk("stems");
const source =
  mock +
  `
  snap.stems={available:true,decks:n8(()=>null)};
  window.activity=(activity,queued=false)=>{
    snap.stems.activity=activity;
    snap.stems.decks[0]=queued?{preparing:true,ready:[]}:null;
    snap.token++;
    window.dispatchEvent(new Event("desk-changed"));
  };
  window.badge=()=>document.querySelector('[data-id="stem-activity"]');
  window.tip=()=>document.querySelector(".deckHint")?.textContent;
  window.pos=el=>{const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height]};
  window.placement=()=>[...document.querySelector(".stemSlot").parentElement.children].filter(el=>!el.matches(".stemSlot")).map(pos);
`;
try {
  await install(source);
  await navigate("empty");
  await until("!!document.querySelector('.stemSlot')");
  await delay(500);
  for (const width of [1440, 1024, 800, 760]) {
    await size(width, width === 1440 ? 900 : 670);
    await delay(180);
    const before = await e("placement()");
    assert.equal(await e("!!badge()"), false);
    await e("activity({cpu:8})");
    await until("!!badge()");
    await delay(160);
    const [x, y, w, h] = await e("pos(badge())");
    assert.ok(
      w >= 20 && h >= 20 && x > 0 && x + w <= width && y >= 0,
      JSON.stringify({ width, x, y, w, h }),
    );
    assert.ok(
      await e(
        "document.elementFromPoint(" +
          [x + w / 2, y + h / 2].join(",") +
          ")===badge()",
      ),
    );
    assert.deepEqual(await e("placement()"), before);
    assert.equal(await e("badge().getAnimations({subtree:true}).length"), 2);
    await call("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: x + w / 2,
      y: y + h / 2,
    });
    await until("tip()?.includes('8% of total CPU')");
    await e("activity({cpu:13})");
    await until("tip()?.includes('13% of total CPU')");
    await shot("stem-" + width);
    // Keep a stationary hover over a short handoff. A queued deck alone
    // does not imply that the helper is using any CPU.
    await e("window.firstBadge=badge();activity(null,true)");
    await until("badge()?.dataset.queued && tip()==='Stems queued'");
    assert.equal(await e("badge().hasAttribute('aria-description')"), false);
    await until(
      "badge()?.getAnimations({subtree:true}).every(a=>a.playState==='paused')",
    );
    await e("activity({cpu:7},true)");
    await until("tip()?.includes('7% of total CPU')");
    assert.equal(await e("badge()===window.firstBadge"), true);
    await call("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    await until("!badge().getAnimations({subtree:true}).length");
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
    await call("Emulation.setEmulatedMedia", { features: [] });
    await e("activity(null)");
    await until("!badge() && !tip()");
    await e("activity(null,true)");
    await delay(120);
    assert.equal(await e("!!badge()"), false);
    await e("activity({cpu:4})");
    await until("!!badge()");
    await e("activity(null,true)");
    await until("!badge()");
    console.log(
      width,
      "px, stable controls, hover, live CPU, reduced motion, idle",
    );
  }
} finally {
  await dispose();
}
