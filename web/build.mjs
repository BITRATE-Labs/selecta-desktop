// Build the listener wasm from the room crate, then the static site.
// `--wasm-only` skips Vite (used by the audio check before a dev build).
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const root = join(import.meta.dirname, "..");
const target = process.env.CARGO_TARGET_DIR || join(root, "target");
const run = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run(
  "cargo",
  [
    "build",
    "--locked",
    "--release",
    "-p",
    "selecta-web",
    "--target",
    "wasm32-unknown-unknown",
  ],
  // rand 0.9 (inside tungstenite) asks getrandom 0.3 for a backend; the
  // listener supplies seeded ChaCha bytes from crypto.getRandomValues.
  // SIMD (every current browser has it) keeps key lock on two decks well
  // inside the audio callback.
  // Rust writes source paths into programs, dependencies' too. Leave out the
  // folders of whoever builds. The last prefix that fits counts.
  {
    CARGO_ENCODED_RUSTFLAGS: [
      "--cfg",
      'getrandom_backend="custom"',
      "-Ctarget-feature=+simd128",
      `--remap-path-prefix=${homedir()}=~`,
      `--remap-path-prefix=${root}=selecta`,
    ].join("\x1f"),
  },
);
const built = join(target, "wasm32-unknown-unknown/release/selecta_web.wasm");
for (const folder of [homedir(), root])
  if (readFileSync(built).includes(folder))
    throw Error("The listener contains a folder name of this computer");
mkdirSync(join(import.meta.dirname, "public"), { recursive: true });
copyFileSync(built, join(import.meta.dirname, "public/listener.wasm"));
const args = process.argv.slice(2);
if (!args.includes("--wasm-only"))
  run(process.execPath, [
    join(root, "node_modules/vite/bin/vite.js"),
    "build",
    import.meta.dirname,
    ...args,
  ]);
