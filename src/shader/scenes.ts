import type { Scene } from "./scene";

// Every file in scenes/ is a scene. Its file name is its id in layouts.
export const scenes: Record<string, Scene> = Object.fromEntries(
  Object.entries(
    import.meta.glob<Scene>("./scenes/*.ts", {
      eager: true,
      import: "default",
    }),
  ).map(([path, scene]) => [/([^/]+)\.ts$/.exec(path)![1], scene]),
);
/** The ones the Director may choose. One is left at least. */
export function enabled(uses: Record<string, boolean> = {}) {
  const all = Object.keys(scenes);
  const ids = all.filter((id) => uses[id] !== false);
  return ids.length ? ids : all;
}
