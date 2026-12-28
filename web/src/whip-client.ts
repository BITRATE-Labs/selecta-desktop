import {
  destination,
  postOffer,
  validateToken,
  WhipError,
  type ReleaseSession,
  type WhipRequest,
} from "./whip-http.ts";
import { sampleStats, type WhipStats } from "./whip-stats.ts";

export type WhipOptions = {
  confirmed: true;
  token?: string;
  stream: MediaStream;
  signal: AbortSignal;
  onEnded: (reason: string) => void;
  maxVideoKbps?: number;
};

export type WhipSession = {
  stop(): Promise<void>;
  stats(): Promise<WhipStats>;
};

type Runtime = {
  create: (config: RTCConfiguration) => RTCPeerConnection;
  request: WhipRequest;
};

function waitFor(
  peer: RTCPeerConnection,
  event: "icegatheringstatechange" | "connectionstatechange",
  ready: () => boolean,
  signal: AbortSignal,
) {
  return new Promise<void>((resolve) => {
    function check() {
      if (signal.aborted || ready()) {
        peer.removeEventListener(event, check);
        signal.removeEventListener("abort", check);
        resolve();
      }
    }
    peer.addEventListener(event, check);
    signal.addEventListener("abort", check);
    check();
  });
}

// RFC 9725 section 4.4 requires mux-only. Some browsers only advertise mux,
// even with rtcpMuxPolicy=require. Restrict only the copy sent to the server.
function offerSdp(peer: RTCPeerConnection) {
  const sdp = peer.localDescription?.sdp;
  if (!sdp) throw new WhipError("The browser could not create a WHIP offer.");
  return sdp
    .split(/(?=^m=)/m)
    .map((section) =>
      /^m=(?:audio|video) /.test(section) &&
      !/^a=rtcp-mux-only\r?$/m.test(section)
        ? section.replace(/^a=rtcp-mux(\r?\n)/m, "$&a=rtcp-mux-only$1")
        : section,
    )
    .join("");
}

function videoLimit(maxVideoKbps?: number) {
  if (maxVideoKbps === undefined) return {};
  if (
    !Number.isInteger(maxVideoKbps) ||
    maxVideoKbps <= 0 ||
    maxVideoKbps * 1000 > 0xffffffff
  )
    throw new WhipError("Choose a valid video bitrate limit.");
  return { sendEncodings: [{ maxBitrate: maxVideoKbps * 1000 }] };
}

function programTracks(stream: MediaStream) {
  const tracks = stream.getTracks();
  const audio = tracks.find((t) => t.kind === "audio");
  const video = tracks.find((t) => t.kind === "video");
  if (
    !audio ||
    !video ||
    tracks.length !== 2 ||
    tracks.some((t) => !t.enabled || t.readyState !== "live")
  )
    throw new WhipError(
      "Direct streaming needs live Program video and master audio.",
    );
  return { tracks, audio, video };
}

// The caller owns the Program and master tracks. This session owns exactly
// one peer and the HTTP resource the destination creates for that peer.
export async function connectWhip(
  url: string | undefined,
  {
    confirmed,
    stream,
    signal: caller,
    token,
    maxVideoKbps,
    onEnded,
  }: WhipOptions,
  { create, request }: Runtime,
): Promise<WhipSession> {
  const endpoint = destination(url);
  if (!endpoint)
    throw new WhipError("This site needs a valid HTTPS WHIP destination.");
  if (confirmed !== true || caller.aborted)
    throw new WhipError("Direct streaming was cancelled.");
  validateToken(token);
  const limit = videoLimit(maxVideoKbps);
  const { tracks, audio, video } = programTracks(stream);

  let peer: RTCPeerConnection;
  try {
    peer = create({
      iceServers: [],
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    });
  } catch {
    throw new WhipError("This browser could not start a WebRTC connection.");
  }
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let release: ReleaseSession | undefined;
  let stopping: Promise<void> | undefined;
  let disconnected: ReturnType<typeof setTimeout> | undefined;
  let live = false;
  let failure = new WhipError("Direct streaming was cancelled.");
  const cancelled = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(failure), { once: true });
  });
  function stop(): Promise<void> {
    if (stopping) return stopping;
    clearTimeout(disconnected);
    lifetime.abort();
    stopping = (async () => {
      try {
        peer.close();
      } catch {
        throw new WhipError(
          "The browser could not confirm the WebRTC connection closed.",
        );
      } finally {
        await release?.();
      }
    })();
    release = undefined;
    return stopping;
  }
  function cancel() {
    void stop().catch(() => {});
  }
  function fail(message: string) {
    if (signal.aborted) return;
    failure = new WhipError(message);
    cancel();
    if (live) onEnded(message);
  }
  function checkState() {
    const state = peer.connectionState;
    if (state === "disconnected") {
      disconnected ??= setTimeout(
        () => fail("The WHIP connection was lost."),
        5000,
      );
    } else {
      clearTimeout(disconnected);
      disconnected = undefined;
      if (state === "failed" || state === "closed")
        fail("The WHIP connection failed. Check the destination and network.");
    }
  }
  caller.addEventListener("abort", cancel, { signal });
  peer.addEventListener("connectionstatechange", checkState, { signal });
  for (const track of tracks)
    track.addEventListener(
      "ended",
      () => fail("Program video or master audio stopped."),
      { signal },
    );

  const negotiate = async () => {
    const init: RTCRtpTransceiverInit = {
      direction: "sendonly",
      streams: [stream],
    };
    const sound = peer.addTransceiver(audio, init);
    const picture = peer.addTransceiver(video, { ...init, ...limit });
    await peer.setLocalDescription();
    signal.throwIfAborted();
    // Send a complete offer once. There is no trickle ICE or session restart.
    const gather = setTimeout(
      () => fail("The browser could not gather ICE candidates in time."),
      5000,
    );
    try {
      await waitFor(
        peer,
        "icegatheringstatechange",
        () => peer.iceGatheringState === "complete",
        signal,
      );
    } finally {
      clearTimeout(gather);
    }
    signal.throwIfAborted();
    const answer = postOffer(
      request,
      endpoint,
      token,
      offerSdp(peer),
      signal,
      (close) => {
        if (signal.aborted) void close().catch(() => {});
        else release = close;
      },
    );
    token = undefined;
    const sdp = await answer;
    signal.throwIfAborted();
    await peer.setRemoteDescription({ type: "answer", sdp });
    signal.throwIfAborted();
    if (
      sound.currentDirection !== "sendonly" ||
      picture.currentDirection !== "sendonly"
    )
      throw new WhipError(
        "WHIP must accept both Program video and master audio.",
      );
    await waitFor(
      peer,
      "connectionstatechange",
      () => peer.connectionState === "connected",
      signal,
    );
  };

  const timeout = setTimeout(
    () =>
      fail("WHIP took too long to connect. Check the destination and network."),
    20000,
  );
  try {
    await Promise.race([negotiate(), cancelled]);
    if (signal.aborted) throw failure;
    live = true;
    return { stop, stats: sampleStats(peer, signal) };
  } catch (error) {
    await stop().catch(() => {});
    if (error instanceof WhipError) throw error;
    throw new WhipError(
      "WHIP negotiation failed. Check the destination and supported formats.",
    );
  } finally {
    clearTimeout(timeout);
  }
}
