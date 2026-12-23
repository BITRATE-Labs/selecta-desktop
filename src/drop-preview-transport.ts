import { useEffect, useRef, useState } from "react";
import { send, type Side } from "./api";

type Point = { id: string; at: number; bpm: number };
export type PreviewRequest = {
  speakerCue: boolean;
  reference: Point;
  candidate: Point;
  side: Side;
  rev: number;
  tempo: number;
  lead: number;
};
type Span = {
  referenceStart: number;
  candidateStart: number;
  frames: number;
  lead: number;
};

let nextToken = Date.now();
const stop = (token: number) => send("drop_stop", { token }).catch(() => {});

// A preview token owns exactly one audition. A delayed response after Escape
// or a new selection may retire only its own token.
export function usePreviewTransport(
  request: PreviewRequest,
  playing: boolean,
  setPlaying: (next: boolean) => void,
  gain: number,
  blend: number,
) {
  const [position, move] = useState(0);
  const [span, ready] = useState<Span>();
  const [error, warn] = useState("");
  const [token, active] = useState<number>();
  const offset = useRef(0);
  const levels = useRef({ gain, blend });
  const sent = useRef({ gain, blend });
  const signature = JSON.stringify(request);
  useEffect(() => {
    levels.current = { gain, blend };
    if (!token || (sent.current.gain === gain && sent.current.blend === blend))
      return;
    let alive = true;
    const timer = setTimeout(() => {
      sent.current = { gain, blend };
      void send("drop_mix", { token, gain, blend }).catch((e) => {
        if (!alive) return;
        warn(String(e));
        setPlaying(false);
      });
    }, 25);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [gain, blend, token, setPlaying]);
  useEffect(() => {
    offset.current = 0;
    move(0);
    ready(undefined);
    warn("");
  }, [signature]);
  useEffect(() => {
    if (!playing) return;
    const id = ++nextToken;
    let alive = true;
    let timer: number | undefined;
    const fail = (reason: unknown) => {
      if (!alive) return;
      warn(String(reason));
      setPlaying(false);
    };
    const poll = async () => {
      const state = await send<{ position: number | null }>("drop_status", {
        token: id,
      });
      if (!alive) return;
      offset.current = state.position ?? 0;
      move(offset.current);
      if (state.position == null) setPlaying(false);
      else timer = window.setTimeout(() => void poll().catch(fail), 100);
    };
    warn("");
    sent.current = levels.current;
    void send<Span>("drop_listen", {
      preview: {
        ...JSON.parse(signature),
        ...levels.current,
        token: id,
        offset: offset.current,
      },
    })
      .then((data) => {
        if (!alive) return stop(id);
        ready(data);
        active(id);
        return poll();
      })
      .catch(fail);
    return () => {
      alive = false;
      clearTimeout(timer);
      active(undefined);
      void stop(id);
    };
  }, [playing, signature, setPlaying]);
  return {
    position,
    span,
    error,
    starting: playing && !token,
    reset: () => {
      setPlaying(false);
      offset.current = 0;
      move(0);
    },
  };
}
