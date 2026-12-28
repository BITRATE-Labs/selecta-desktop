import { selectWindowStorage } from "../../src/window-storage.ts";
import { openBrowserProfile } from "./browser-profiles.ts";

// Listening is still available without persistent storage. Never fall back
// to the Default desk if a listener with blocked storage asks to play.
void openBrowserProfile()
  .catch(() => selectWindowStorage("listener"))
  .then(() => import("./main.tsx"));
