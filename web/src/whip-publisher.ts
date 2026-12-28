import {
  connectWhip,
  type WhipOptions,
  type WhipSession,
} from "./whip-client.ts";
import { destination, WhipError } from "./whip-http.ts";

export type { WhipOptions, WhipSession } from "./whip-client.ts";
export type { WhipStats } from "./whip-stats.ts";

// There is no user-supplied URL or stored destination in this route.
const configured = import.meta.env?.VITE_SELECTA_WHIP_URL;

export function whipHost(): string | undefined {
  return destination(configured)?.host;
}

export function supportsWhip(): boolean {
  return (
    globalThis.isSecureContext === true &&
    typeof RTCPeerConnection === "function" &&
    typeof RTCPeerConnection.prototype.addTransceiver === "function" &&
    typeof HTMLCanvasElement !== "undefined" &&
    typeof HTMLCanvasElement.prototype.captureStream === "function" &&
    typeof AudioContext !== "undefined" &&
    typeof AudioContext.prototype.createMediaStreamDestination === "function"
  );
}

export async function publishWhip(options: WhipOptions): Promise<WhipSession> {
  if (!supportsWhip())
    throw new WhipError(
      "Direct streaming needs WebRTC and canvas capture in a secure browser.",
    );
  try {
    return await connectWhip(configured, options, {
      create: (config) => new RTCPeerConnection(config),
      request: (url, init) => fetch(url, init),
    });
  } catch (error) {
    if (error instanceof WhipError) throw error;
    throw new WhipError("This browser could not start direct streaming.");
  }
}
