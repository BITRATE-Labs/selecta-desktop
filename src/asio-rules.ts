// Pure rules for switching between Windows audio and a controller's own ASIO
// driver. No runtime imports, so Tests/asio-rules.test.mjs runs them in Node.
import type { Choice, Snapshot } from "./api";
import type { agentGo } from "./stop-rules";

export type Preference = "ask" | "always" | "never";

// The whole name has to be the controller's. Generic drivers never match.
export function controllerDriver(model: string, drivers: string[]) {
  const own = RegExp(
    "^DDJ" + model + (model === "FLX6" ? "(GT)?" : "") + "(ASIO)?(DRIVER)?$",
  );
  const found = drivers.filter((name) =>
    own.test(name.replace(/[^a-z0-9]/gi, "").toUpperCase()),
  );
  return found.length === 1 ? found[0] : undefined;
}

// Zero-based stereo pairs. Only the FLX10 has a known cue pair.
export function defaultPairs(driver: string, outputs: number) {
  const known = outputs === 4 && /DDJ[ -]?FLX[ -]?10/i.test(driver);
  return { master: 0, phones: known ? 1 : null };
}

const playing = (s: Snapshot) =>
  [s.view.board, s.plan].some(
    (b) => b && (b.decks.some((d) => d.playing) || !!b.sampler?.mask),
  );

// The output has already stopped. A silent clock may still run the decks.
export const dead = (s: Snapshot) => !s.audio.running && !!s.audio.error;

export const micOn = ({ audio: { choice, local } }: Pick<Snapshot, "audio">) =>
  local.mic > 0 && !!(choice.microphone || choice.asio?.mic != null);
export const lineOn = ({ audio: { choice, local } }: Pick<Snapshot, "audio">) =>
  !!choice.asio?.channels.some((c, i) => c != null && local.input[i] === 1);

// What can be heard now, as sentences.
export function sounding(s: Snapshot) {
  if (dead(s)) return "";
  return [
    playing(s) && "Music is playing.",
    micOn(s) && "Your microphone is on.",
    lineOn(s) && "A line input is on.",
  ]
    .filter(Boolean)
    .join(" ");
}

// What a switch would interrupt. Empty means nothing.
export function interruption(s: Snapshot) {
  if (dead(s)) return "";
  return [
    sounding(s),
    // Selecta's own recording carries on through a switch.
    s.record && !s.recordings?.automatic && "Your recording is open.",
    s.room && s.room.role !== "solo" && "You are in a live room.",
  ]
    .filter(Boolean)
    .join(" ");
}

// What a switch cuts, for the shared prompt's rule on who may answer it.
export function audioNeed(
  s: Pick<Snapshot, "audio" | "record" | "recordings">,
): Parameters<typeof agentGo>[0] {
  if (micOn(s) || lineOn(s)) return "inputs";
  return s.record && !s.recordings?.automatic ? "recording" : "decks";
}

export function audioMove(x: {
  preference: Preference;
  driver?: string;
  current?: string;
  busy: boolean;
  // The answer already given on this connection, and whether sound was on.
  declined?: "live" | "dead";
  dead: boolean;
  // The driver took Selecta down while opening, or has just stopped by itself.
  unsafe: boolean;
}): "none" | "offer" | "ask" | "switch" {
  if (!x.driver || x.driver === x.current || x.preference === "never")
    return "none";
  const move =
    x.preference !== "always" || x.unsafe ? "offer" : x.busy ? "ask" : "switch";
  // One popup per connection, and one more if sound has stopped since.
  const answered = x.declined === "dead" || (x.declined && !x.dead);
  return answered && move !== "switch" ? "none" : move;
}

// The desk refuses an unconfirmed switch if something started meanwhile.
export const refused = (e: unknown) =>
  String(e).includes("Something started playing");

// A controller's MIDI port can appear before its driver is ready to open.
export async function untilReady<T>(
  open: () => Promise<T>,
  waiting: () => boolean,
  limit = 8000,
  delay = 1500,
) {
  const end = Date.now() + limit;
  for (;;)
    try {
      return await open();
    } catch (e) {
      if (refused(e) || Date.now() >= end || !waiting()) throw e;
      await new Promise((done) => setTimeout(done, delay));
      if (!waiting()) throw e;
    }
}

export type Gone = { model: string; at: number };
export const sameConnection = (
  gone: Gone | undefined,
  model: string,
  now: number,
) => gone?.model === model && now - gone.at < 30_000;

// Devices can disappear while ASIO is open. Inputs never come back by themselves.
export function windowsRoute(
  last: Choice | undefined,
  devices: string[],
): Choice {
  if (!last || !devices.includes(last.main))
    return { main: "", phones: "", pair: 0, speaker_cue: false };
  return {
    main: last.main,
    phones: devices.includes(last.phones) ? last.phones : "",
    pair: last.pair,
    speaker_cue: !!last.speaker_cue,
  };
}
