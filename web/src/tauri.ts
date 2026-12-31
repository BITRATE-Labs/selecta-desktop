import { asker } from "./asker";
import { LibraryRows } from "./library-rows";
import { installVisualHost } from "./visual-host";
import { stageSnapshot, stageLibrary, stageTransport } from "./browser-stage";
import {
  hostedEnabled,
  startHosted,
  cancelHosted,
  startingRoom,
} from "./hosted";
import {
  pendingProfileSwitch,
  profileCommand,
  requireProfile,
} from "./browser-profiles";
import { checkDesk } from "./profile-choice";
import { connectLibrary } from "./profile-client";
// `@tauri-apps/api/core` for the practice page (web/vite.config.ts aliases
// it). The desktop UI in ../../src calls `invoke` exactly as on Windows;
// this module answers from the practice desk in the AudioWorklet, from the
// page, or with the plain reason a command isn't available here. Every
// command's row lives in ../PARITY.md, the only list; so do the menu items
// that lead to a refused command, which the menus show disabled.
import parity from "../PARITY.md?raw";
import { installRecorder, playingRecording, recordingActive } from "./recorder";
import { BrowserOutputs } from "./browser-outputs";
import { deskInvite } from "../../src/room-link";
import { watchAudio } from "./watch-audio";
import "./watch-audio.css";
import {
  outputs,
  music,
  page,
  profiles,
  readMenu,
  readTable,
  video,
} from "./commands";
import type { Done } from "./decode-worker";
import {
  cancelImport,
  cloudSelection,
  closeSample,
  cover,
  fillGrids,
  importFolder,
  musicChanged,
  openSample,
  prepareEditor,
  preparingMusic,
  readVirtualDJ,
  virtualLibrary,
  startMusic,
  timings,
} from "./music";
import workletUrl from "./practice-worklet.ts?worker&url";
import { lookupRoom, publicRooms } from "./relay";
import socketsUrl from "./room-sockets.ts?worker&url";
import { keep, load, SaveBarrier, settingsWriter, withPickup } from "./saved";
import type { Snapshot, Library, PickupPreferences } from "../../src/api";
let routing: BrowserOutputs | undefined;
let controllers:
  ReturnType<typeof import("./browser-midi").installMidi> | undefined;

(globalThis as { selectaHosted?: boolean }).selectaHosted = hostedEnabled;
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
music.cover = cover;
music.xml = readVirtualDJ;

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
const reads = new Set(["snapshot", "wanted", "library", "admitted", "row"]);
const ask = <T>(req: Record<string, unknown>): Promise<T> => {
  const pending = pendingProfileSwitch();
  if (pending && (req.cmd === "grid_next" || req.cmd === "grid_done"))
    return pending.then(() => ask<T>(req));
  if (pending && !reads.has(String(req.cmd)))
    return Promise.reject<T>("Switching profiles.");
  return json<T>("request", bytes(JSON.stringify(req)));
};

let joining = 0;
const saves = new SaveBarrier();

async function beforeSwitch() {
  // Worklet replies follow all earlier saved messages on the same port.
  // Wait for their database commits too, including controller changes.
  const snapshot = await ask<Snapshot>({ cmd: "snapshot" });
  await saves.wait();
  checkDesk(snapshot);
  if (joining || startingRoom()) throw Error("Finish joining the room first.");
  if (recordingActive || playingRecording)
    throw Error("Stop recording or playback before switching profiles.");
  if (preparingMusic() || arriving.size)
    throw Error("Wait for the music to finish loading.");
  if (document.querySelector("dialog.vault[open], dialog.computerVisit[open]"))
    throw Error("Close the music connection window before switching profiles.");
  await video.checkProfile?.();
}

profiles.run = async (request) => {
  if (request.action !== "list") {
    const { settingsSaved } = await import("../../src/settings-store");
    await settingsSaved();
  }
  return profileCommand(request, beforeSwitch);
};

