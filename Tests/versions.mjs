import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (file) => readFileSync(file, "utf8");
const json = (file) => JSON.parse(read(file));
const version = read("Cargo.toml").match(/^version = "([^"]+)"$/m)?.[1];
assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
const lock = json("package-lock.json");
const config = json("src-tauri/tauri.conf.json");
for (const item of [config, json("package.json"), lock, lock.packages[""]])
  assert.equal(item.version, version);
for (const name of ["engine", "room", "src-tauri"]) {
  const toml = read(name + "/Cargo.toml");
  assert.match(toml, /^version\.workspace = true$/m);
  const pkg = toml.match(/^name = "([^"]+)"$/m)[1];
  const cargo = read("Cargo.lock").replaceAll("\r", "");
  assert(
    cargo.includes('name = "' + pkg + '"\nversion = "' + version + '"\n'),
    "Refresh " + pkg + " in Cargo.lock",
  );
}
assert(
  read("src-tauri/src/updates/manifest.rs").includes(
    '"' + config.identifier + '"',
  ),
);
const protocol = read("room/src/version.rs")
  .replace(/\/\/[^\r\n]*/g, "")
  .match(
    /pub const ROOM: Network = Network \{\s*major: (\d+),\s*minor: (\d+),\s*min_minor: (\d+),\s*\}/,
  );
assert(protocol);
const [major, minor, floor] = protocol.slice(1).map(Number);
assert(major > 0 && floor <= minor && minor < 65536 && major < 65536);
console.log(
  "App " +
    version +
    " · Room " +
    major +
    "." +
    minor +
    " · Minimum " +
    major +
    "." +
    floor,
);
