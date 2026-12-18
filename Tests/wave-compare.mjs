// Input is a private, disposable analysis directory. Only aggregate statistics leave it.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { envelope, waveScale } from "../src/wave-envelope.ts";
const root = process.argv[2];
const raw = new Uint8Array(readFileSync(join(root, "bands.bin")));
function stats(xs) {
  const n = xs.length,
    sorted = [...xs].sort((a, b) => a - b);
  const value = (q) => sorted[Math.min(n - 1, Math.floor(q * n))];
  const average = xs.reduce((a, b) => a + b, 0) / n;
  const spread = Math.sqrt(xs.reduce((z, x) => z + (x - average) ** 2, 0) / n);
  return {
    n,
    p05: value(0.05),
    median: value(0.5),
    p95: value(0.95),
    sd: spread,
    atCeiling: xs.filter((x) => x >= 0.985).length / n,
    nearTop: xs.filter((x) => x >= 0.9).length / n,
  };
}
function correlation(xs, ys) {
  const mean = (vs) => vs.reduce((a, b) => a + b, 0) / vs.length;
  const a = mean(xs),
    b = mean(ys);
  let xx = 0,
    xy = 0,
    yy = 0;
  xs.forEach((x, i) => {
    xx += (x - a) ** 2;
    yy += (ys[i] - b) ** 2;
    xy += (x - a) * (ys[i] - b);
  });
  return xy / (Math.sqrt(xx * yy) || 1);
}
function measure(n, ref) {
  const stride = raw.length / 4 / n,
    before = [],
    after = [];
  for (let i = 0; i < n; i++) {
    let peak = 0;
    for (let j = Math.floor(i * stride); j < Math.ceil((i + 1) * stride); j++)
      peak = Math.max(peak, raw[4 * j] ?? 0);
    before.push(Math.min(0.99, (peak / 200) ** 1.38));
    after.push(
      envelope(raw, i * stride, (i + 1) * stride, waveScale(raw)).height,
    );
  }
  return {
    before: stats(before),
    after: stats(after),
    ...(ref
      ? {
          reference: stats(ref),
          correlationBefore: correlation(before, ref),
          correlationAfter: correlation(after, ref),
        }
      : {}),
  };
}
const report = {};
for (const label of ["PWAV", "PWV3"]) {
  const values = Array.from(
    readFileSync(join(root, label + ".bin")),
    (x) => x / 31,
  );
  report[label] = measure(values.length, values);
}
report.overview = measure(600);
report.detail = measure(Math.round(((255 * 174) / 60 / 16) * 1700));
const body = JSON.stringify(
  report,
  (_, x) => (typeof x === "number" ? Math.round(x * 10000) / 10000 : x),
  2,
);
console.log(body);
if (process.argv[3]) writeFileSync(process.argv[3], body + "\n");
