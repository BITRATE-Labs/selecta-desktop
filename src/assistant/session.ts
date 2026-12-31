import { useSyncExternalStore } from "react";
import { validFindings } from "./findings";
import type { Status } from "../selecta-account";
import { send } from "../api";
import { developmentBuild } from "../flags";
import { localStorage } from "../window-storage";
import { check, type Exchange, type Request, type Response } from "./turn";

type Session = { member: string; scopes: string[] };
let session: Session | undefined;
/** Invited, but this sign-in doesn't allow Ask yet. */
let offer: string | undefined;
/** A development build has a way to Ask in every state. Ask is by invitation,
 * so a release shows it only to those who have it. */
let signIn = false;
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function chatMember(info?: Status, scopes = info?.scopes) {
  return (
    (info?.configured &&
      !info.lab &&
      !info.revoked &&
      scopes?.includes("agent:chat") &&
      info.member) ||
    undefined
  );
}
export function assistantSession(info?: Status) {
  const member = chatMember(info);
  const every = developmentBuild();
  const offered = member
    ? undefined
    : chatMember(info, every ? ["agent:chat"] : (info?.more ?? []));
  const out = every && info?.configured === false && !info.lab;
  const scopes = info?.scopes ?? [];
  if (
    offer === offered &&
    signIn === out &&
    session?.member === member &&
    (!member || session?.scopes.join() === scopes.join())
  )
    return;
  offer = offered;
  signIn = out;
  session = member ? { member, scopes: [...scopes] } : undefined;
  for (const fn of listeners) fn();
}
/** Settings lists Ask only for a member who has it. */
export const hasAssistant = () => !!session;
export const useAssistantSession = () =>
  useSyncExternalStore(subscribe, () => session);
export const useAssistantOffer = () =>
  useSyncExternalStore(subscribe, () => offer);
export const useAssistantSignIn = () =>
  useSyncExternalStore(subscribe, () => signIn);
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
