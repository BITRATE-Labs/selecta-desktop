import console from "node:console";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const session = await openDesk("route");
const { call, e, shot, until, key } = session;
try {
  await session.install(`${mock}
  {
    snap.room.online=true;
    window.edits=[];
    const {invoke}=window.__TAURI_INTERNALS__;
    window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
      const q=a?.req;
      if(q?.cmd==="playlist" && q.action==="insert") {
        const list=catalog.playlists.find(l=>l.key===q.key);
        list.ids.push(...q.ids);
        edits.push(q);
        snap.generation++;window.dispatchEvent(new Event("desk-changed"));
        return null;
      }
      if(q?.cmd==="library")return structuredClone({...await invoke(cmd,a),generation:snap.generation});
      return invoke(cmd,a);
    };
  }`);
  await session.navigate("library=120&empty");
  const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
  const loads = 'sent.filter(r=>r.change.op==="select").map(r=>r.change.side)';
  const spot = async (selector) => {
    await until(`!!${q(selector)}`);
    return e(
      `(()=>{const r=${q(selector)}.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`,
    );
  };
  const press = async (pos, button = "left", clickCount = 1) => {
    await call("Input.dispatchMouseEvent", {
      type: "mousePressed",
      ...pos,
      button,
      buttons: button === "left" ? 1 : 2,
      clickCount,
    });
    await call("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      ...pos,
      button,
      buttons: 0,
      clickCount,
    });
  };
  const pick = async (letter = "k", twice = false) => {
    const base = {
      key: letter,
      code: "Key" + letter.toUpperCase(),
      windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0),
      modifiers: 2,
    };
    await call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
    await call("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    await until('document.activeElement?.dataset.id==="quick-find"');
    await call("Input.insertText", { text: "Night Drive 98" });
    await until(
      `${q("[data-id=quick-track]")}?.innerText.includes("Night Drive 98")`,
    );
    const hit = await spot("[data-id=quick-track]");
    await press(hit);
    if (twice) await press(hit, "left", 2);
    await until(
      '!!document.querySelector(".placingTrack") && !document.querySelector("dialog[open]")',
    );
  };
  await until('document.querySelectorAll("[data-track]").length>3');
  await press(await spot('[data-pane="1"] [data-source="mine-1"]'));
  await pick("k", true);
  await shot("targets");
  assert.equal(
    await e(
      '[...document.querySelectorAll("[data-place] span")].every(el=>el.scrollWidth <= el.clientWidth + 1)',
    ),
    true,
    "full destination labels",
  );
  assert.deepEqual(await e(loads), []);
  const destinations = await e(
    '[...document.querySelectorAll("[data-place]")].map(t=>t.dataset.place)',
  );
  for (const place of ["deck-0", "wave-1", "channel-2", "pane-0", "pane-1"])
    assert.ok(destinations.includes(place), place);
  const highlighted = `[...document.querySelectorAll("[data-place-hover]")]
    .filter(t=>getComputedStyle(t).boxShadow.includes("2px"))
    .map(t=>t.dataset.place).sort()`;
  for (const where of ["channel-1", "wave-1", "deck-0", "pane-1"]) {
    await call("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      ...(await spot("[data-place=" + where + "]")),
    });
    const side = where.slice(-1);
    assert.deepEqual(
      await e(highlighted),
      where.startsWith("pane")
        ? []
        : ["channel-", "deck-", "wave-"].map((name) => name + side),
      where,
    );
    if (where === "channel-1") await shot("matched-targets");
  }
  await e('document.querySelector("[data-place=deck-2]").focus()');
  assert.deepEqual(await e(highlighted), ["channel-2", "deck-2", "wave-2"]);
  await key("Escape");
  await until('!document.querySelector(".placingTrack")');
  assert.deepEqual(await e(highlighted), []);
  await pick("f");
  await press(await spot("[data-place=pane-0]"));
  await until(
    `${q('[data-pane="0"] .song.selected')}?.innerText.includes("Night Drive 98")`,
  );
  await pick();
  await press(await spot("[data-place=pane-1]"));
  await until("edits.length===1");
  assert.equal(await e("edits[0].key"), "mine-1");
  assert.equal(
    await e('edits[0].ids[0]===songs.find(s=>s.title==="Night Drive 98").id'),
    true,
  );
  assert.deepEqual(await e(loads), []);
  await pick();
  await press(await spot("[data-place=deck-0]"), "right");
  await until('!document.querySelector(".placingTrack")');
  assert.deepEqual(await e(loads), []);
  await pick();
  await press(await spot("[data-place=wave-1]"));
  await until(loads + ".length===1");
  await pick();
  await press(await spot("[data-place=deck-0]"));
  await until(loads + ".length===2");
  assert.deepEqual(await e(loads), [1, 0]);
  await pick();
  assert.equal(
    await e('document.querySelectorAll(".monitor [data-place]").length'),
    0,
  );
  const mixer = await spot("[data-point=channel2] [data-place=channel-2]");
  await press(mixer);
  await until(loads + ".length===3");
  assert.deepEqual(await e(loads), [1, 0, 2]);
  await until('!document.querySelector(".placingTrack")');
  await delay(100);
  assert.deepEqual(session.edge.logs, []);
  console.log(
    "Ctrl+K and Ctrl+F placement, no accidental second click, two cancellations, show, append, waveform, deck and mixer passed",
  );
} catch (error) {
  await shot("failed");
  console.error(
    await e(
      'JSON.stringify({holds:[...document.querySelectorAll("[data-place]")].map(t=>[t.dataset.place,t.innerText]),actions:edits.length,loads:sent.filter(r=>r.change.op==="select").map(r=>r.change.side),toast:document.querySelector(".toast")?.innerText})',
    ),
  );
  throw error;
} finally {
  await session.dispose();
}
