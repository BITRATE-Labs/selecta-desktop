import { spawn } from "node:child_process";
import path from "node:path";
import { performance } from "node:perf_hooks";
const start = performance.now();
// CI runs one group per machine. Without an argument everything runs.
const only = process.argv[2];
const wants = (group) => !only || only === group;
const run = (exe, ...args) =>
  new Promise((res, rej) => {
    const began = performance.now();
    const p = spawn(exe, args, { stdio: "inherit", windowsHide: true });
    p.on("error", rej);
    p.on("exit", (code) => {
      const test =
        exe === "cargo" || args[0] === "--test"
          ? path.basename(exe, ".exe") + " " + args[0]
          : args[0].split("/")[1];
      console.log(
        test +
          " finished in " +
          ((performance.now() - began) / 1000).toFixed(2) +
          "s",
      );
      if (code === 0) res();
      else rej(Error(exe + " " + args.join(" ") + " failed: " + code));
    });
  });
const js = (file, ...args) =>
  run(process.execPath, "node_modules/" + file, ...args);
// A test named *.test.mjs is found by its name. These older ones are not.
const older = [
  "versions",
  "feed",
  "selecta",
  "beatport",
  "beatport-cache",
  "vrdex",
  "motion",
  "hitch-watch",
  "order",
  "library-drop",
  "level-scale",
  "envelope",
  "visible-audio",
  "browse-focus",
  "key-names",
  "start-lines-check",
  "room-service",
  "shell",
  "stage-layout",
  "stage-window",
  "visual-show",
  "visual-layout",
  "stage-live",
  "stage-effects",
  "stage-music",
  "shader-director",
  "shader-mix",
  "shader-logo",
  "shader-signals",
  "shader-flash",
  "shader-mark",
  "shader-scenes",
  "agent",
];
const web = () => [
  run(
    process.execPath,
    "--test",
    "--test-reporter=dot",
    "{Tests,Friends,Hosted}/*.test.mjs",
    ...older.map((test) => "Tests/" + test + ".mjs"),
  ),
  run(process.execPath, "Scripts/check-private.mjs"),
  run(process.execPath, "Tests/selecta/vault-vector.mjs"),
  run("python", "Tests/beatport-reader.py"),
  run("python", "Tests/same-recording/score.py", "test"),
  run("cargo", "fmt", "--all", "--", "--check"),
  js(
    "prettier/bin/prettier.cjs",
    "--check",
    "--cache",
    "--cache-location",
    "work/prettier.cache",
    "--cache-strategy",
    "content",
    "src",
    "index.html",
    "stage.html",
    "Scripts/*.mjs",
    "Tests/*.mjs",
    "Tests/selecta/*.mjs",
    "Rooms/*.mjs",
  ),
  js(
    "typescript/bin/tsc",
    "--noEmit",
    "--incremental",
    "--tsBuildInfoFile",
    "work/check.tsbuildinfo",
  ),
  js(
    "eslint/bin/eslint.js",
    "src",
    "--max-warnings=0",
    "--cache",
    "--cache-location",
    "work/eslint.cache",
    "--cache-strategy",
    "content",
  ),
];
// Every scene in a browser. Without a graphics card this takes minutes.
const shaders = () => run(process.execPath, "Tests/shader-limit.mjs");
const rust = async () => {
  if (wants("lint"))
    await run(
      "cargo",
      "clippy",
      "--locked",
      "--offline",
      "--no-deps",
      "--workspace",
      "--all-targets",
      "--",
      "-D",
      "warnings",
    );
  if (wants("test"))
    await run(
      "cargo",
      "test",
      "--locked",
      "--offline",
      "--workspace",
      "--lib",
      "--bins",
      "--tests",
      "--",
      "--nocapture",
    );
};
await Promise.all([
  ...(wants("web") ? web() : []),
  ...(wants("shaders") ? [shaders()] : []),
  rust(),
]);
console.log(
  (only
    ? "The " + only + " checks"
    : "Formatting, TypeScript, lint and audio checks") +
    " passed in " +
    ((performance.now() - start) / 1000).toFixed(2) +
    "s",
);
