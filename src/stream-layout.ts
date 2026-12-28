import type { Snapshot } from "./api";
import { publicCode } from "./room-link.ts";
import { face, ink, type Ctx } from "./stage-canvas.ts";
import type { VisualScene } from "./visual-show.ts";

// A full-frame draft. Its layers can be saved, its listener link cannot.
export const streamLayout: VisualScene = {
  name: "Stream",
  size: [1280, 720],
  streamPreset: true,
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
      rect: [45, 247, 333, 259],
      content: "deck",
      display: "playing",
      titles: "audible",
      overlay: true,
      inset: 0,
    },
    {
      id: "Waveform1",
      rect: [0, 512, 1280, 128],
      content: "waveform",
      waveStyle: "mix",
      beats: 16,
      titles: "audible",
      overlay: true,
      inset: 0,
    },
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

export function drawListenerLink(ctx: Ctx, code: string) {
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
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#070c1599";
  ctx.beginPath();
  ctx.roundRect(0, 0, 190, 84, 9);
  ctx.fill();
  ctx.font = face(17, 600);
  ctx.fillStyle = "#b9c8d7";
  ctx.fillText("selecta.basicbit.net/", 12, 19, 166);
  ctx.font = face(38, 700);
  ctx.fillStyle = ink;
  ctx.fillText(code, 11, 52, 168);
  ctx.restore();
}
