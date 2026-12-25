// What has to stop before an action can go on, and how Selecta asks. The desk
// decides: its refusal starts with one of these sentences. No runtime imports,
// so Tests/stop-rules.test.mjs runs this in Node.
import type { Snapshot } from "./api";

export type Need = "decks" | "recording" | "review" | "inputs" | "both";
const refusals: [string, Need][] = [
  ["Stop the decks first", "decks"],
  ["Finish your recording first", "recording"],
  ["Go back to the decks first", "review"],
  ["Turn off your microphone and line inputs first", "inputs"],
];
export const needOf = (e: unknown) =>
  refusals.find(([text]) => String(e).includes(text))?.[1];

type Playing = Pick<Snapshot, "view" | "plan" | "room">;
const boards = (s: Playing) =>
  s.plan ? [s.view.board, s.plan] : [s.view.board];
const shared = (s: Playing) => !!s.room && s.room.role !== "solo";
// Open control lets this DJ move everyone's decks. Only their own stop.
export const ownPlaying = (s: Playing) =>
  s.view.board.decks.flatMap((_, i) =>
    boards(s).some(({ decks: { [i]: d } }) => {
      return d.playing && (!shared(s) || d.owner === s.room!.role);
    })
      ? [i]
      : [],
  );
// The pads belong to the whole room.
export const ownPads = (s: Playing) =>
  !shared(s) && boards(s).some((b) => !!b.sampler?.mask);

// The desk names one thing at a time. Ask about music and live inputs once.
export const whole = (need: Need, s: Playing): Need =>
  need === "inputs" && (ownPlaying(s).length || ownPads(s)) ? "both" : need;

// Agents may stop decks. Only Full may finish a recording the DJ started, and
// live inputs stay with the DJ.
export const agentGo = (need: Need) =>
  need === "inputs" || need === "both"
    ? undefined
    : (need === "recording" ? "host." : "") + "stop-decks.go";

// `task` completes "Stop the decks to …", such as "map your controller".
export function question(
  need: Need,
  task: string,
  s: Playing & Pick<Snapshot, "record" | "recordings">,
) {
  if (need === "recording")
    return {
      title: "Finish the recording you started?",
      why: [
        "It will be saved in Recordings. You can start a new one after you " +
          task +
          ".",
      ],
      keep: "Keep recording",
      go: "Finish and continue",
    };
  if (need === "review")
    return {
      title: "Go back to the decks to " + task + "?",
      why: ["The recording stays saved."],
      keep: "Stay in review",
      go: "Back to decks and continue",
    };
  if (need === "inputs")
    return {
      title: "Turn off your live inputs to " + task + "?",
      why: [
        "Your microphone or a line input is on. It goes silent and stays off until you turn it back on in Audio.",
      ],
      keep: "Keep them on",
      go: "Turn off and continue",
    };
  return {
    title: "Stop the decks to " + task + "?",
    why: [
      (ownPlaying(s).length || ownPads(s) ? "Music is playing. " : "") +
        "Your controller won’t move the mix until you finish. Your tracks stay loaded" +
        (!s.record
          ? "."
          : s.recordings?.automatic
            ? ". Selecta keeps recording your set."
            : " and the recording you started keeps going."),
      ...(need === "both"
        ? [
            "Your microphone or line input also goes silent. It stays off until you turn it back on in Audio.",
          ]
        : []),
      ...(shared(s)
        ? [
            "You stay in the room. Only your decks stop, and everyone hears that.",
          ]
        : []),
    ],
    keep: "Keep playing",
    go: "Stop the decks and continue",
  };
}
