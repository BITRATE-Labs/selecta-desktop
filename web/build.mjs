// Build the listener wasm from the room crate, then the static site.
// `--wasm-only` skips Vite (used by the audio check before a dev build).
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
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
  {
    RUSTFLAGS: '--cfg getrandom_backend="custom" -C target-feature=+simd128',
  },
);
mkdirSync(join(import.meta.dirname, "public"), { recursive: true });
copyFileSync(
  join(target, "wasm32-unknown-unknown/release/selecta_web.wasm"),
  join(import.meta.dirname, "public/listener.wasm"),
);
const args = process.argv.slice(2);
if (!args.includes("--wasm-only"))
  run(process.execPath, [
    join(root, "node_modules/vite/bin/vite.js"),
    "build",
    import.meta.dirname,
    ...args,
  ]);
