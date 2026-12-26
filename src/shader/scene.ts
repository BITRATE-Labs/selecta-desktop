import type { Place } from "./body";
import type { Feed, Signal } from "./signals";

/** One scene is one file in src/shader/scenes. docs/Shaders.md explains. */
export type Scene = {
  /** Shown in the scene menu. */
  name: string;
  /** Only shown when someone picks it: never by the Director or Auto. */
  byHand?: true;
  /** Shared GLSL for the functions below. */
  common?: string;
  /**
   * `vec3 warp(vec2 uv, vec2 p)`: the last picture, moved and faded. Runs 60
   * times a second whatever the frame rate is. Default: fade to black.
   */
  warp?: string;
  /**
   * `vec4 draw(vec2 uv, vec2 p)`: new light over the warped picture. The
   * result is rgb + old * (1 - a), so a = 0 adds and a = 1 covers.
   */
  draw: string;
  /**
   * `vec3 show(vec2 uv, vec2 p)`: what the audience sees. It does not feed
   * back. Default: the picture plus bloom.
   */
  show?: string;
  /**
   * `vec4 sim(vec2 uv, vec2 p)`: an optional second buffer for simulations
   * that keep state. Read it with simAt(uv). Runs before warp.
   */
  sim?: string;
  /** Size of the sim buffer. Default 256 x 144. */
  simSize?: [number, number];
  /** Bloom strength for the default show. */
  bloom?: number;
  /** It starts from the picture it takes over from, and works on that. */
  steeps?: true;
  /**
   * Runs once per picture, for anything easier in code: return up to 16
   * numbers for `own[]`. `mem` is kept between calls.
   */
  each?: (feed: Feed, mem: Record<string, number>) => number[];
  /**
   * The round thing in the picture, from what `each` returned: x, y, radius.
   * Changes of scene fly into it, or grow out of it.
   */
  focus?: (own: number[], aspect: number) => [number, number, number];
  /** Where this scene wants the logo, if it is a scene about the logo. */
  place?: (s: Signal) => Place;
};
