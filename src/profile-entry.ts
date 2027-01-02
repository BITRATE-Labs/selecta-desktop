// Desk modules read settings as they load. Finish the previous window's
// handoff first. An ordinary launch does not need a native round trip.
import { invoke } from "@tauri-apps/api/core";
import { installProfileStorage, installTrackStorage } from "./profile-storage";
import { localStorage } from "./window-storage";
import { askEarly } from "./early";

type Setup = { prefs: Record<string, string>; tracks: Record<string, string> };

async function restore() {
  const seed = await invoke<Setup | null>("request", {
    req: { cmd: "profiles", action: "seed" },
  });
  if (!seed) return;
  installProfileStorage(localStorage, seed.prefs);
  installTrackStorage(localStorage, seed.tracks);
  await invoke("request", { req: { cmd: "profiles", action: "installed" } });
}

async function open() {
  if ("__SELECTA_WINDOW_SETUP__" in window) await restore();
  askEarly();
  await import("./main");
}
void open().catch((error: unknown) => {
  const root = document.getElementById("root")!;
  const title = document.createElement("h2");
  title.textContent = "Selecta couldn’t open this profile";
  const why = document.createElement("p");
  why.textContent = String(error);
  const retry = document.createElement("button");
  retry.textContent = "Try again";
  retry.onclick = () => location.reload();
  root.replaceChildren(title, why, retry);
});
