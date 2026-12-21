import assert from "node:assert/strict";
import { HitchWatch } from "../src/hitch-watch.ts";
const watch = new HitchWatch();
assert.equal(watch.sample(0, 0, true), undefined);
assert.equal(watch.sample(16, 3, true), undefined);
assert.equal(watch.sample(325, 6, true), "UI gap 309 ms, transport reply 6 ms");
assert.equal(watch.sample(750, 404, true), undefined);
assert.equal(watch.sample(14500, 5, false), undefined);
assert.equal(watch.sample(16500, 3, true), undefined);
assert.equal(
  watch.sample(16740, 230, true),
  "UI gap 240 ms, transport reply 230 ms",
);
console.log(
  "Hitch timing ignores hidden windows and rate-limits repeated gaps.",
);

const alt = new HitchWatch();
alt.sample(100, 2, true);
alt.alt(120);
assert.equal(
  alt.sample(350, 6, true),
  "UI gap 250 ms, transport reply 6 ms, Alt during gap",
);
alt.sample(12000, 2, false);
alt.sample(12100, 2, true);
assert.equal(alt.sample(12350, 3, true), "UI gap 250 ms, transport reply 3 ms");
