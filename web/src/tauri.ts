// `@tauri-apps/api/core` for the practice page (web/vite.config.ts aliases
// it). The desktop UI in ../../src calls `invoke` exactly as on Windows;
// this module answers from the practice desk in the AudioWorklet, from the
// page, or with the plain reason a command isn't available here. Every
// command's row lives in ../PARITY.md, the only list; so do the menu items
// that lead to a refused command, which the menus show disabled.
import parity from "../PARITY.md?raw";
import { music, page, readMenu, readTable } from "./commands";
import type { Done } from "./decode-worker";
import {
  cancelImport,
  demoRows,
  importFolder,
  startMusic,
  timings,
} from "./music";
import workletUrl from "./practice-worklet.ts?worker&url";
import { keep, load } from "./saved";

const table = readTable(parity);
const menu = readMenu(parity);
(
  globalThis as { selectaUnavailable?: (item: string) => string | undefined }
).selectaUnavailable = (item) => {
  const row = table.get(menu.get(item) ?? menu.get(item.split(" · ")[0]) ?? "");
  return row && (row.kind === "later" || row.kind === "never")
    ? row.reason
    : undefined;
};
music.import = (o) => importFolder(o);
music.cancel = cancelImport;

const utf8 = new TextDecoder();
const bytes = (s: string) => new TextEncoder().encode(s);
type Reply = { ok: boolean; data: ArrayBuffer };
let node: AudioWorkletNode | undefined;
let serial = 0;
const waiting = new Map<number, (r: Reply) => void>();
const arriving = new Map<string, (error?: string) => void>();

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
const ask = <T>(req: Record<string, unknown>) =>
  json<T>("request", bytes(JSON.stringify(req)));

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
  if (cmd === "request") return ask<T>(args.req as Record<string, unknown>);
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

/** A decoded track goes to the worklet, which copies it in between quanta. */
function deliver(id: string, done: Done & { ok: true }) {
  return new Promise<void>((ok, fail) => {
    arriving.set(id, (error) => (error ? fail(error) : ok()));
    const analysis = bytes(JSON.stringify(done.info.analysis ?? null));
    node!.port.postMessage(
      {
        type: "clip",
        id: bytes(id),
        data: done.data,
        peaks: done.peaks,
        analysis,
      },
      [done.data!.buffer],
    );
  });
}

export type Load = {
  renderMs: number;
  commandMs: number;
  quantumMs: number;
  quanta: number;
  worstMs: number;
  late: number;
  memory: number;
};
/**
 * Start the audio and the desk. Call from a click: browsers start audio only
 * after a gesture. Resolves once the desk is ready.
 */
export async function start(onLoad?: (l: Load) => void) {
  const ctx = new AudioContext({
    sampleRate: 48000,
    latencyHint: "interactive",
  });
  const wasm = await (
    await fetch(import.meta.env.BASE_URL + "listener.wasm")
  ).arrayBuffer();
  const build = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", wasm)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  const module = await WebAssembly.compile(wasm);
  const [crate, settings, edits, catalog] = await Promise.all([
    demoRows(module, build),
    load<Uint8Array>("settings"),
    load<Uint8Array>("edits"),
    load<Uint8Array>("catalog"),
    ctx.audioWorklet.addModule(workletUrl),
  ]);
  await ctx.resume();
  const none = new Uint8Array();
  const worklet = new AudioWorkletNode(ctx, "selecta-practice", {
    numberOfInputs: 0,
    outputChannelCount: [2],
    processorOptions: {
      module,
      seed: crypto.getRandomValues(new Uint8Array(32)),
      settings: settings ?? none,
      edits: edits ?? none,
      catalog: catalog ?? none,
      demos: bytes(JSON.stringify(crate.rows)),
    },
  });
  worklet.connect(ctx.destination);
  const keys = ["", "settings", "edits", "catalog"];
  await new Promise<void>((ok, fail) => {
    worklet.port.onmessage = ({ data: m }) => {
      if (m.type === "open") {
        if (!m.ok) return fail(Error(utf8.decode(m.error)));
        node = worklet;
        ok();
      } else if (m.type === "result") {
        waiting.get(m.id)?.({ ok: m.ok, data: m.data });
        waiting.delete(m.id);
      } else if (m.type === "saved") {
        void keep(keys[m.kind], m.data);
      } else if (m.type === "clip") {
        const id = utf8.decode(m.id);
        arriving.get(id)?.(m.ok ? undefined : utf8.decode(m.error));
        arriving.delete(id);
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
  await startMusic(ask, deliver, crate);
  return ctx;
}

// For web/check-practice.mjs and web/check-music.mjs: record the mix, then
// read it back; and when each load was decoded and playable.
let master: ArrayBuffer | undefined;
export const capture = () => call("capture", new Uint8Array());
export async function captured() {
  const result = await json<unknown>("captured");
  return { result, master: master! };
}
export { timings };
