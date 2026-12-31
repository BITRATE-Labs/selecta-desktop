import { useSyncExternalStore } from "react";
import { localStorage } from "../window-storage";
import { permission, type Permission } from "./permissions";

// What Ask may do without asking first, per signed-in member on this device.
// Settings and the chat read one copy, so Off reaches a running request in the
// same click.
export type Choices = { mode: Permission; audio: boolean; saved: boolean };
type Watcher = (next: Choices, last: Choices) => void;

const controlKey = (member: string) => "selecta-assistant-control-v1:" + member;
const audioKey = (member: string) => "selecta-assistant-audio-v1:" + member;
const known = new Map<string, Choices>();
const watchers = new Set<Watcher>();

function read(member: string): Choices {
  try {
    const mode = localStorage.getItem(controlKey(member));
    const audio = localStorage.getItem(audioKey(member));
    // Nothing saved means the default. Anything unreadable asks first.
    return {
      mode: mode == null ? "auto" : permission(mode),
      audio: audio == null || audio === "allow",
      saved: true,
    };
  } catch {
    return { mode: "ask", audio: false, saved: false };
  }
}
export function choices(member: string) {
  let value = known.get(member);
  if (!value) known.set(member, (value = read(member)));
  return value;
}
export function choose(
  member: string,
  change: Partial<Pick<Choices, "mode" | "audio">>,
) {
  const last = choices(member);
  const next = { ...last, ...change, saved: true };
  try {
    // Write "ask" too. An empty slot would turn into the default.
    localStorage.setItem(controlKey(member), next.mode);
    localStorage.setItem(audioKey(member), next.audio ? "allow" : "ask");
  } catch {
    next.saved = false;
  }
  known.set(member, next);
  for (const fn of [...watchers]) fn(next, last);
}
export function watchChoices(fn: Watcher) {
  watchers.add(fn);
  return () => void watchers.delete(fn);
}
export const useChoices = (member: string) =>
  useSyncExternalStore(watchChoices, () => choices(member));
