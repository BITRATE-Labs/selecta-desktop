// Green screen for the webcam layer: makes the backdrop colour clear on the
// graphics card. Without one the plain picture shows.
import { videoPass } from "./stage-video-pass.ts";

/** The colour part of an RGB value, without its light. */
export function chroma(hex: string): [number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return [
    (-0.169 * r - 0.331 * g + 0.5 * b) / 255,
    (0.5 * r - 0.419 * g - 0.081 * b) / 255,
  ];
}

function createKey() {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { antialias: false, depth: false });
  if (!gl) return;
  const uniforms = videoPass(
    gl,
    `#version 300 es
 precision mediump float;
 uniform sampler2D picture;
 uniform vec2 key;
 uniform float reach;
 in vec2 uv;
 out vec4 color;
 vec2 chroma(vec3 c){
 return vec2(dot(c,vec3(-.169,-.331,.5)),dot(c,vec3(.5,-.419,-.081)));
 }
 void main(){
 vec3 c=texture(picture,uv).rgb;
 float full=max(length(key),.02);
 vec2 k=key/full,d=chroma(c);
 // Shadows and creases in the backdrop keep its hue and lose its strength,
 // so the hue counts more than the distance along it. 1 is the picked colour.
 float along=dot(d,k),across=abs(dot(d,vec2(-k.y,k.x)));
 float edge=(along-across*1.6)/full;
 float cut=mix(.95,.12,reach);
 float a=1.-smoothstep(cut*.55,cut,edge);
 // Light from the backdrop on hair and shoulders.
 float spill=max(0.,along-across*.6);
 d-=k*spill;
 float y=dot(c,vec3(.299,.587,.114));
 vec3 clean=y+vec3(1.402*d.y,-.344*d.x-.714*d.y,1.772*d.x);
 color=vec4(clamp(clean,0.,1.)*a,a);
 }`,
    ["key", "reach"],
  );
  if (!uniforms) return;
  const { key, reach } = uniforms;
  let uploaded: number | undefined;
  return (
    source: HTMLCanvasElement,
    count: number,
    hex: string,
    strength: number,
  ) => {
    if (gl.isContextLost()) return;
    const { width, height } = source;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    if (uploaded !== count) {
      gl.texImage2D(
        ...([gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE] as const),
        source,
      );
      uploaded = count;
    }
    gl.uniform2f(key, ...chroma(hex));
    gl.uniform1f(reach, strength);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return canvas;
  };
}
let draw: ReturnType<typeof createKey> | null;
let missing = false;
/** A green screen was drawn since the last call without a graphics card. */
export function keyMissing() {
  const was = missing;
  missing = false;
  return was;
}
/** Picture number `count` without its backdrop, or nothing if that fails. */
export function keyed(
  source: HTMLCanvasElement,
  count: number,
  hex: string,
  strength: number,
) {
  if (draw === undefined) draw = createKey() ?? null;
  const out = draw?.(source, count, hex, strength);
  missing = !out;
  return out;
}
