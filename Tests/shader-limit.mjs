// Feeds strobes through Limit flashing in a real browser and counts what is
// left. Skips where there is no browser to run it in.
import assert from "node:assert/strict";
import { browsers, openLab } from "../Scripts/shader-lab.mjs";
if (!browsers.length) {
  console.log("shader-limit skipped: no Chrome or Edge");
  process.exit(0);
}
const lab = await openLab({ any: true });
if (!(await lab.run("lab.gpu()"))) {
  // A card with no room left refuses every new page.
  console.log("shader-limit skipped: the browser gave no WebGL");
  await lab.close();
  process.exit(0);
}
try {
  // Counted at 128 x 72, a grid the limiter does not use.
  for (const p of await lab.run("lab.limits(true)")) {
    const { before, after, redAfter } = p;
    const label = `${p.name}: ${before.rate} flashes a second became ${after.rate}, in red ${redAfter.rate}`;
    console.log(label);
    for (const now of [after, redAfter])
      // Hard edges that sweep past add a little of their own.
      assert.ok(
        now.rate <= 3 && now.area < (p.name.startsWith("rush") ? 0.05 : 0.02),
        `${label}, ${now.area} of the picture above 3`,
      );
    assert.equal(p.red, 0, p.name + " still has saturated red");
    // Hits a dancer would feel must come through at full strength.
    if (p.name.startsWith("174")) {
      assert.ok(p.kept > 0.99 && after.rate === before.rate, label);
    }
  }
  // A drop the waveform promises lights up the screen in every scene.
  for (const [scene, jump] of Object.entries(await lab.run("lab.drops()"))) {
    console.log(`${scene}: the drop jumps ${jump.toFixed(2)}`);
    assert.ok(jump >= 0.35, `${scene} misses the drop: ${jump}`);
  }
  // With Limit flashing on as well, straight after a wind-up full of hits.
  for (const [scene, jump] of Object.entries(
    await lab.run("lab.drops(true)"),
  )) {
    console.log(`${scene}, limited: the drop jumps ${jump.toFixed(2)}`);
    // It no longer jumps out of black, so a little less is still a clear hit.
    assert.ok(jump >= 0.3, `${scene} misses the limited drop: ${jump}`);
  }
  // A wind-up keeps the old scene sharp, for the eye is still on it. A machine
  // that struggles draws only that one, and the new one on the hit.
  const [fit, weak, late] = await lab.run("lab.windUp()");
  assert.deepEqual(fit.drawn, [320, 320]);
  assert.equal(weak.drawn[0], 0, "no second scene");
  assert.equal(weak.drawn[1], 160);
  assert.deepEqual(weak.thrown, [320, 0], "it draws one, and melts the other");
  assert.equal(weak.hit, 320);
  // Too slow halfway: the new scene stays, and the old one stands still.
  assert.deepEqual(late.drawn, [160, 0], "an opening never goes back");
  assert.deepEqual(late.thrown, [160, 0]);
  // The logo never goes away for a change of scene.
  const least = await lab.run("lab.stays()");
  console.log(`the logo, over 200 changes: ${least.toFixed(1)} at the least`);
  assert.ok(least > 3, "the logo went away");
  // Off is off: every scene compiles, and the finished frames are identical
  // to the scene's own output.
  assert.equal(await lab.run("lab.untouched()"), true);
} finally {
  await lab.close();
}
