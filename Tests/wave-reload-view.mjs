// Run against a built desk. The replacement arrives while the mouse is down.
import assert from "node:assert/strict";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

function fixture() {
  const original = window.__TAURI_INTERNALS__.invoke;
  const d = snap.view.board.decks[0];
  const length = d.length;
  window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
    if (cmd === "transport_view")
      return {
        at: Math.round(performance.now() * 48),
        seeks: snap.token,
        levels: snap.view.levels,
        decks: snap.view.board.decks.map((deck) => ({
          ...deck,
          speed: 0,
          remaining: 0,
        })),
      };
    if (cmd === "waveform" && args.id === songs[4].id) {
      return new Promise((resolve) => {
        window.finish = () => resolve(fixtureWave("7"));
      });
    }
    return original(cmd, args);
  };
  window.replaceTrack = (index) => {
    d.id = songs[index]?.id ?? blank;
    d.rev++;
    d.length = index < 0 ? 0 : length;
    snap.token++;
    dispatchEvent(new Event("desk-changed"));
  };
  window.waves = () =>
    ["wave0", "overview0"].map((name) =>
      document.querySelector('.wave[data-point="' + name + '"]'),
    );
  window.surfaces = () =>
    waves().map((wave) => wave.querySelector(".waveSurface canvas"));
  window.ready = (index) =>
    waves().every(
      (wave) => wave?.dataset.loadedId === songs[index].id && wave.dataset.bins,
    );
}

const { e, call, install, navigate, until, dispose, edge } = await openDesk(
  "wave-reload",
  process.argv[2],
  () => process.argv[3],
);
try {
  await install(mock + "\n(" + fixture.toString() + ")();");
  for (const wave of [0, 1]) {
    await navigate("library=20&wave=" + wave);
    await until("window.ready?.(0)");
    const { x, y } = await e(`(() => {
    window.initial = surfaces();
    window.initialNeedle = getComputedStyle(waves()[1].querySelector(".needle")).transform;
    const b = waves()[${wave}].getBoundingClientRect();
    return { x:b.left+b.width*.32, y:b.top+b.height*.5 };
  })()`);
    const mouse = (type, dx, buttons) =>
      call("Input.dispatchMouseEvent", {
        type,
        x: x + dx,
        y,
        button: "left",
        buttons,
        clickCount: 1,
      });
    await mouse("mousePressed", 0, 1);
    await mouse("mouseMoved", 50, 1);
    if (wave === 0) await until("sent.some(r=>r.change?.op==='scrub_to')");
    else {
      await until(
        "getComputedStyle(waves()[1].querySelector('.needle')).transform!==initialNeedle",
      );
      assert.equal(
        await e("sent.some(r=>['scrub_to','seek'].includes(r.change?.op))"),
        false,
      );
    }
    await e("replaceTrack(4)");
    await until("window.finish && waves().every(w=>!w.dataset.bins)");
    await mouse("mouseReleased", 60, 0);
    await e("finish()");
    await until("ready(4)");
    assert.equal(
      await e("sent.some(r=>r.change?.id===songs[4].id)"),
      false,
      "releasing an old drag must not seek the new track",
    );
    await e("replaceTrack(-1)");
    await until(
      "waves().every(w=>!w.classList.contains('loaded') && !w.dataset.bins)",
    );
    await e("replaceTrack(0)");
    await until("ready(0)");
    assert.ok(
      await e("surfaces().every((s,i)=>s && s===initial[i])"),
      "reloading a deck must keep both drawing surfaces",
    );
  }
  assert.deepEqual(edge.logs, []);
} finally {
  await dispose();
}
