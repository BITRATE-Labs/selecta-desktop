// The room's WebSockets, off the main thread: the desk's UI can't delay the
// room's timing reports. The worklet asks (dial, send, hangup) through a
// MessagePort and gets every frame back the same way. Frames pass unread;
// the desk in the worklet seals and opens them.
import { socketUrl } from "./relay";

type Ask =
  | { type: "dial"; conn: number; endpoint: Uint8Array }
  | { type: "send"; conn: number; lane: number; data: ArrayBuffer }
  | { type: "hangup"; conn: number };
let desk: MessagePort | undefined;
const sockets = new Map<number, WebSocket[]>();

function dial(conn: number, endpoint: string) {
  const pair = [0, 1].map((lane) => {
    const ws = new WebSocket(socketUrl(endpoint));
    ws.binaryType = "arraybuffer";
    ws.onmessage = (e: MessageEvent<ArrayBuffer>) =>
      desk?.postMessage({ type: "net", conn, lane, data: e.data }, [e.data]);
    ws.onclose = (e) => {
      if (sockets.get(conn) !== pair) return;
      hangup(conn);
      desk?.postMessage({ type: "net-closed", conn, code: e.code });
    };
    return ws;
  });
  sockets.set(conn, pair);
}
function hangup(conn: number) {
  const pair = sockets.get(conn);
  sockets.delete(conn);
  pair?.forEach((s) => s.close());
}

onmessage = ({ data: m }: MessageEvent) => {
  if (m.type === "port") {
    desk = m.port as MessagePort;
    desk.onmessage = ({ data: a }: MessageEvent<Ask>) => {
      if (a.type === "dial") dial(a.conn, new TextDecoder().decode(a.endpoint));
      else if (a.type === "hangup") hangup(a.conn);
      else {
        const s = sockets.get(a.conn)?.[a.lane];
        if (s?.readyState === WebSocket.OPEN) s.send(a.data);
      }
    };
  } else if (m.type === "drop") {
    // web/check-room.mjs: every socket lost at once, as in a network drop.
    for (const [conn, pair] of [...sockets]) {
      sockets.delete(conn);
      pair.forEach((s) => s.close());
      desk?.postMessage({ type: "net-closed", conn, code: 1006 });
    }
  }
};
