import { useEffect, useMemo, useState } from "react";
import { recommendPlaylist } from "./playlist-recommendations";
import {
  rankPackets,
  restoreRanking,
  type RankInput,
  type Ranking,
  type RankReply,
} from "./playlist-rank-job";

type Request = RankInput & { ticket: symbol };
const waiting: Ranking & { pending?: boolean } = {
  ...recommendPlaylist([], []),
  pending: true,
};
const run = ({ rows, playlist, options }: RankInput) =>
  recommendPlaylist(rows, playlist, options);

async function send(
  worker: Worker,
  request: RankInput,
  stopped: () => boolean,
) {
  let start = performance.now();
  for (const data of rankPackets(request)) {
    worker.postMessage(data);
    if (performance.now() - start < 4) continue;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (stopped()) return;
    start = performance.now();
  }
}

function calculate(request: Request, done: (result: Ranking) => void) {
  let worker: Worker | undefined;
  let cancelled = false;
  const stop = () => {
    cancelled = true;
    worker?.terminate();
  };
  const finish = (ranking: Ranking) => {
    stop();
    done(ranking);
  };
  function fallback() {
    if (!cancelled) finish(run(request));
  }
  try {
    worker = new Worker(new URL("./playlist-rank-worker.ts", import.meta.url), {
      type: "module",
      name: "Playlist recommendations",
    });
    worker.onmessage = ({ data }: MessageEvent<RankReply>) => {
      if (!cancelled) finish(restoreRanking(request.rows, data));
    };
    worker.onerror = fallback;
    worker.onmessageerror = fallback;
    void send(worker, request, () => cancelled).catch(fallback);
  } catch {
    fallback();
  }
  return stop;
}

export function usePlaylistRanking(
  request?: Request,
): (Ranking & { pending?: boolean }) | undefined {
  const [done, complete] = useState<{ ticket: symbol; ranking: Ranking }>();
  const immediate = useMemo(() => {
    if (!request) return;
    const { rows, playlist, options } = request;
    if (
      !playlist.length ||
      rows.length + playlist.length + (options.groups?.length ?? 0) < 512
    )
      return run(request);
  }, [request]);
  useEffect(() => {
    if (request && !immediate) {
      const ticket = request.ticket;
      return calculate(request, (ranking) => complete({ ticket, ranking }));
    }
  }, [request, immediate]);
  if (!request) return;
  // Never offer tracks for the previous target while the new one is pending.
  const ranking =
    immediate ?? (done?.ticket === request.ticket ? done.ranking : undefined);
  return ranking ?? waiting;
}