function commandName(cmd: string, args: Record<string, unknown>) {
  const name =
    cmd === "request" ? String((args.req as { cmd: string }).cmd) : cmd;
  if (
    pendingProfileSwitch() &&
    (table.get(name)?.kind === "page" || name === "room")
  )
    throw "Switching profiles.";
  return name;
}

export async function invoke<T>(
  cmd: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const name = commandName(cmd, args);
  if (name === "room" && hostedEnabled)
    return startHosted(
      args.req as Record<string, unknown>,
      ask,
      admitted,
    ) as Promise<T>;
  if (name === "cancel_room")
    cancelHosted((args.req as Record<string, unknown>).attempt);
  const row = table.get(name);
  if (!row) throw "Not available in the browser yet";
  if (row.kind === "later" || row.kind === "never") throw row.reason;
  if (row.kind === "page") return page[name](args) as T;
  if (cmd === "request")
    return deskRequest<T>(name, args.req as Record<string, unknown>);
  if (cmd === "transport_view") {
    const packet = await json<T>("motion");
    stageTransport(packet);
    return packet;
  }
  if (cmd === "waveform")
    return binary("waveform", bytes(String(args.id))) as Promise<T>;
  if (cmd === "part_window")
    return binary(
      "part_window",
      bytes(JSON.stringify(args.query)),
    ) as Promise<T>;
  throw "Not available in the browser yet";
}

let displayed = new LibraryRows();

function checkPreview(name: string, req: Record<string, unknown>) {
  if (recordingActive && (name === "sample_listen" || name === "cue_listen")) {
    const route = req as {
      separate?: boolean;
      preview?: { separate?: boolean };
    };
    if (!(name === "sample_listen" ? route.separate : route.preview?.separate))
      throw "Use separate headphones to preview while recording.";
  }
  if (name === "sample_stop" && (req as { close?: boolean }).close)
    closeSample();
}

async function roomList<T>(input?: string) {
  if (input !== undefined) {
    const code = input.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code))
      throw "Enter a six-character listener code.";
    const room = await lookupRoom(code);
    if (room === null) throw "Room lookup is unavailable right now.";
    return ask<T>({ cmd: "public_rooms", code, rooms: room ? [room] : [] });
  }
  const rooms = await publicRooms();
  if (!rooms) throw "Public rooms are unavailable right now.";
  return ask<T>({ cmd: "public_rooms", rooms });
}

async function deskRequest<T>(
  name: string,
  req: Record<string, unknown>,
): Promise<T> {
  checkPreview(name, req);
  if (name === "control") {
    const loading = cloudSelection(req.change);
    if (loading) await loading;
  }
  if (name === "sample_open") return openSample<T>(req) as Promise<T>;
  if (
    (name === "drop_open" || (name === "analysis" && req.library)) &&
    typeof req.id === "string"
  )
    await prepareEditor(req.id);
  if (name === "drop_listen") {
    const id = (req.preview as { candidate?: { id?: string } })?.candidate?.id;
    if (id) await prepareEditor(id);
  }
  if (name === "public_rooms")
    return roomList<T>(req.code as string | undefined);
  if (name === "library") {
    const library = await displayed.read((song_version) =>
      ask<Library>({ ...req, song_version }),
    );
    virtualLibrary.include(library);
    controllers?.catalog(library.catalog);
    stageLibrary(library);
    return library as T;
  }
  if (name === "join") {
    const attempt = req.attempt ?? Date.now();
    joining++;
    try {
      await ask({ ...req, attempt });
      return (await admitted(attempt)) as T;
    } finally {
      joining--;
    }
  }

  const result = await ask<T>(req);
  if (name === "control")
    controllers?.softwareMove(req.change, req.catch === true);
  if (
    name === "edit" ||
    name === "cues" ||
    name === "playlist" ||
    name === "analysis"
  )
    musicChanged();
  if (
    name === "analysis" &&
    req.action === "pause_work" &&
    req.paused === false
  )
    void fillGrids();
  if (name === "snapshot") {
    routing?.describe((result as Snapshot).audio);
    stageSnapshot(result as Snapshot);
    controllers?.observe(result as Snapshot, !!req.navigation);
  }
  return result;
}

