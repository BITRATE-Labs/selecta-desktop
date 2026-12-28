import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { browser, controls, serve } from "./cdp.mjs";

const site = resolve(process.argv[2] || join(import.meta.dirname, "dist"));
const run = mkdtempSync(join(tmpdir(), "selecta-download-"));
const edge = await browser(join(run, "profile"), run);
const server = await serve(site);
try {
  const { call, evaluate, shot } = edge.page;
  const { size, click } = controls(edge.page);
  await call("Page.navigate", {
    url: "http://127.0.0.1:" + server.address().port + "/download",
  });
  for (const width of [1280, 821, 390, 320]) {
    await size(width, 800);
    assert.ok(
      await evaluate("document.querySelector('.preview').naturalWidth > 0"),
    );
    assert.ok(
      await evaluate("document.documentElement.scrollWidth <= innerWidth"),
    );
    assert.ok(
      await evaluate(
        "document.querySelector('.setup').getBoundingClientRect().bottom < innerHeight",
      ),
    );
    assert.equal(
      await evaluate("!!document.querySelector('.handoff').offsetHeight"),
      width <= 560,
    );
    await shot(String(width));
  }
  await click("summary");
  assert.ok(await evaluate("document.querySelector('details').open"));
  const links = await evaluate("Array.from(document.links, a => a.href)");
  const repository = "https://github.com/BITRATE-Labs/selecta-desktop";
  const release = repository + "/releases/";
  assert.ok(links.includes(repository));
  const version = await evaluate(
    "document.querySelector('small').innerText.split(' ')[1]",
  );
  assert.match(version, /^\d+\.\d+\.\d+$/);
  for (const name of [
    "Selecta-" + version + "-x64-Setup.exe",
    "Selecta-win-x64.zip",
    "SHA256SUMS",
  ]) {
    assert.ok(links.includes(release + "download/v" + version + "/" + name));
  }
  assert.ok(links.includes(release + "tag/v" + version));
  assert.deepEqual(edge.logs, []);
  console.log(
    "Verified Windows download page for",
    version,
    "Screenshots in",
    run,
  );
} finally {
  edge.close();
  server.close();
}
