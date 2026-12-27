import type { PracticeDesk } from "./practice-wasm.ts";

export type Clip = {
  type: "clip";
  id: Uint8Array;
  data: Float32Array;
  wave: Uint8Array;
  analysis: Uint8Array;
  done: number;
};
type Decoder = Pick<
  PracticeDesk,
  "clipBegin" | "clipFill" | "clipEnd" | "error"
>;

/** One operation per render quantum. Use smaller slices while another deck
 * sounds, leaving time to mix and handle room traffic. A finished transfer,
 * including a rejected final slice, removes exactly one item from the queue. */
export function arrive(desk: Decoder, queue: Clip[], playing: boolean) {
  const clip = queue[0];
  if (!clip) return;
  let error: Uint8Array | undefined;
  if (clip.done < 0) {
    clip.done = 0;
    if (desk.clipBegin(clip.data.length / 2)) return;
    error = desk.error();
  } else if (clip.done < clip.data.length) {
    const size = playing ? 1 << 18 : 1 << 19;
    const end = Math.min(clip.data.length, clip.done + size);
    const part = clip.data.subarray(clip.done, end);
    clip.done = end;
    if (desk.clipFill(part)) return;
    error = desk.error();
  } else {
    const reply = desk.clipEnd(clip.id, clip.wave, clip.analysis);
    if (!reply.ok) error = reply.data;
  }
  queue.shift();
  return { type: "clip", id: clip.id, ok: !error, error };
}
