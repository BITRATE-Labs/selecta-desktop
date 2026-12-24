import { send } from "./api";

type Command = {
  route: "ui" | "click" | "visuals" | "scene";
  input: Record<string, unknown>;
};
type VisualHandler = (
  input: Command["input"] | null,
  agentRequest?: number,
) => Promise<unknown>;
let visuals: VisualHandler | undefined;
export function registerVisualActions(handler: VisualHandler) {
  visuals = handler;
  return () => {
    if (visuals === handler) visuals = undefined;
  };
}

// Expose stable controls, never arbitrary DOM queries, page text or evaluation.
function buttons() {
  const root = document.querySelector("dialog:modal") ?? document;
  return Array.from(
    root.querySelectorAll<HTMLButtonElement>("button[data-agent]"),
  ).filter(
    (el) =>
      el.getClientRects().length &&
      !el.closest('[inert],[hidden],[aria-hidden="true"]') &&
      getComputedStyle(el).visibility === "visible",
  );
}
function describe(el: HTMLButtonElement) {
  return {
    selector: el.dataset.agent,
    disabled:
      el.matches(":disabled") || el.getAttribute("aria-disabled") === "true",
    pressed: el.getAttribute("aria-pressed"),
  };
}
export async function appAction(
  { route, input }: Command,
  agentRequest?: number,
) {
  if (route === "scene" || route === "visuals") {
    if (!visuals) throw Error("Visuals unavailable");
    if (route === "scene" && (!input || typeof input !== "object"))
      throw Error("Missing scene command");
    return visuals(route === "visuals" ? null : input, agentRequest);
  }
  if (route === "ui") return { buttons: buttons().map(describe) };
  if (
    route !== "click" ||
    typeof input?.selector !== "string" ||
    !input.selector
  )
    throw Error("Expected a selector from GET /ui");
  const matches = buttons().filter((b) => b.dataset.agent === input.selector);
  if (matches.length !== 1)
    throw Error(matches.length ? "Ambiguous selector" : "Control unavailable");
  const button = matches[0];
  if (describe(button).disabled) throw Error("Control disabled");
  button.click();
  return { clicked: input.selector };
}
let last = 0;
export async function runAgentRequest(id: number) {
  if (id <= last) return;
  last = id;
  try {
    const command = await send<Command>("agent_bridge", { claim: id });
    const result = await appAction(command, id);
    await send("agent_bridge", { finish: id, result });
  } catch (error) {
    await send("agent_bridge", { finish: id, error: String(error) }).catch(
      () => {
        /* stop or expired */
      },
    );
  }
}
