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
  const program = gl.createProgram()!;
  for (const [type, src] of [
    [
      gl.VERTEX_SHADER,
      `#version 300 es
 out vec2 uv;
 void main(){
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 uv=vec2(p.x,1.-p.y);
 gl_Position=vec4(p*2.-1.,0.,1.);
 }`,
    ],
    [
      gl.FRAGMENT_SHADER,
      `#version 300 es
 precision mediump float;
 uniform sampler2D video;
 uniform bool flip;
 in vec2 uv;
 out vec4 color;
 void main(){
 float a=dot(texture(video,uv).rgb,vec3(.2126,.7152,.0722));
 color=vec4(flip?1.-a:a);
 }`,
    ],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);
  const flip = gl.getUniformLocation(program, "flip");
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return (v: HTMLVideoElement, invert: boolean) => {
    if (canvas.width !== v.videoWidth || canvas.height !== v.videoHeight) {
      canvas.width = v.videoWidth;
      canvas.height = v.videoHeight;
      gl.viewport(0, 0, canvas.width, canvas.height);
    }
    gl.uniform1i(flip, invert ? 1 : 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, v);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return canvas;
  };
}
let draw: ReturnType<typeof createMatte> | null;
export function videoMatte(
  v: HTMLVideoElement | string | undefined,
  invert: boolean,
) {
  if (!v || typeof v === "string" || v.readyState < 2 || !v.videoWidth) return;
  if (draw === undefined) draw = createMatte() ?? null;
  return draw?.(v, invert);
}
