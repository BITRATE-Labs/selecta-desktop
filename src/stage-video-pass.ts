/** Green screen and video masks sample one full-screen texture. */
export function videoPass<K extends string>(
  gl: WebGL2RenderingContext,
  fragment: string,
  uniforms: readonly K[],
) {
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
    [gl.FRAGMENT_SHADER, fragment],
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
  const locations = {} as Record<K, WebGLUniformLocation | null>;
  for (const key of uniforms)
    locations[key] = gl.getUniformLocation(program, key);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return locations;
}
