// Test physical control positions, instead of assuming an odd-numbered deck
// always sits on the left. Uses a real layout with synthetic tracks.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { install, navigate, size, shot, e, until, dispose, edge, call } =
  await openDesk("inward");
const scene =
  mock +
  `
{
  catalog.jumps=[-1,1,-4,4,-16,16,-64,64];
  snap.pads.banks.fill("jump");
  for (const deck of snap.view.board.decks) deck.owner="solo";
  snap.view.board.decks[1].playing=false;
  snap.view.board.decks[3].playing=true;
  songs[0].title="Up";
  songs[0].artist="Solo";
  songs[1].title="Long Way Home (Extended Club Mix) ".repeat(4);
  songs[1].artist="Test act with a long name".repeat(4);
  window.idButton=s=>document.querySelector('[data-id="'+s+'"]');
  window.slider=label=>document.querySelector('.preferences [aria-label="'+label+'"]');
  window.adjust=(label,n)=>{
    const i=slider(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,n);
    i.dispatchEvent(new Event("input",{bubbles:true}));
  };
  const box=el=>el.getBoundingClientRect();
  window.labels=()=>Array.from(document.querySelectorAll(".wideWave"),lane=>{
    const needle=box(lane.querySelector(".needle"));
    const badge=lane.querySelector(".waveId"), title=lane.querySelector(".waveName");
    const r=box(lane), b=box(badge), n=title&&box(title);
    const hasTitle=!!n?.width;
    const css=getComputedStyle(badge);
    return {number:badge.textContent,playing:lane.dataset.playing,
      width:b.width,hasIcon:getComputedStyle(badge, "::after").content!=="none",
      filled:css.backgroundColor===css.borderLeftColor,
      title:hasTitle?Math.round(n.width):0,
      plate:!title || getComputedStyle(title).backgroundColor!=="rgba(0, 0, 0, 0)",
      inBounds:b.left>=r.left && b.right<=needle.left-8 && b.top>=r.top-1 && b.bottom<=r.bottom+1 &&
        (!hasTitle||(n.left>=r.left && n.right<=b.left-3 && n.top>=r.top-1 && n.bottom<=r.bottom+1)),
      independent:!badge.closest(".waveName") && getComputedStyle(badge.parentElement).backgroundColor==="rgba(0, 0, 0, 0)",
      x:Math.round(b.right),head:Math.round(100*(needle.left-r.left)/r.width)
    };
  });
  window.deckOrder=()=>Array.from(document.querySelectorAll(".deckColumn .deck"),deck=>{
      const r=box(deck), play=box(deck.querySelector(".play")), pads=box(deck.querySelector(".bankModes")),rail=box(deck.querySelector(".tempoRail"));
      const badge=box(deck.querySelector(".deckNo")), eject=box(deck.querySelector(".eject")), info=box(deck.querySelector(".trackInfo"));
      const left=r.left<innerWidth*.5;
      const ejectInside=left? info.right<=eject.left && eject.right<=badge.left : badge.right<=eject.left && eject.right<=info.left;
      return {left, ejectInside, inward:left?play.x>pads.x && pads.x>rail.x : play.x<pads.x && pads.x<rail.x};
    });
}`;
const press = async (id) => {
  await until('!!idButton("' + id + '")');
  await e('idButton("' + id + '").click()');
};
const offset = "Track info distance from playhead",
  position = "Playhead position";