// As the desktop does, a join returns once the room has welcomed this DJ.
async function admitted(attempt: unknown) {
  const until = Date.now() + 16000;
  while (!(await ask<boolean>({ cmd: "admitted", attempt }))) {
    if (Date.now() > until) {
      await ask({ cmd: "cancel_room", attempt }).catch(() => {});
      throw "Room took too long to respond. Try again.";
    }
    await new Promise((ok) => setTimeout(ok, 25));
  }
  return null;
}

// The room's sockets live on a Worker (room-sockets.ts), wired straight to
// the worklet, so the UI's work on this thread never holds up the room.
let sockets: Worker | undefined;
/** For web/check-room.mjs: lose every room socket, as a network drop does. */
export function drop() {
  sockets?.postMessage({ type: "drop" });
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
        wave: done.wave,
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
  requireProfile();
  const ctx = new AudioContext({
    sampleRate: 48000,
    latencyHint: "interactive",
  });
  context = ctx;
  const wasm = await (
    await fetch(import.meta.env.BASE_URL + "listener.wasm")
  ).arrayBuffer();
  const [module, settings, edits, library, pickup] = await Promise.all([
    WebAssembly.compile(wasm),
    load<Uint8Array>("settings"),
    load<Uint8Array>("edits"),
    connectLibrary(),
    load<PickupPreferences>("midi_pickup"),
    ctx.audioWorklet.addModule(workletUrl),
  ]);
  const invitation = deskInvite(location.hash);
  const watchPreview = invitation?.length === 6;
  if (invitation) {
    const unlock = () => {
      void ctx.resume();
    };
    const clear = () => {
      if (ctx.state !== "running") return;
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
      ctx.removeEventListener("statechange", clear);
    };
    window.addEventListener("pointerdown", unlock, true);
    window.addEventListener("keydown", unlock, true);
    ctx.addEventListener("statechange", clear);
    unlock();
    clear();
  } else await ctx.resume();
  const none = new Uint8Array();
  const writeSettings = settingsWriter(settings);
  const worklet = new AudioWorkletNode(ctx, "selecta-practice", {
    numberOfInputs: 1,
    numberOfOutputs: 3,
    outputChannelCount: [2, 2, 2],
    processorOptions: {
      module,
      seed: crypto.getRandomValues(new Uint8Array(32)),
      asker: asker(),
      settings: withPickup(settings, pickup),
      edits: edits ?? none,
      catalog: library.initial ?? none,
      demos: bytes("[]"),
      watchPreview,
    },
  });
  worklet.connect(ctx.destination);
  const routes = new BrowserOutputs(ctx, worklet, (separate) =>
    ask<void>({ cmd: "cue_route", separate }),
  );
  routing = routes;
  outputs.refresh = (choose) => routes.refresh(choose);
  outputs.open = (choice) => routes.open(choice);
  sockets = new Worker(socketsUrl, { type: "module" });
  const net = new MessageChannel();
  sockets.postMessage({ type: "port", port: net.port1 }, [net.port1]);
  worklet.port.postMessage({ type: "net-port", port: net.port2 }, [net.port2]);
  const writes = new Map<number, Promise<boolean>[]>();
  const writers = [
    undefined,
    writeSettings,
    (data: Uint8Array) => keep("edits", data),
    library.save,
  ];
  function finishRequest(m: Reply & { id: number }) {
    const finish = (ok: boolean) => {
      waiting.get(m.id)?.(
        ok
          ? { ok: m.ok, data: m.data }
          : {
              ok: false,
              data: bytes(
                "Could not save changes in this browser. Check available storage and retry.",
              ).buffer,
            },
      );
      waiting.delete(m.id);
    };
    const pending = writes.get(m.id);
    writes.delete(m.id);
    if (pending)
      void Promise.all(pending).then((values) => finish(values.every(Boolean)));
    else finish(true);
  }
  function remember(m: { id: number; kind: number; data: Uint8Array }) {
    const pending = writes.get(m.id) ?? [];
    const writer = writers[m.kind];
    pending.push(
      saves.track(
        m.kind,
        writer ? writer(m.data) : Promise.reject(Error("Unknown save type.")),
      ),
    );
    writes.set(m.id, pending);
  }
  // The worklet can fail during startup, before each output has opened.
  const outputsToClose: Array<() => void> = [library.close];
  function stop(m: { why?: Uint8Array; error: string }) {
    // Every pending and later command gets the same plain answer.
    const why = m.why ? utf8.decode(m.why) : "";
    stopped = "Audio stopped. Reload Selecta to continue.";
    for (const close of outputsToClose.splice(0)) close();
    controllers?.stop();
    console.error("Selecta audio engine stopped", m.error, why);
    arriving.forEach((answer) => answer(stopped));
    arriving.clear();
    const reply = { ok: false, data: bytes(stopped).buffer as ArrayBuffer };
    waiting.forEach((answer) => answer(reply));
    waiting.clear();
  }
  await new Promise<void>((ok, fail) => {
    worklet.port.onmessage = ({ data: m }) => {
      if (m.type === "open") {
        if (!m.ok) {
          library.close();
          return fail(Error(utf8.decode(m.error)));
        }
        node = worklet;
        displayed = new LibraryRows();
        ok();
      } else if (m.type === "result") {
        finishRequest(m);
      } else if (m.type === "saved") {
        remember(m);
      } else if (m.type === "clip") {
        const id = utf8.decode(m.id);
        arriving.get(id)?.(m.ok ? undefined : utf8.decode(m.error));
        arriving.delete(id);
      } else if (m.type === "load") {
        onLoad?.(m);
      } else if (m.type === "failed") {
        stop(m);
        fail(Error(stopped));
      } else if (m.type === "master") {
        master = m.data;
      } else if (m.type === "first") {
        first = m.frame;
      } else if (m.type === "sound") {
        // Wall time, in ms, when that output reached this point.
        sounds.push({
          on: m.on,
          at: Date.now() - (ctx.currentTime - m.at) * 1000,
        });
      }
    };
  });
  if (watchPreview) outputsToClose.push(watchAudio(ctx, worklet.port));
  outputsToClose.push(
    installRecorder(
      ctx,
      worklet,
      () => ask<void>({ cmd: "stop_previews" }),
      routes,
    ),
  );
  await startMusic(ask, deliver, module);
  const { installMidi } = await import("./browser-midi");
  const { values } = await ask<{ values: Record<string, unknown> }>({
    cmd: "settings",
  });
  controllers = installMidi(
    module,
    ask,
    {
      mode: values["pickup.mode"] as PickupPreferences["mode"],
      overrides: values["pickup.overrides"] as PickupPreferences["overrides"],
      curves: values["pickup.curves"] as PickupPreferences["curves"],
    },
    values,
  );
  outputsToClose.push(
    installVisualHost(ctx, worklet, () => ask<void>({ cmd: "stop_previews" })),
  );
  return ctx;
}

// For web/check-practice.mjs and web/check-music.mjs: record the mix, then
// read it back; and when each load was decoded and playable. For
// web/check-room.mjs: when the output started and stopped sounding.
let master: ArrayBuffer | undefined;
export const sounds: { on: boolean; at: number }[] = [];
let first = -1;
let context: AudioContext | undefined;
/**
 * A capture's per-second mixer digests so far, each with the wall time it
 * reached the speakers (as the listener check measures them).
 */
export async function proofs() {
  const list = await ask<{ at: number }[]>({ cmd: "proofs" });
  const ts = context!.getOutputTimestamp();
  return list.map((p) => ({
    ...p,
    wall:
      performance.timeOrigin +
      ts.performanceTime! +
      ((first + p.at) / context!.sampleRate - ts.contextTime!) * 1000,
  }));
}
export const capture = () => call("capture", new Uint8Array());
export async function captured() {
  const result = await json<unknown>("captured");
  return { result, master: master! };
}
export { timings };
