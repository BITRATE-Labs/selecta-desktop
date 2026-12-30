import { useSyncExternalStore } from "react";
import { validFindings } from "./findings";
import type { Status } from "../selecta-account";
import { send } from "../api";
import { localStorage } from "../window-storage";
import { permission, type Permission } from "./permissions";
import { check, type Exchange, type Request, type Response } from "./turn";

type Session = { member: string; scopes: string[] };
let session: Session | undefined;
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function chatMember(info?: Status) {
  return (
    (info?.configured &&
      !info.lab &&
      !info.revoked &&
      info.scopes?.includes("agent:chat") &&
      info.member) ||
    undefined
  );
}
export function assistantSession(info?: Status) {
  const member = chatMember(info);
  const scopes = info?.scopes ?? [];
  if (
    session?.member === member &&
    (!member || session?.scopes.join() === scopes.join())
  )
    return;
  session = member ? { member, scopes: [...scopes] } : undefined;
  for (const fn of listeners) fn();
}
export const useAssistantSession = () =>
  useSyncExternalStore(subscribe, () => session);
export function account(owner: Session, signal: AbortSignal) {
  const valid = () => {
    check(signal);
    if (session !== owner)
      throw new DOMException("Account changed", "AbortError");
  };
  async function ask<T>(op: string, fields: Record<string, unknown> = {}) {
    valid();
    const value = await send<T>("selecta", {
      op,
      member: owner.member,
      ...fields,
    });
    valid();
    return value;
  }
  return {
    valid,
    member: owner.member,
    has: (...scopes: string[]) =>
      scopes.every((scope) => owner.scopes.includes(scope)),
    ask,
    access: async () =>
      (await ask<{ enabled: boolean }>("assistant_access"))?.enabled === true,
    step: async ({ context, clips }: Request) => {
      const result = await ask<Response | { enabled: false }>(
        "assistant_step",
        { context, clips, approved: !!clips.length },
      );
      if (result && "enabled" in result) {
        assistantSession();
        valid();
      }
      if (!result || (!("tool" in result) && !("reply" in result)))
        throw Error("Unavailable");
      return result as Response;
    },
  };
}
export type Account = ReturnType<typeof account>;

const controlKey = (member: string) => "selecta-assistant-control-v1:" + member;
export function controlMode(member: string): Permission {
  try {
    return permission(localStorage.getItem(controlKey(member)));
  } catch {
    return "ask";
  }
}
export function saveControl(owner: Session, mode: Permission) {
  if (owner !== session) return false;
  const name = controlKey(owner.member);
  try {
    if (mode === "ask") localStorage.removeItem(name);
    else localStorage.setItem(name, mode);
    return true;
  } catch {
    // Avoid restoring a previous Auto-allow choice when storage is full.
    try {
      localStorage.removeItem(name);
    } catch {
      /* Storage unavailable. */
    }
    return false;
  }
}

const audioKey = (member: string) => "selecta-assistant-audio-v1:" + member;
export function allowsAudio(member: string) {
  try {
    return localStorage.getItem(audioKey(member)) === "allow";
  } catch {
    return false;
  }
}
export function saveAudio(owner: Session, allowed: boolean) {
  if (owner !== session) return false;
  try {
    if (allowed) localStorage.setItem(audioKey(owner.member), "allow");
    else localStorage.removeItem(audioKey(owner.member));
    return true;
  } catch {
    return false;
  }
}

const key = (member: string) => "selecta-assistant-v1:" + member;
export const retain = (rows: Exchange[]) => rows.slice(-80);
export function previous(member: string): Exchange[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key(member)) ?? "[]");
    if (Array.isArray(rows))
      return retain(
        rows.filter(
          (r) =>
            r &&
            typeof r.question === "string" &&
            typeof r.answer === "string" &&
            Number.isFinite(r.time) &&
            (r.reviews == null || validFindings(r.reviews)) &&
            [r.cards, r.tools, r.actions].every(
              (v) =>
                Array.isArray(v) && v.every((item) => typeof item === "string"),
            ),
        ),
      );
  } catch {
    /* A damaged transcript must not block the desk. */
  }
  return [];
}
export function save(owner: Session, rows: Exchange[]) {
  if (owner !== session) return false;
  try {
    if (!rows.length) localStorage.removeItem(key(owner.member));
    else localStorage.setItem(key(owner.member), JSON.stringify(retain(rows)));
    return true;
  } catch {
    return false;
  }
}
