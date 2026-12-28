import { BrowserCast } from "./browser-cast-core.ts";

let master: (() => AudioNode) | undefined;
let prepare: (() => Promise<void> | void) | undefined;

export const browserCast = new BrowserCast({
  socket: (url) => new WebSocket(url),
  support: async (options) =>
    (await import("./encode-config")).encoderSupport(options),
  acquire: async (venue, options) =>
    (await import("./browser-stage")).acquireProgram(venue, options),
  encode: async (options) =>
    (await import("./encode-program")).encodeProgram(options),
  prepare: () => prepare?.(),
  master: () => {
    if (!master) throw Error("Start the decks before streaming.");
    return master();
  },
});

// A deployment with no WHIP destination loads neither the adapter nor its
// capture code. No peer or media is created until Go live is confirmed.
export const chooseDirect = import.meta.env?.VITE_SELECTA_WHIP_URL
  ? async () => {
      const [whip, { directPublisher }] = await Promise.all([
        import("./whip-publisher"),
        import("./browser-cast-direct"),
      ]);
      const host = whip.whipHost();
      if (!host)
        throw Error(
          "This site does not have a valid direct stream destination.",
        );
      if (!whip.supportsWhip())
        throw Error(
          "Direct streaming needs WebRTC and canvas capture in a secure browser.",
        );
      browserCast.chooseDirect(directPublisher(host, whip.publishWhip));
    }
  : undefined;

export function installBrowserCast(
  getMaster: () => AudioNode,
  beforeStart?: () => Promise<void> | void,
) {
  master = getMaster;
  prepare = beforeStart;
}

export function closeBrowserCast() {
  master = prepare = undefined;
  return browserCast.close();
}

export const browserBroadcast = (request: Record<string, unknown>) =>
  browserCast.command(request);

// The browser may freeze the page without giving an async stop time to finish.
if (typeof window !== "undefined") {
  const suspend = () => {
    const { phase, active } = browserCast.snapshot();
    if (phase === "idle") return;
    if (active)
      void browserCast.close(
        "The browser suspended this tab. Reopen the stream settings to start again.",
      );
    else void browserCast.close();
  };
  window.addEventListener("pagehide", suspend);
  document.addEventListener("freeze", suspend);
}
