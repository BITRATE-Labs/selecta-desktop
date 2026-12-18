import { positions, type OrderKeys } from "./track-order";
self.onmessage = ({ data }: MessageEvent<OrderKeys>) => {
  const order = positions(data);
  self.postMessage(order, { transfer: [order.buffer] });
};
