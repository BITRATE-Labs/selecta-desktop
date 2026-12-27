// Words for the visuals in the title bar. The rules are in
// src-tauri/src/desk/visuals_status.rs.
export type VisualsStatus = {
  state: "off" | "ready" | "in-obs" | "on-air" | "not-showing";
  /** Which fault, with "not-showing". */
  kind?: string;
  serious: boolean;
  /** Empty when the state says it all. */
  text: string;
  do?: string;
};
export const visualsWord = {
  off: "",
  ready: "Ready",
  "in-obs": "In OBS",
  "on-air": "On air",
  "not-showing": "Not showing",
} satisfies Record<VisualsStatus["state"], string>;

/** These may be on purpose, so the DJ can put them aside until they change. */
export const canDismiss = (s?: VisualsStatus) =>
  s?.state === "not-showing" && (s.kind === "hidden" || s.kind === "lost");
export const withoutDismissed = (
  s: VisualsStatus | undefined,
  dismissed?: string,
): VisualsStatus | undefined =>
  s && canDismiss(s) && s.kind === dismissed
    ? { ...s, state: "ready", serious: false, do: undefined }
    : s;

/** Open is all that is known: a hidden or frozen page is open too. */
export const pagesOpen = (n = 0) =>
  n + (n === 1 ? " page" : " pages") + " open";

const sentence = (s?: string) => (!s || /[.!?]$/.test(s) ? s : s + ".");
export const visualsReason = (s: VisualsStatus) =>
  [s.text, s.do].map(sentence).filter(Boolean).join(" ");
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
/** The button's name and hint. */
export const visualsName = (s?: VisualsStatus) =>
  !s || s.state === "off"
    ? "Visuals"
    : `Visuals, ${lower(visualsWord[s.state])}. ${visualsReason(s)}`.trim();
/** Read out only when the visuals stop or start showing. */
export const visualsNews = (
  was: VisualsStatus["state"] | undefined,
  s?: VisualsStatus,
) => {
  const bad = s?.state === "not-showing";
  if (!s || bad === (was === "not-showing")) return undefined;
  return bad
    ? visualsName(s)
    : `Visuals, ${lower(visualsWord[s.state]) || "off"}.`;
};
export const sameStatus = (a: VisualsStatus, b: VisualsStatus) =>
  (["state", "kind", "serious", "text", "do"] as const).every(
    (k) => a[k] === b[k],
  );
