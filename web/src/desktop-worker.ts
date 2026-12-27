import { WasmBuffers } from "./wasm-buffers.ts";
// A visit owns one socket and one WASM instance. No room credentials,
// account, storage or deck commands enter this Worker.
import { socketUrl } from "./relay.ts";

export type Row = {
  index: number;
  title: string;
  artist: string;
  key: string;
  bpm?: number;
  seconds?: number;
};
export type List = { op: "list"; query: string; offset: number };
export type Pick = { op: "track"; revision: number; index: number };
export type Command =
  { op: "open"; module: WebAssembly.Module; code: string } | List | Pick;
export type Page = {
  op: "list";
  rows: Row[];
  revision: number;
  total: number;
  offset: number;
};
export type Audio = {
  op: "audio";
  id: string;
  extension: string;
  bytes: ArrayBuffer;
};
export type Update =
  | { op: "waiting"; label: string }
  | { op: "ready" }
  | { op: "progress"; percent: number }
  | { op: "ended"; message: string }
  | { op: "error"; message: string }
  | Page
  | Audio;

type Exports = {
  computer(op: number, p: number, n: number): number;
};
const encode = new TextEncoder();
const decode = new TextDecoder();
const BLOCK = 256 * 1024;
const WINDOW = 4;
const MAX_FILE = 128 * 1024 * 1024;
const MAX_PACKET = 2 * 1024 * 1024;
const LOST = "Your computer disconnected. Make a new code to reconnect.";
const message = (e: unknown) => (e instanceof Error ? e.message : LOST);

class VisitCodec extends WasmBuffers<Exports> {
  exchange(op: number, data: Uint8Array) {
    const step = this.call(data, (p, n) => this.x.computer(op, p, n));
    const out = this.out();
    if (step < 0) throw Error(decode.decode(out));
    return { step, out };
  }
}

type Block = { op: "block"; transfer: number; offset: number };
type Info = {
  op: "track";
  id: string;
  size: number;
  transfer: number;
  extension: string;
};
type Meta = Page | Info | Block | { op: "error"; message: string };
type Reply = { meta: Meta; bytes: Uint8Array };
type Pending = { resolve: (r: Reply) => void; reject: (e: Error) => void };
function unpack(data: Uint8Array): Reply {
  const end =
    4 +
    new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(
      0,
      true,
    );
  if (end > data.length) throw Error(LOST);
  const meta = JSON.parse(decode.decode(data.subarray(4, end))) as Meta;
  if (meta.op !== "block" && data.length !== end) throw Error(LOST);
  return { meta, bytes: data.subarray(end) };
}

function validPage(request: List, meta: Page) {
  return (
    meta.offset === request.offset &&
    Array.isArray(meta.rows) &&
    meta.rows.length <= 80 &&
    Number.isSafeInteger(meta.total) &&
    meta.total >= meta.offset + meta.rows.length &&
    meta.total <= 500_000 &&
    meta.rows.every(
      (r) =>
        typeof r.title === "string" &&
        typeof r.artist === "string" &&
        typeof r.key === "string" &&
        Number.isSafeInteger(r.index),
    )
  );
}
function checkTrack(meta: Info) {
  if (
    !/^[a-f0-9]{64}$/.test(meta.id) ||
    !Number.isSafeInteger(meta.transfer) ||
    meta.transfer < 0 ||
    meta.transfer > 0xffffffff ||
    !Number.isSafeInteger(meta.size) ||
    meta.size <= 0 ||
    meta.size > MAX_FILE ||
    !/^(wav|wave|mp3|flac)$/.test(meta.extension)
  )
    throw Error("Invalid track.");
}

type Ask = (op: List | Pick | Block) => Promise<Reply>;
type Post = (update: Update) => void;

function verifyBlock(reply: Reply, request: Block, length: number) {
  const { meta, bytes } = reply;
  if (
    meta.op !== "block" ||
    meta.transfer !== request.transfer ||
    meta.offset !== request.offset ||
    bytes.length !== length
  )
    throw Error("Incomplete track.");
  return bytes;
}

async function blocks({ transfer, size }: Info, ask: Ask, post: Post) {
  const audio = new Uint8Array(size);
  let next = 0,
    written = 0;
  let failure: Error | undefined;

  // Refill one slot per answer. Replies on this socket must arrive in order.
  // On refusal, drain only requests already sent before the next selection.
  async function fill() {
    try {
      while (!failure && next < size) {
        const offset = next;
        next += BLOCK;
        const request: Block = { op: "block", transfer, offset };
        const reply = await ask(request);
        if (failure) return;
        if (offset !== written) throw Error("Incomplete track.");
        const bytes = verifyBlock(
          reply,
          request,
          Math.min(BLOCK, size - offset),
        );
        audio.set(bytes, offset);
        written += bytes.length;
        if (written === size || written % (WINDOW * BLOCK) === 0)
          post({ op: "progress", percent: Math.floor((written * 100) / size) });
      }
    } catch (e) {
      failure ??= e instanceof Error ? e : Error(LOST);
    }
  }
  await Promise.all(Array.from({ length: WINDOW }, fill));
  if (failure) throw failure;
  return audio;
}

