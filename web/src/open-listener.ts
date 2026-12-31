import { selectWindowStorage } from "../../src/window-storage.ts";
import { openBrowserProfile } from "./browser-profiles.ts";
import { appInvite, deskTarget, roomPath } from "../../src/room-link.ts";
import { openApp } from "./open-app.ts";

const { pathname, hash } = location;
// Listening is still available without persistent storage. Never fall back
// to the Default desk if a listener with blocked storage asks to play.
void openApp(appInvite(pathname, hash), roomPath(pathname)?.code).then(
  async () => {
    const target = deskTarget(pathname, hash);
    if (target) return location.replace(target);
    await openBrowserProfile().catch(() => selectWindowStorage("listener"));
    await import("./main.tsx");
  },
);
