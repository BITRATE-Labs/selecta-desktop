// Only drive the replay control in the generated one-track profile.
import { setTimeout as delay } from "node:timers/promises";
import { socket, call, evaluate, until } from "./lab-webview.mjs";

async function stage(phase) {
  while (Date.now() < until) {
    if ((await evaluate("document.documentElement.dataset.scrub")) === phase)
      return;
    await delay(30);
  }
  throw Error("Replay did not reach " + phase);
}

try {
  await stage("ready");
  const box = await evaluate(
    `document.querySelector('[data-id="replay-slider"]').getBoundingClientRect().toJSON()`,
  );
  const mouse = (type, pos) =>
    call("Input.dispatchMouseEvent", {
      type,
      x: box.x + box.width * pos,
      y: box.y + box.height / 2,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
    });
  await mouse("mousePressed", 0.04);
  for (let i = 1; i <= 72; i++) await mouse("mouseMoved", 0.04 + i * 0.01);
  await evaluate("document.documentElement.dataset.scrub='held'");
  await stage("release");
  await mouse("mouseReleased", 0.76);
  await stage("key");
  for (const type of ["rawKeyDown", "keyUp"]) {
    await call("Input.dispatchKeyEvent", {
      type,
      key: "ArrowLeft",
      code: "ArrowLeft",
      windowsVirtualKeyCode: 37,
    });
  }
  for (const step of ["space-play", "space-pause"]) {
    await stage(step);
    const space = { key: " ", code: "Space", windowsVirtualKeyCode: 32 };
    await call("Input.dispatchKeyEvent", { ...space, type: "rawKeyDown" });
    await call("Input.dispatchKeyEvent", {
      ...space,
      type: "rawKeyDown",
      autoRepeat: true,
    });
    await call("Input.dispatchKeyEvent", { ...space, type: "keyUp" });
  }
} finally {
  socket.close();
}
