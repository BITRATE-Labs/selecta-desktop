import type { Library, Snapshot } from "../../src/api";
import type { Venue } from "../../src/visual-show";
import type { Motion } from "../../src/transport-view";
import { browserStage, setBrowserStage } from "../../src/stage-live-adapter.ts";
import { publicListenerRoom } from "../../src/stream-layout.ts";
import type { OutputOptions } from "./browser-stage-output.ts";

// The desk already reads these. Until someone opens a monitor or starts a
// stream, keep only the latest references and do no drawing or media reads.
export type DeskFeed = {
  snapshot?: Snapshot;
  library?: Library;
  motion?: Motion;
  snapshotAt: number;
  motionAt: number;
};
const feed: DeskFeed = { snapshotAt: -Infinity, motionAt: -Infinity };
export function stageLibrary(library: Library) {
  feed.library = library;
}
export function stageSnapshot(snapshot: Snapshot) {
  if (
    browserStage?.listenerRoom &&
    browserStage.listenerRoom !== publicListenerRoom(snapshot)
  ) {
    browserStage.listenerRoom = undefined;
    browserStage.listenerJoin = undefined;
  }
  const layers = browserStage?.roomLayers;
  if (layers) {
    const current = publicListenerRoom(snapshot);
    for (const venue of ["simple", "orbit"] as const)
      if (layers[venue]?.room !== current) delete layers[venue];
  }
  feed.snapshot = snapshot;
  feed.snapshotAt = performance.now();
}
export function stageTransport(packet: unknown) {
  feed.motion = packet as Motion;
  feed.motionAt = performance.now();
}

const runtime = () => import("./browser-stage-runtime.ts");
type Runtime = Awaited<ReturnType<typeof runtime>>;

function mount(
  start: (stage: Runtime) => () => void,
  fail: (error: string) => void,
) {
  let stop: (() => void) | undefined;
  let active = true;
  void runtime()
    .then((stage) => {
      if (active) stop = start(stage);
    })
    .catch((e) => {
      if (active) fail(e instanceof Error ? e.message : String(e));
    });
  return () => {
    active = false;
    stop?.();
  };
}

export function installBrowserStage() {
  setBrowserStage({
    preview: (canvas, options) =>
      mount(
        (stage) => stage.preview(feed, canvas, options),
        (message) => options.onReady?.(false, message),
      ),
    program: (canvas, options) =>
      mount(
        (stage) => stage.monitor(feed, canvas, options),
        (message) => options.tell({ error: message }),
      ),
  });
}

/** One stable, clean 2D picture per venue, with no desk chrome or draft edits. */
export async function acquireProgram(
  venue: Venue,
  options: OutputOptions = {},
) {
  const stage = await runtime();
  return stage.acquire(feed, venue, options);
}
