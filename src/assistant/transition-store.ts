import { localStorage } from "../window-storage.ts";
import { Guidance, requireThat } from "./input.ts";
import { readShape, type Shape } from "./transition.ts";

// Plans the DJ made ahead of time, by track ID. They hold bars, never times on
// a deck, so they still fit after a grid or a tempo changed.
export type Saved = Shape & { name: string };
const most = 60;
const key = (member: string) => "selecta-transitions-v1:" + member;
const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

function readSaved(value: unknown): Saved[] {
  try {
    const shape = readShape(value as Shape, (track) => {
      requireThat(typeof track === "string" && track);
      return track;
    });
    return shape.name ? [{ ...shape, name: shape.name }] : [];
  } catch {
    return [];
  }
}
/** Newest first. Damaged entries are left out. */
export function savedPlans(member: string): Saved[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key(member)) ?? "[]");
    return Array.isArray(rows) ? rows.flatMap(readSaved).slice(0, most) : [];
  } catch {
    return [];
  }
}
function store(member: string, rows: Saved[]) {
  try {
    localStorage.setItem(key(member), JSON.stringify(rows));
  } catch {
    throw new Guidance("Storage is full. The plan was not saved.");
  }
}
export const findPlan = (member: string, name: string) =>
  savedPlans(member).find((p) => sameName(p.name, name));
export function savePlan(member: string, plan: Saved) {
  const rows = savedPlans(member).filter((p) => !sameName(p.name, plan.name));
  requireThat(
    rows.length < most,
    `There is room for ${most} saved plans. Remove one first.`,
  );
  store(member, [plan, ...rows]);
}
export function removePlan(member: string, name: string) {
  store(
    member,
    savedPlans(member).filter((p) => !sameName(p.name, name)),
  );
}
