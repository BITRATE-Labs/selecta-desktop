// `@tauri-apps/api/core` for the practice page (web/vite.config.ts aliases
// it). The desktop UI in ../../src calls `invoke` exactly as on Windows;
// this module answers from the practice desk in the AudioWorklet, from the
// page, or with the plain reason a command isn't available here. Every
// command's row lives in ../PARITY.md, the only list.
import parity from "../PARITY.md?raw";
import { page, readTable } from "./commands";
import workletUrl from "./practice-worklet.ts?worker&url";

const table = readTable(parity);

const utf8 = new TextDecoder();
const bytes = (s: string) => new TextEncoder().encode(s);
type Reply = { ok: boolean; data: ArrayBuffer };
let node: AudioWorkletNode | undefined;
let serial = 0;
const waiting = new Map<number, (r: Reply) => void>();

let stopped = "";
function call(kind: string, data: Uint8Array): Promise<Reply> {
  if (stopped) return Promise.reject(stopped);
  if (!node) return Promise.reject("Practice hasn't started");
  const id = ++serial;
  return new Promise((ok) => {
    waiting.set(id, ok);
    node!.port.postMessage({ type: "call", id, kind, data }, [data.buffer]);
  });
}
async function json<T>(kind: string, data = new Uint8Array()): Promise<T> {
  const r = await call(kind, data);
  const text = utf8.decode(r.data);
  // Tauri rejects with the error text; the UI shows it as written.
  if (!r.ok) throw text;
  return JSON.parse(text) as T;
}
async function binary(kind: string, data: Uint8Array) {
  const r = await call(kind, data);
  if (!r.ok) throw utf8.decode(r.data);
  return r.data;
}

export async function invoke<T>(
  cmd: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const name =
    cmd === "request" ? String((args.req as { cmd: string }).cmd) : cmd;
  const row = table.get(name);
  if (!row) throw "Not available in the browser yet";
  if (row.kind === "later" || row.kind === "never") throw row.reason;
  if (row.kind === "page") return page[name](args) as T;
  if (cmd === "request")
    return json<T>("request", bytes(JSON.stringify(args.req)));
  if (cmd === "transport_view") return json<T>("motion");
  if (cmd === "waveform")
    return binary("waveform", bytes(String(args.id))) as Promise<T>;
  if (cmd === "part_window")
    return binary(
      "part_window",
      bytes(JSON.stringify(args.query)),
    ) as Promise<T>;
  throw "Not available in the browser yet";
}

// Deck settings and edited demo rows, kept in this browser's IndexedDB.
const STORE = "saved";
const database = () =>
  new Promise<IDBDatabase>((ok, fail) => {
    const r = indexedDB.open("selecta-practice", 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error);
  });
async function load(key: string): Promise<Uint8Array> {
  const db = await database();
  return new Promise((ok) => {
    const r = db.transaction(STORE).objectStore(STORE).get(key);
    r.onsuccess = () => ok(r.result ?? new Uint8Array());
    r.onerror = () => ok(new Uint8Array());
  });
}
async function keep(key: string, value: Uint8Array) {
  const db = await database();
  db.transaction(STORE, "readwrite").objectStore(STORE).put(value, key);
}

export type Load = {
  renderMs: number;
  commandMs: number;
  quantumMs: number;
  quanta: number;
};
/**
 * Start the audio and the desk. Call from a click: browsers start audio only
 * after a gesture. Resolves once the demo crate is ready.
 */
export async function start(onLoad?: (l: Load) => void) {
  const ctx = new AudioContext({
    sampleRate: 48000,
    latencyHint: "interactive",
  });
  const [module, settings, edits] = await Promise.all([
    WebAssembly.compileStreaming(
      fetch(import.meta.env.BASE_URL + "listener.wasm"),
    ),
    load("settings"),
    load("edits"),
    ctx.audioWorklet.addModule(workletUrl),
  ]);
  await ctx.resume();
  const worklet = new AudioWorkletNode(ctx, "selecta-practice", {
    numberOfInputs: 0,
    outputChannelCount: [2],
    processorOptions: {
      module,
      seed: crypto.getRandomValues(new Uint8Array(32)),
      settings,
      edits,
    },
  });
  worklet.connect(ctx.destination);
  return new Promise<AudioContext>((ok, fail) => {
    worklet.port.onmessage = ({ data: m }) => {
      if (m.type === "open") {
        if (!m.ok) return fail(Error(utf8.decode(m.error)));
        node = worklet;
        ok(ctx);
      } else if (m.type === "result") {
        waiting.get(m.id)?.({ ok: m.ok, data: m.data });
        waiting.delete(m.id);
      } else if (m.type === "saved") {
        void keep(m.kind === 1 ? "settings" : "edits", m.data);
      } else if (m.type === "load") {
        onLoad?.(m);
      } else if (m.type === "failed") {
        // Every pending and later command gets the same plain answer.
        stopped =
          "The practice desk stopped (" + m.error + "). Reload the page.";
        console.error(stopped);
        const reply = { ok: false, data: bytes(stopped).buffer as ArrayBuffer };
        waiting.forEach((answer) => answer(reply));
        waiting.clear();
      } else if (m.type === "master") {
        master = m.data;
      }
    };
  });
}

// For web/check-practice.mjs: record the mix, then read it back.
let master: ArrayBuffer | undefined;
export const capture = () => call("capture", new Uint8Array());
export async function captured() {
  const result = await json<unknown>("captured");
  return { result, master: master! };
}