export async function read(request: List | Pick, ask: Ask, post: Post) {
  const { meta } = await ask(request);
  if (request.op === "list") {
    if (meta.op !== "list" || !validPage(request, meta))
      throw Error("Invalid track list.");
    post(meta);
    return;
  }
  if (meta.op !== "track") throw Error("Invalid track.");
  checkTrack(meta);
  const { id, extension } = meta;
  const audio = await blocks(meta, ask, post);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", audio));
  if (Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("") !== id)
    throw Error("This file changed. Refresh the list.");
  post({ op: "audio", id, extension, bytes: audio.buffer });
}

type Port = {
  postMessage(m: Update, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<Command>) => void) | null;
};
export function listen(port: Port) {
  let socket: WebSocket | undefined;
  let tick: ReturnType<typeof setInterval> | undefined;
  let last = Date.now();
  let replied = last;
  let ready = false;
  let busy = false;
  let ended = false;
  const pending: Pending[] = [];
  const post = (m: Update) => {
    if (!ended) port.postMessage(m, m.op === "audio" ? [m.bytes] : []);
  };
  function stop(reason: string) {
    if (ended) return;
    post({ op: "ended", message: reason });
    ended = true;
    clearInterval(tick);
    socket?.close();
    for (const p of pending.splice(0)) p.reject(Error(LOST));
  }
  function open(module: WebAssembly.Module, code: string) {
    const codec = new VisitCodec(
      module,
      crypto.getRandomValues(new Uint8Array(32)),
    );
    const route = decode.decode(codec.exchange(0, encode.encode(code)).out);
    if (!/^[a-f0-9]{64}$/.test(route)) throw Error(LOST);
    const ws = new WebSocket(socketUrl(route));
    socket = ws;
    ws.binaryType = "arraybuffer";
    ws.onclose = () =>
      stop(ready ? LOST : "Check your browser code and try again.");
    ws.onerror = () => stop("Couldn’t reach your computer.");
    ws.onmessage = ({ data }) => {
      if (ended) return;
      last = Date.now();
      if (data === "pong") return;
      try {
        if (!(data instanceof ArrayBuffer) || data.byteLength > MAX_PACKET)
          throw Error(LOST);
        const { step: action, out } = codec.exchange(1, new Uint8Array(data));
        replied = last;
        if (action === 1) ws.send(out);
        else if (action === 2)
          post({ op: "waiting", label: decode.decode(out) });
        else if (action === 3) {
          ready = true;
          post({ op: "ready" });
        } else if (action === 4) {
          const answer = unpack(out);
          const slot = pending.shift();
          if (!slot) throw Error(LOST);
          if (answer.meta.op === "error")
            slot.reject(Error(answer.meta.message));
          else slot.resolve(answer);
        } else throw Error(LOST);
      } catch (e) {
        stop(message(e));
      }
    };
    tick = setInterval(() => {
      const now = Date.now();
      if (
        now - last > 35_000 ||
        (!ready && now - replied > 20_000) ||
        (pending.length && now - replied > 90_000)
      )
        stop(LOST);
      else if (ws.readyState === WebSocket.OPEN) ws.send("ping");
    }, 10_000);
    return (op: List | Pick | Block) =>
      new Promise<Reply>((resolve, reject) => {
        if (
          !ready ||
          ended ||
          pending.length >= WINDOW ||
          ws.readyState !== WebSocket.OPEN
        )
          return reject(Error(LOST));
        if (!pending.length) replied = Date.now();
        pending.push({ resolve, reject });
        try {
          ws.send(codec.exchange(2, encode.encode(JSON.stringify(op))).out);
        } catch (e) {
          stop(message(e));
        }
      });
  }
  let ask: ReturnType<typeof open> | undefined;
  port.onmessage = ({ data }) => {
    if (ended) return;
    if (data.op === "open") {
      try {
        if (socket) throw Error(LOST);
        ask = open(data.module, data.code);
      } catch (e) {
        stop(message(e));
      }
      return;
    }
    if (busy || !ready || !ask) return stop(LOST);
    busy = true;
    void read(data, ask, post)
      .catch((e) => post({ op: "error", message: message(e) }))
      .finally(() => {
        busy = false;
      });
  };
}
if ("WorkerGlobalScope" in globalThis) listen(globalThis as unknown as Port);
