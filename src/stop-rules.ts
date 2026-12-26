// What an audio change or a new room has to finish first, and how Selecta asks. The desk
// decides: its refusal starts with one of these sentences. No runtime imports,
// so Tests/stop-rules.test.mjs runs this in Node.
export type Need = "recording" | "review" | "inputs";
const refusals: [string, Need][] = [
  ["Finish your recording first", "recording"],
  ["Go back to the decks first", "review"],
  ["Turn off your microphone and line inputs first", "inputs"],
];
export const needOf = (e: unknown) =>
  refusals.find(([text]) => String(e).includes(text))?.[1];

// Agents may answer for the decks. Only Full may finish a recording the DJ
// started, and live inputs stay with the DJ.
export const agentGo = (need: Need | "decks") =>
  need === "inputs"
    ? undefined
    : (need === "recording" ? "host." : "") + "stop-decks.go";

// `task` completes "Go back to the decks to …", such as "connect an input".
export function question(need: Need, task: string) {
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
  return {
    title: "Turn off your live inputs to " + task + "?",
    why: [
      "Your microphone or a line input is on. It goes silent and stays off until you turn it back on.",
    ],
    keep: "Keep them on",
    go: "Turn off and continue",
  };
}
