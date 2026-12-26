import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
const start = performance.now();
const run = (exe, ...args) =>
  new Promise((res, rej) => {
    const began = performance.now();
    const p = spawn(exe, args, { stdio: "inherit", windowsHide: true });
    p.on("error", rej);
    p.on("exit", (code) => {
      const test = exe === "cargo" ? "cargo " + args[0] : args[0].split("/")[1];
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
await Promise.all([
  ...[
    "versions",
    "private.test",
    "feed",
    "selecta",
    "beatport",
    "beatport-cache",
    "vrdex",
    "motion",
    "hitch-watch",
    "recording-space.test",
    "load-meter.test",
    "order",
    "library-drop",
    "library-search.test",
    "quick-search.test",
    "shared-lists.test",
    "folder-tree.test",
    "source-sections.test",
    "level-scale",
    "envelope",
    "visible-audio",
    "grid-review.test",
    "playlist-references.test",
    "first-run.test",
    "asio-rules.test",
    "mic-rules.test",
    "voice.test",
    "voice-gate.test",
    "voice-talk.test",
    "voice-store.test",
    "browse-focus",
    "key-names",
    "start-lines-check",
    "room-service",
    "shell",
    "stop-rules.test",
    "stage-layout",
    "stage-window",
    "wave-markers.test",
    "wave-colour.test",
    "stem-bins.test",
    "anatomy.test",
    "anatomy-edits.test",
    "marker-edit.test",
    "drop-align.test",
    "drop-timing.test",
    "discovery.test",
    "recommendations.test",
    "set-history.test",
    "session-label.test",
    "set-analysis.test",
    "drop-preview.test",
    "buffer-hints.test",
    "smart-snap.test",
    "mix-marks.test",
    "recording-copies.test",
    "performance-time.test",
    "dynamics-curve.test",
    "visual-show",
    "stream-text.test",
    "visuals-text.test",
    "deck-drop.test",
    "silence-rule.test",
    "analytics.test",
    "room-cues.test",
    "room-control.test",
    "heard.test",
    "visual-layout",
    "stage-live",
    "stage-effects",
    "stage-music",
    "shader-director",
    "shader-mix",
    "shader-body",
    "shader-signals",
    "shader-flash",
    "shader-mark",
    "shader-scenes",
    "shader-limit",
    "agent",
    "settings-registry.test",
    "pickup.test",
    "computer-rows.test",
  ].map((test) => run(process.execPath, "Tests/" + test + ".mjs")),
  run(process.execPath, "Scripts/check-private.mjs"),
  run(process.execPath, "Tests/selecta/vault-vector.mjs"),
  run("python", "Tests/beatport-reader.py"),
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
  (async () => {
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
  })(),
]);
console.log(
  "Formatting, TypeScript, lint and audio checks passed in " +
    ((performance.now() - start) / 1000).toFixed(2) +
    "s",
);
