// The model may propose data. Only these validators and the desk choose operations.
export type Args = Record<string, unknown>;
export class Guidance extends Error {}
export function requireThat(
  ok: unknown,
  message = "Check the tool arguments.",
): asserts ok {
  if (!ok) throw new Guidance(message);
}
export function object(value: unknown): Args {
  requireThat(value && typeof value === "object" && !Array.isArray(value));
  return value as Args;
}
export function only(args: Args, keys: string) {
  const allowed = keys.split(" ");
  requireThat(
    Object.keys(args).every((k) => allowed.includes(k)),
    "Use only the documented fields.",
  );
}
export function word(value: unknown, limit = 160) {
  requireThat(
    typeof value === "string" &&
      value.trim() &&
      value.length <= limit &&
      !/\p{Cc}/u.test(value),
    "Supply a short, nonempty name.",
  );
  return value.trim();
}
export function numberIn(value: unknown, min: number, max: number) {
  requireThat(
    typeof value === "number" &&
      Number.isFinite(value) &&
      value >= min &&
      value <= max,
    `Choose a number between ${min} and ${max}.`,
  );
  return value;
}
export function count(value: unknown, min: number, max: number) {
  const result = numberIn(value, min, max);
  requireThat(Number.isInteger(result), "Choose a whole number.");
  return result;
}
export function items(value: unknown, max = 100) {
  requireThat(
    Array.isArray(value) && value.length && value.length <= max,
    `Choose between 1 and ${max} items.`,
  );
  return value as unknown[];
}
export function oneOf<T extends string>(
  value: unknown,
  options: readonly T[],
): T {
  requireThat(
    typeof value === "string" && (options as readonly string[]).includes(value),
    "Choose one of " + options.join(", ") + ".",
  );
  return value as T;
}
// Outgoing text is always an explicit projection. Never serialize a catalog row.
export function label(value: string | undefined, limit = 100) {
  return (
    value
      ?.replace(
        /(?:https?:\/\/|selecta:\/\/|[a-z]:[\\/]|\\\\|\/(?:Users|home|mnt)\/)\S+/gi,
        "[hidden]",
      )
      .replace(/\p{Cc}/gu, " ")
      .slice(0, limit)
      .trim() || ""
  );
}
export const hz = 48000;
export const seconds = (frame: number) =>
  Math.round((frame * 10000) / hz) / 10000;
export const frames = (time: unknown) =>
  Math.round(numberIn(time, 0, 86400) * hz);
export const normalize = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim();
