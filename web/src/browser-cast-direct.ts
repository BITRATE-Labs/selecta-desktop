import type { publishWhip, WhipSession } from "./whip-publisher";
import { WhipError } from "./whip-http.ts";
import type { Settings } from "./browser-cast-run";

type Capture = {
  canvas: HTMLCanvasElement;
  master: AudioNode;
  settings: Settings;
  token?: string;
  signal: AbortSignal;
  error: (message: string) => void;
};

export type DirectPublisher = {
  host: string;
  publish: (input: Capture) => Promise<WhipSession>;
};

// This route never requests a microphone, camera or screen. Only the two
// tracks created for this broadcast belong to the publisher.
export function directPublisher(
  host: string,
  send: typeof publishWhip,
): DirectPublisher {
  return {
    host,
    async publish({ canvas, master, settings, token, signal, error }) {
      signal.throwIfAborted();
      const ctx = master.context as AudioContext;
      const problem =
        "Could not capture Program and master audio in this browser.";
      let audio: MediaStreamAudioDestinationNode;
      try {
        audio = ctx.createMediaStreamDestination();
      } catch {
        throw Error(problem);
      }
      let video: MediaStream | undefined;
      let connected = false;
      let closed = false;
      function release() {
        if (closed) return;
        closed = true;
        signal.removeEventListener("abort", release);
        for (const track of [
          ...audio.stream.getTracks(),
          ...(video?.getTracks() ?? []),
        ]) {
          track.removeEventListener("ended", ended);
          track.stop();
        }
        if (connected) master.disconnect(audio);
      }
      function ended() {
        if (!closed) error("The browser stopped capturing the stream.");
      }
      try {
        video = canvas.captureStream(settings.fps);
        const [picture] = video.getVideoTracks();
        const [sound] = audio.stream.getAudioTracks();
        if (
          !picture ||
          !sound ||
          !picture.enabled ||
          !sound.enabled ||
          picture.readyState !== "live" ||
          sound.readyState !== "live"
        )
          throw Error(problem);
        const stream = new MediaStream([picture, sound]);
        for (const track of stream.getTracks())
          track.addEventListener("ended", ended);
        master.connect(audio);
        connected = true;
        signal.addEventListener("abort", release, { once: true });
        const connecting = send({
          confirmed: true,
          token,
          stream,
          signal,
          onEnded: error,
          maxVideoKbps: settings.videoKbps || undefined,
        });
        token = undefined;
        const session = await connecting;
        let stopping: Promise<void> | undefined;
        return {
          stats: () => session.stats(),
          stop() {
            release();
            return (stopping ??= session.stop());
          },
        };
      } catch (failure) {
        release();
        // Native capture exceptions can include the source or its URL.
        if (failure instanceof WhipError) throw failure;
        throw Error(problem);
      }
    },
  };
}
