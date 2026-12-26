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
/** The ones the Director and Auto may choose. */
export const rotation = Object.keys(scenes).filter((id) => !scenes[id].byHand);
