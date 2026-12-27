// When this DJ is talking: push to talk or voice activity, mute and deafen.
// No runtime imports but the key list, so Tests/voice-talk.test.mjs runs it.
import keys from "./voice-keys.json" with { type: "json" };
import type { Allow } from "./voice-gate";

export const refusedKey = "That key is used for typing or decks. Pick another.";
/** The name of a key or mouse button Talk may use. */
export const keyName = (code: string) =>
  (keys as unknown as Record<string, [string, number]>)[code]?.[0];
/** What a key or mouse event is called in the list. */
export const eventCode = (e: { code?: string; button?: number }) =>
  e.code || "Mouse" + e.button;

export type TalkOptions = {
  /** Push to talk, or open by itself on speech. */
  mode: "push" | "voice";
  style: "hold" | "toggle";
  /** How long a hold stays open after letting go, in ms. */
  tail: number;
};

export class Talk {
  muted = false;
  deaf = false;
  onAir = false;
  private held = new Set<string>();
  private on = false;
  private until = 0;
  options: TalkOptions;
  constructor(options: TalkOptions) {
    this.options = options;
  }
  /** False when the DJ is muted, so the page can say so. */
  down(from: string) {
    if (this.options.mode !== "push") return true;
    if (this.silent) return false;
    if (this.options.style === "toggle") this.on = !this.on;
    else this.held.add(from);
    return true;
  }
  up(from: string, now: number) {
    if (this.held.delete(from) && !this.held.size)
      this.until = this.onAir ? 0 : now + this.options.tail;
  }
  /** A blip in the room or the devices ends press on, press off. A key still
   * held is still a wish to talk. */
  settle() {
    this.on = false;
  }
  /** A lost device, mute: nothing stays open. */
  release() {
    this.held.clear();
    this.on = false;
    this.until = 0;
  }
  /** Pause the chat mic without changing a DJ's mute, toggle or held keys.
   * A word ending just before the switch must not resume in chat. */
  setOnAir(on: boolean) {
    this.onAir = on;
    if (on) this.until = 0;
  }
  setMuted(muted: boolean) {
    this.muted = muted;
    // Talking again means hearing again.
    if (!muted) this.deaf = false;
    this.release();
  }
  setDeaf(deaf: boolean) {
    this.deaf = deaf;
    this.release();
  }
  set(options: TalkOptions) {
    if (
      options.mode !== this.options.mode ||
      options.style !== this.options.style
    )
      this.release();
    this.options = options;
  }
  get silent() {
    return this.muted || this.deaf || this.onAir;
  }
  /** `lost`: nobody knows whether it is still down, so only the
   * button on the screen counts. */
  allow(now: number, lost = false): Allow {
    if (this.silent) return "off";
    if (this.options.mode === "voice") return "voice";
    const down = lost ? this.held.has("button") : this.on || this.held.size;
    return down || now < this.until ? "talk" : "off";
  }
}

/** Presses since the last look, for one key or pad. */
export class Presses {
  private count?: number;
  private held = false;
  read([held, count]: [boolean, number], down: () => void, up: () => void) {
    const first = this.count === undefined;
    const pressed = count !== this.count;
    this.count = count;
    if (first) return;
    // A tap between two looks is a whole press.
    if (pressed) {
      if (this.held) up();
      down();
      if (!held) up();
    } else if (this.held && !held) up();
    this.held = held;
  }
}
