/// <reference types="vite/client" />
import vertex from "./chrome.vert?raw";
import fragment from "./chrome.frag?raw";
export { cornerMark } from "./stage-mark";

// Port of the live VJ chrome pass. Only the scene below the logo is reflected.
export function chromeRenderer(vertices: ArrayBuffer, art: HTMLImageElement) {
  if (
    !vertices.byteLength ||
    vertices.byteLength % 96 ||
    vertices.byteLength > 4000000
  )
    throw Error("Invalid chrome logo mesh");
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 240;
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: true });
  if (!gl) throw Error("Chrome logo needs WebGL 2");
  const program = gl.createProgram()!;
  for (const [type, code] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw Error(gl.getShaderInfoLog(shader) ?? "Logo shader failed");
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw Error(gl.getProgramInfoLog(program) ?? "Logo program failed");
  gl.useProgram(program);
  gl.enable(gl.DEPTH_TEST);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  for (const [name, size, offset] of [
    ["position", 3, 0],
    ["normal", 3, 12],
    ["uv", 2, 24],
  ] as const) {
    const index = gl.getAttribLocation(program, "in_" + name);
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, 32, offset);
  }
  const loc = (name: string) => gl.getUniformLocation(program, "u_" + name);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  for (const unit of [0, 1]) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_WRAP_S,
      unit ? gl.REPEAT : gl.CLAMP_TO_EDGE,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (!unit)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, art);
    gl.uniform1i(loc(unit ? "environment" : "art"), unit);
  }
  gl.uniform3f(loc("eye"), 0, 0, 4);
  for (const [key, v] of Object.entries({
    roughness: 0.18,
    env_rotation: 0,
    exposure: 1,
    studio: 0.25,
    front_fill: 0.35,
  }))
    gl.uniform1f(loc(key), v);
  gl.uniformMatrix4fv(loc("view_projection"), false, [
    2 / ((0.95 * 640) / 240),
    0,
    0,
    0,
    0,
    2 / 0.95,
    0,
    0,
    0,
    0,
    -2 / 9.9,
    0,
    0,
    0,
    -2.1 / 9.9,
    1,
  ]);
  const model = loc("model"),
    normal = loc("normal");
  let last = 0,
    angle = 0,
    speed = 0.35;
  return (background: HTMLCanvasElement, t: number, level: number) => {
    const dt = last ? Math.min(0.1, Math.max(0, (t - last) / 1000)) : 0;
    last = t;
    speed += (0.35 + 1.6 * level - speed) * (1 - Math.exp(-dt / 0.65));
    angle = (angle + speed * dt) % (2 * Math.PI);
    const c = Math.cos(angle),
      s = Math.sin(angle);
    gl.uniformMatrix4fv(model, false, [
      c,
      0,
      -s,
      0,
      0,
      1,
      0,
      0,
      s,
      0,
      c,
      0,
      0,
      0,
      0,
      1,
    ]);
    gl.uniformMatrix3fv(normal, false, [c, 0, -s, 0, 1, 0, s, 0, c]);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      background,
    );
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, vertices.byteLength / 32);
    return canvas;
  };
}
let pending: Promise<ReturnType<typeof chromeRenderer>> | undefined;
export function loadChrome() {
  return (pending ??= Promise.all([
    fetch("chrome-logo.bin").then((r) => {
      if (!r.ok) throw Error("Missing chrome logo mesh");
      return r.arrayBuffer();
    }),
    (async () => {
      const art = new Image();
      art.src = "image/chrome-logo.png";
      await art.decode();
      return art;
    })(),
  ])
    .then(([mesh, art]) => chromeRenderer(mesh, art))
    .catch((e) => {
      pending = undefined;
      throw e;
    }));
}
