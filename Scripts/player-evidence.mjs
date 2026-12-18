// Keep just the captures needed for offline verification. No WebView profile,
// device inventory, external service responses, keys or network destinations.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { trials } from "../Tests/player.mjs";

function scrub(raw) {
  const data = JSON.stringify(raw, (name, value) =>
    ["initial", "framesOverBudget"].includes(name) ? undefined : value,
  );
  assert(
    !/blobSecret|chunkTags|memberKey|[a-z]:[\\/]|[\w]+:\/\/|invite|webview2/i.test(
      data,
    ),
    "unexpected identifying fields in generated trial",
  );
  return JSON.parse(data);
}

export async function savePlayer(root, select, store) {
  const { copy, save, dir, read, digest, install } = store;
  const exe = await digest(path.join(install, "Selecta.exe"));
  if (select) assert(Object.hasOwn(trials, select));
  for (const [name, { report, pictures }] of Object.entries(trials)) {
    if (select && select !== name) continue;
    const src = select ? root : path.join(root, name);
    const from = (...p) => path.join(src, ...p);
    const dest = dir("Player", name);
    const data = scrub(read(from(report)));
    assert.equal(
      data.exe || data.app || data.exe_sha256,
      exe,
      "mismatched player trial " + name,
    );
    save(path.join(dest, report), data);
    if (pictures.length) {
      const images = {};
      for (const picture of pictures) {
        const file = picture + ".png";
        images[picture] = await digest(from(file));
        if (data.photos) assert.equal(images[picture], data.photos[picture]);
        copy(src, dest, [file]);
      }
      save(path.join(dest, "images.json"), images);
    }
    if (name === "wave-pixels") {
      copy(src, dest, ["lanes.mp4", "pixels.json"]);
    } else if (name === "tempo") {
      copy(src, dest, ["compare.json"]);
    } else if (name === "tracklist") {
      const source = from("one", "Exports");
      const file = path.join(source, "Tracklist.json");
      assert.equal(await digest(file), data.export_sha256);
      assert.deepEqual(scrub(read(file)), data.export);
      copy(source, dest, ["Tracklist.json"]);
    } else if (name === "diagnostics") {
      assert(/^Diagnostics-[0-9]+\.json$/.test(data.file));
      const p = from("one", "Checks", data.file);
      assert.equal(await digest(p), data.report_sha256);
      const doc = scrub(read(p));
      assert(doc.test_profile && doc.audio.simulated);
      fs.copyFileSync(p, path.join(dest, "diagnostic.json"));
    } else if (["motion", "pressure"].includes(name)) {
      const trace = scrub(read(from("one", "motion-one.json")));
      assert(trace.ok && /^take-[0-9]+-[a-f0-9]+$/.test(trace.take));
      save(path.join(dest, "trace.json"), trace);
      copy(from("one", "Takes", trace.take), dest, [
        "master.wav",
        "replayed.json",
      ]);
    } else if (name === "clock-rates") {
      for (const test of ["rates-44", "rates-48"]) {
        const pressure = scrub(read(from(test, "load.json")));
        assert.deepEqual(pressure, data.results[test].load);
        save(path.join(dir("Player", name, test), "load.json"), pressure);
        for (const side of ["host", "friend"]) {
          const home = from(test, side);
          const target = (...p) => dir("Player", name, test, side, ...p);
          const file = test + "-" + side + ".json";
          const raw = scrub(read(path.join(home, file)));
          assert(raw.ok && /^take-[0-9]+-[a-f0-9]+$/.test(raw.take));
          save(path.join(target(), file), raw);
          copy(home, target(), ["device.f32", "device-blocks.json"]);
          copy(path.join(home, "Input"), target("Input"), ["Calibrate.wav"]);
          const source = path.join(home, "Takes", raw.take);
          assert(!fs.existsSync(path.join(source, "output-holds.json")));
          const take = target("Takes", raw.take);
          save(path.join(take, "room.json"), {
            origin: read(path.join(source, "room.json")).origin,
          });
          const moves = fs
            .readFileSync(path.join(source, "moves.jsonl"), "utf8")
            .trim()
            .split(/\r?\n/);
          for (const line of moves) scrub(JSON.parse(line));
          copy(source, take, ["moves.jsonl", "master.wav"]);
        }
      }
    }
    console.log("Saved", name, pictures.length, "images");
  }
}
