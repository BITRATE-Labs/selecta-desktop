import { frameKey } from "./stage-frame.ts";
import { videoPass } from "./stage-video-pass.ts";

function waitingForFrame(v: HTMLVideoElement, w: number, h: number) {
  return v.seeking || v.readyState < 2 || !w || !h;
}

// Decode a grayscale video into an alpha matte on the GPU. An ordinary
// opaque WebM has alpha=1 everywhere, even over the black background.
function createMatte() {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
  });
  if (!gl) return;
  const uniforms = videoPass(
    gl,
    `#version 300 es
 precision mediump float;
 uniform sampler2D video;
 uniform bool flip;
 uniform float feather;
 uniform float coverage;
 in vec2 uv;
 out vec4 color;
 void main(){
 float a=dot(textureLod(video,uv,feather).rgb,vec3(.2126,.7152,.0722));
 if(flip) a=1.-a;
 if(coverage!=0.) a=pow(clamp(a,0.,1.),exp2(-coverage*2.));
 color=vec4(a);
 }`,
    ["flip", "feather", "coverage"],
  );
  if (!uniforms) return;
  const { flip, feather, coverage } = uniforms;
  let source: WeakRef<HTMLVideoElement> | undefined;
  let decoded: number | undefined;
  let textureWidth = 0,
    textureHeight = 0;
  let mipmaps = false;
  const fit = (width: number, height: number) => {
    if (canvas.width === width && canvas.height === height) return;
    canvas.width = width;
    canvas.height = height;
    gl.viewport(0, 0, width, height);
  };
  return (
    v: HTMLVideoElement,
    invert: boolean,
    softness: number,
    bias: number,
    maxWidth: number,
    maxHeight: number,
  ) => {
    const same = source?.deref() === v;
    const { videoWidth: w, videoHeight: h } = v;
    if (waitingForFrame(v, w, h)) {
      if (!same) return;
    } else {
      const frame = frameKey(v);
      // Keep the source texture intact. Only shade pixels the monitor can show.
      fit(Math.min(w, maxWidth), Math.min(h, maxHeight));
      if (
        !same ||
        frame !== decoded ||
        textureWidth !== w ||
        textureHeight !== h
      ) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, v);
        textureWidth = w;
        textureHeight = h;
        if (!same) source = new WeakRef(v);
        decoded = frame;
        mipmaps = false;
      }
    }
    // WebGL clears the drawing buffer between paints. Only the texture persists.
    gl.uniform1i(flip, invert ? 1 : 0);
    if (softness > 0 && !mipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D);
      mipmaps = true;
    }
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      softness > 0 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
    );
    gl.uniform1f(feather, softness * 5);
    gl.uniform1f(coverage, bias);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return canvas;
  };
}
let draw: ReturnType<typeof createMatte> | null;
export function videoMatte(
  v: HTMLVideoElement | string | undefined,
  invert: boolean,
  softness = 0,
  bias = 0,
  maxWidth = Infinity,
  maxHeight = Infinity,
) {
  if (!v || typeof v === "string") return;
  if (draw === undefined) draw = createMatte() ?? null;
  return draw?.(v, invert, softness, bias, maxWidth, maxHeight);
}
