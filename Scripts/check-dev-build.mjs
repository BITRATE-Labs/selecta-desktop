// Says which features a built copy of Selecta has: Ask, Discord, usage reports
// and updates. It asks the program itself, which opens no window, and prints
// the names of missing build settings, never their values.
//   node Scripts/check-dev-build.mjs <folder with Selecta.exe>
// Fails when Ask is missing. The others may be left out on purpose.
import assert from "node:assert/strict";
import console from "node:console";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { readBuild } from "./update-channel.mjs";

const features = {
  ask: ["Ask", "the window files: run npm run build before cargo"],
  discord: ["Discord", "SELECTA_DISCORD_APPLICATION_ID"],
  usage: [
    "Usage",
    "VITE_SELECTA_POSTHOG_REGION and VITE_SELECTA_POSTHOG_TOKEN, for npm and cargo",
  ],
  updates: [
    "Updates",
    "SELECTA_DESKTOP_UPDATE_FEED and SELECTA_DESKTOP_UPDATE_KEY are set to something else",
  ],
};

export function summary({ features: built }, signedIn) {
  assert(built, "This build is older than this check");
  return Object.entries(features).map(([key, [name, needs]]) =>
    [
      name.padEnd(8),
      built[key] ? "yes" : "MISSING · " + needs,
      ...(key === "ask" && built.ask
        ? [signedIn ? "· sign-in saved" : "· not signed in: open Cloud"]
        : []),
    ].join(" "),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const folder = resolve(process.argv[2] ?? "target/release");
  const exe = ["Selecta.exe", "selecta-desktop.exe"]
    .map((name) => join(folder, name))
    .find(existsSync);
  assert(exe, "No Selecta.exe in " + folder);
  const report = readBuild(exe);
  const signedIn = existsSync(join(folder, "Data", "Selecta.signin"));
  console.log("Selecta " + report.build.app + " · " + report.kind);
  for (const line of summary(report, signedIn)) console.log(line);
  if (!report.features.ask) process.exitCode = 1;
}
