import type { clockFor } from "./stage-live";
import type { PreviewStats } from "./stage-resolution";
import type { Told } from "./visual-outputs";
import type { Venue } from "./visual-show";

export type VisualProgress = { done: number; total: number };
export type PreviewEvents = {
  roomCode?: string;
  clockOnly?: boolean;
  onProgress?: (progress: VisualProgress) => void;
  onReady?: (ok: boolean, error?: string) => void;
  onRate?: (stats?: PreviewStats) => void;
  onMusic?: (music: ReturnType<typeof clockFor>) => void;
};
export type PreviewMonitor = PreviewEvents & {
  layout: unknown;
  test: boolean;
  fps: number;
};
export type ProgramMonitor = {
  venue: Venue;
  fps: number;
  tell: (stage: Told) => void;
};
export type StageAdapter = {
  /** Local to the sending tab. Never restored with the saved program. */
  lighting?: import("./dmx").DmxState;
  /** Local display credit while the DJ uses Now playing. */
  soloDj?: string;
  /** How many decks the DJ has in view. */
  lanes?: number;
  /** Who is on stage in this session. */
  djs?: import("./dj-tile").StageDj[];
  /** Only the public room approved by the most recent manual Take. */
  listenerRoom?: string;
  listenerJoin?: boolean;
  roomLayers?: Partial<
    Record<Venue, import("./stream-layout").RoomOverlay & { room: string }>
  >;
  preview: (canvas: HTMLCanvasElement, options: PreviewMonitor) => () => void;
  program: (canvas: HTMLCanvasElement, options: ProgramMonitor) => () => void;
};

// Registered once by the browser host, before the desk mounts. Desktop
// Stage keeps its existing iframe and shared texture paths.
export let browserStage: StageAdapter | undefined;
export function setBrowserStage(adapter: StageAdapter) {
  browserStage = adapter;
}
