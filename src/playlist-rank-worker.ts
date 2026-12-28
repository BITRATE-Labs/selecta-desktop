import { rankReceiver } from "./playlist-rank-job.ts";

const receive = rankReceiver();
self.onmessage = ({ data }: MessageEvent<Parameters<typeof receive>[0]>) => {
  const result = receive(data);
  if (result) self.postMessage(result, { transfer: [result.order.buffer] });
};