async function inspect(n = 4) {
  await delay(110);
  const list = await e("labels()");
  assert.equal(list.length, n);
  assert.ok(
    list.every(
      (x) =>
        x.independent &&
        x.inBounds &&
        !x.hasIcon &&
        x.width === list[0].width &&
        (x.playing == null || x.filled === (x.playing === "true")),
    ),
    JSON.stringify(list),
  );
  assert.ok(
    Math.max(...list.map((v) => v.x)) - Math.min(...list.map((v) => v.x)) <= 1,
  );
  return list;
}
async function set(label, x) {
  await e("adjust(" + JSON.stringify(label) + "," + x + ")");
  await until("slider(" + JSON.stringify(label) + ").valueAsNumber===" + x);
}
try {
  await install(scene);
  await navigate("library=300&playing");
  await until('document.querySelectorAll(".waveName").length===4');
  assert.ok(await e("labels().every((l) => l.plate)"), "titles stay readable");
  await size(1366, 768);
  await until('document.querySelector(".waveName span")?.offsetWidth>0');
  const { x, y, id, side } = await e(`(() => {
    const artist = document.querySelector(".waveName span");
    const side = Number(artist.closest(".wideWave").querySelector(".waveId").textContent) - 1;
    const {left,top,width,height} = artist.getBoundingClientRect();
    window.fromWave = [];
    addEventListener("dragover", e => fromWave.push([e.dataTransfer.getData("application/x-selecta-desktop-track"), ...e.dataTransfer.types]),true);
    sent.length=0;
    return {x:left+width/2,y:top+height/2,id:snap.view.board.decks[side].id,side};
  })()`);
  const mouse = (type, dx = 0) =>
    call("Input.dispatchMouseEvent", {
      type,
      x: x + dx,
      y,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
    });
  await mouse("mousePressed");
  await mouse("mouseReleased");
  await until('!!document.querySelector(".trackOptions [data-load]")');
  for (const type of ["keyDown", "keyUp"])
    await call("Input.dispatchKeyEvent", {
      type,
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
  await until('!document.querySelector(".trackOptions")');
  await mouse("mousePressed");
  await mouse("mouseMoved", -16);
  await until("fromWave.length>0");
  await mouse("mouseReleased", -16);
  assert.equal(await e("fromWave[0][0]"), id);
  assert.ok(
    (await e("fromWave[0]")).includes(
      "application/x-selecta-desktop-deck-" + side,
    ),
  );
  assert.equal(await e('!!document.querySelector(".trackOptions")'), false);
  assert.deepEqual(await e("sent.map(r=>r.change.op)"), []);
  for (const [w, h] of [
    [1366, 768],
    [760, 432],
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
  ]) {
    await size(w, h);
    await delay(250);
    const labels = await inspect();
    assert.ok(labels.every((d) => d.head === 30));
    assert.equal(labels.find((x) => x.number === "1").playing, "true");
    assert.equal(labels.find((x) => x.number === "2").playing, "false");
    const decks = await e("deckOrder()");
    assert.equal(decks.length, 4);
    assert.ok(
      decks.every((k) => k.inward && k.ejectInside),
      JSON.stringify(decks),
    );
    if (w > 760)
      assert.ok(
        labels.find((d) => d.number === "1").title <
          labels.find((d) => d.number === "2").title,
      );
    console.log(
      w,
      labels.map((k) => [k.x, k.title]),
      await e(
        '[...document.querySelectorAll("[aria-label=\\"Track list\\"]")].map(r=>r.querySelectorAll("[role=listitem]").length)',
      ),
    );
    await shot("desk-" + w);
  }
  await size(1440, 900);
  await press("viewPrefs");
  await press("options-Waves");
  const hover = await e(`(()=>{
    const row=slider("Deck waveform height").closest(".prefChoice");
    const body=row.closest(".prefBody");
    const area=body.getBoundingClientRect(), r=row.getBoundingClientRect();
    return {x:area.left+body.clientLeft,y:r.top+r.height/2,width:body.clientWidth};
  })()`);
  for (const x of [hover.x + 2, hover.x + hover.width - 2]) {
    await call("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y: hover.y,
    });
    assert.ok(
      await e(`(()=>{
      const row=slider("Deck waveform height").closest(".prefChoice");
      const body=row.closest(".prefBody");
      return row.matches(":hover") && getComputedStyle(row).backgroundColor!=="rgba(0, 0, 0, 0)" &&
        body.scrollWidth===body.clientWidth;
    })()`),
      "the layout row highlights to either edge without side scrolling",
    );
  }
  await shot("wave-height-hover");
  for (const head of [10, 30, 90]) {
    await set(position, head);
    let previous = Infinity;
    for (const back of [0, 50, 100]) {
      await set(offset, back);
      const now = (await inspect())[0];
      assert.equal(now.head, head);
      assert.ok(now.x < previous, JSON.stringify(now));
      previous = now.x;
    }
  }
  await set(position, 50);
  await set(offset, 25);
  await shot("options");
  // A press on the desk closes the panel. One inside it does not.
  const down = (at) =>
    e(
      `void document.querySelector("${at}").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,button:0}))`,
    );
  const panel = '!!document.querySelector(".preferences")';
  await down(".preferences .prefsHead");
  assert.equal(await e(panel), true);
  await down(".mixer");
  await until("!document.querySelector('.preferences')");
  await e('document.querySelector(".layoutButton").click()');
  await until(panel);
  await press("options-Waves");
  await press("pref-waveNames");
  await until('!document.querySelector(".waveName")');
  await inspect();
  await press("pref-playingEdge");
  await until('!document.querySelector(".wideWave[data-playing]")');
  await press("options-Decks");
  await press("pref-inward");
  await until("deckOrder().filter(d=>d.left).every(d=>!d.inward)");
  await press("doneView");
  await navigate("library=300&playing&again");
  await until('!!document.querySelector(".waveIdentity")');
  const saved = await inspect();
  assert.ok(saved.every((d) => d.head === 50 && !d.title && d.playing == null));
  await press("viewPrefs");
  await press("options-Waves");
  assert.equal(await e('slider("' + offset + '").valueAsNumber'), 25);
  await press("resetView");
  await until("labels()[0].head===30 && labels()[0].title>0");
  assert.equal(await e('slider("' + offset + '").valueAsNumber'), 50);
  await press("doneView");
  await navigate("library=300&playing&flx&decks=2&text=125");
  await until('document.querySelectorAll(".waveIdentity").length===2');
  await inspect(2);
  await shot("controller");
  assert.deepEqual(edge.logs, []);
  console.log(
    "Track info position, playing cue, inward layout and saved choices passed",
  );
} finally {
  await dispose();
}
