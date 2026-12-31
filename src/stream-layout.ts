import type { Snapshot } from "./api";
import { publicCode, roomOrigin, surfaces } from "./room-link.ts";
import { drawLogoBars, logoPulse, stillBars } from "./logo-bars.ts";
import { streamDjs } from "./stage-layout.ts";
import type { Music } from "./stage-music";
import { face, ink, type Ctx } from "./stage-canvas.ts";
import type { VisualScene } from "./visual-show.ts";

// A full-frame draft. Its layers can be saved, its listener link cannot.
export const streamLayout: VisualScene = {
  name: "Stream",
  size: [1280, 720],
  streamPreset: true,
  djs: true,
  zones: [
    {
      id: "Visual",
      rect: [0, 0, 1280, 720],
      content: "shader",
      scene: "lens",
      titles: "never",
      inset: 0,
    },
    {
      id: "Playing1",
      rect: [45, 151, 538, 227],
      content: "deck",
      display: "playing",
      titles: "audible",
      overlay: true,
      inset: 0,
    },
    {
      id: "Waveform1",
      rect: [0, 384, 1280, 256],
      content: "waveform",
      waveStyle: "mix",
      waveAlign: "bottom",
      waveRows: 4,
      beats: 16,
      titles: "audible",
      overlay: true,
      inset: 0,
    },
    streamDjs,
  ],
};

// An unlisted room may also have a listener code. Only the relay's confirmed
// public listing qualifies, and only for the same room the DJ chose.
export function publicListenerRoom({
  room,
  review,
}: Pick<Snapshot, "room" | "review">) {
  const group = room?.group;
  const id = room?.public_id;
  return !review &&
    room?.online &&
    group &&
    !group.ended &&
    group.settings?.listing?.trim() &&
    group.settings.listed === "Listed" &&
    id &&
    publicCode(id)
    ? id
    : undefined;
}

type Signal = Pick<
  Music,
  "playing" | "pulse" | "bass" | "mid" | "high" | "energy" | "spectrum"
>;
const pulses = new WeakMap<Ctx, ReturnType<typeof logoPulse>>();
const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
const address = new URL(roomOrigin).host + "/";

function stamp(ctx: Ctx, t: number, music?: Signal) {
  let shape = stillBars;
  if (music && !reduced?.matches) {
    let pulse = pulses.get(ctx);
    if (!pulse && music.playing) {
      pulse = logoPulse("stage");
      pulses.set(ctx, pulse);
    }
    if (pulse)
      shape = music.playing
        ? pulse(t, music.energy, music.bass, music.pulse)
        : pulse(t, 0, 0);
  } else pulses.delete(ctx);

  // Reuse the mixer's smoothed spectrum. Four light ranges, no extra
  // analyser, video pass or full-frame blur.
  ctx.translate(45, 43);
  ctx.scale(1.76, 1.76);
  const lit = music?.playing && shape !== stillBars;
  const bands = lit ? music.spectrum : undefined;
  drawLogoBars(ctx, shape, 0, bands);
}

/** Draw on top of the final picture only. No cached frame can retain an invite. */
export function drawListenerLink(
  ctx: Ctx,
  code: string,
  join = false,
  t = 0,
  music?: Signal,
) {
  if (!/^[A-Z0-9]{6}$/.test(code)) return;
  ctx.save();
  ctx.setTransform(
    ctx.canvas.width / 1280,
    0,
    0,
    ctx.canvas.height / 720,
    0,
    0,
  );
  ctx.translate(45, 36);
  if (join) ctx.scale(1.3, 1.3);
  paintLink(ctx, code, join, t, music);
  ctx.restore();
}

export type RoomOverlay = { code: string; first: number; last: number };
export function codeForTake(
  grant: RoomOverlay | undefined,
  revision: number | undefined,
) {
  return grant && revision && revision >= grant.first && revision <= grant.last
    ? grant.code
    : undefined;
}

/** A room code is supplied by the current frame, never by a serialized layer. */
export function drawRoomCode(
  ctx: Ctx,
  code: string,
  join: boolean,
  w: number,
  h: number,
  t: number,
  music: Signal,
) {
  if (!/^[A-Z0-9]{6}$/.test(code) && code !== "••••••") return;
  const width = join ? 289 : 270;
  const scale = Math.min(w / width, h / 86);
  ctx.save();
  ctx.translate((w - scale * width) / 2, (h - scale * 86) / 2);
  ctx.scale(scale, scale);
  paintLink(ctx, code, join, t, music);
  ctx.restore();
}

function paintLink(
  ctx: Ctx,
  code: string,
  join: boolean,
  t: number,
  music?: Signal,
) {
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#070c15e8";
  ctx.beginPath();
  const width = join ? 190 : 171;
  ctx.roundRect(0, 0, 85 + width + 14, 86, 10);
  ctx.fill();
  ctx.font = face(17, 600);
  ctx.fillStyle = "#ccd8e7";
  ctx.fillText(
    address + (join ? surfaces.join : surfaces.watch),
    85,
    21,
    width,
  );
  ctx.font = face(40, 700);
  ctx.letterSpacing = "2px";
  ctx.fillStyle = ink;
  ctx.fillText(code, 84, 54, width);
  stamp(ctx, t, music);
}
