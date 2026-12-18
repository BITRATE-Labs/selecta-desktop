// Deliberately separate from the live waveform worker. This is a bounded
// synthetic shader workload for the motion lab, never shown on the desktop.
export {};
const canvas = new OffscreenCanvas(2048, 1024);
const gl = canvas.getContext("webgl2");
if (!gl) throw Error("WebGL 2 unavailable on this test device");
function shader(
  graphics: WebGL2RenderingContext,
  type: number,
  source: string,
) {
  const program = graphics.createShader(type)!;
  graphics.shaderSource(program, source);
  graphics.compileShader(program);
  if (!graphics.getShaderParameter(program, graphics.COMPILE_STATUS))
    throw Error("Could not compile workload shader");
  return program;
}
const program = gl.createProgram()!;
gl.attachShader(
  program,
  shader(
    gl,
    gl.VERTEX_SHADER,
    `#version 300 es
void main(){
  float x = gl_VertexID==1?3.0:-1.0;
  float y = gl_VertexID==2?3.0:-1.0;
  gl_Position=vec4(x,y,0.,1.);
}`,
  ),
);
gl.attachShader(
  program,
  shader(
    gl,
    gl.FRAGMENT_SHADER,
    `#version 300 es
precision highp float;
uniform float frame;
out vec4 fragment;
void main(){
 vec2 p = gl_FragCoord.xy/1024.0;
 for(int i=0;i<12;i++) p=sin(vec2(2.5,2.7)*p.yx + p*0.3 + (frame+float(i))*0.002);
 fragment=vec4(p*0.5+0.5,0.5,1.);
}`,
  ),
);
gl.linkProgram(program);
if (!gl.getProgramParameter(program, gl.LINK_STATUS))
  throw Error("Could not link workload");
gl.useProgram(program);
const frame = gl.getUniformLocation(program, "frame");
const debug = gl.getExtension("WEBGL_debug_renderer_info");
const software = debug
  ? /swiftshader|software|llvmpipe|basic render/i.test(
      String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)),
    )
  : null;
let draws = 0,
  closed = false;
const start = performance.now();
const tick = () => {
  if (!gl || gl.isContextLost())
    throw Error("WebGL context lost during pressure test");
  gl.uniform1f(frame, draws);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  // Bound the outstanding queue. Only this test worker waits on the GPU.
  gl.finish();
  draws++;
  if (draws === 1) self.postMessage({ ready: true });
  if (closed || performance.now() - start > 45000) {
    self.postMessage({
      draws,
      software,
      width: canvas.width,
      height: canvas.height,
      ms: performance.now() - start,
    });
    return;
  }
  setTimeout(
    tick,
    Math.max(2, (draws * 1000) / 90 - (performance.now() - start)),
  );
};
self.onmessage = () => {
  closed = true;
};
tick();
