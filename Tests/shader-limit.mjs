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
      assert.ok(now.rate <= 3 && now.area < 0.02, label);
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
  // Off is off: every scene compiles, and the finished frames are identical
  // to the scene's own output.
  assert.equal(await lab.run("lab.untouched()"), true);
} finally {
  await lab.close();
}
