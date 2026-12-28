import { selectWindowStorage } from "../../src/window-storage.ts";
import { openBrowserProfile } from "./browser-profiles.ts";
import { deskTarget } from "../../src/room-link.ts";

// Listening is still available without persistent storage. Never fall back
// to the Default desk if a listener with blocked storage asks to play.
const target = deskTarget(location.pathname, location.hash);
if (target) {
  location.replace(target);
} else {
  void openBrowserProfile()
    .catch(() => selectWindowStorage("listener"))
    .then(() => import("./main.tsx"));
}
