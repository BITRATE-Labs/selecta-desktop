/// <reference types="vite/client" />
import vertex from "./chrome.vert?raw";
import fragment from "./chrome.frag?raw";
import { bars } from "./logo-bars";
import type { Layout } from "./stage-layout";
import type { Music } from "./stage-music";

/** What a wall-clock second does to the mark. Everything in it eases. */
const mark = { t: NaN, clock: 0, bass: 0, loud: 0 };
/** How far it has melted, 0 to 1. More than half the time it is whole. */
export const melts = (clock: number, loud: number) =>
  loud * Math.max(0, Math.sin(clock * 0.42)) ** 2;
const lighter = (colour: string, by: number) =>
  "rgb(" +
  [1, 3, 5].map((i) => {
    const v = parseInt(colour.slice(i, i + 2), 16);
    return Math.round(v + (255 - v) * by);
  }) +
  ")";
/** Selecta's four bars, small in a corner of the finished picture, always. */
export function cornerMark(
  ctx: CanvasRenderingContext2D,
  layout: Pick<Layout, "w" | "h" | "zones">,
  t: number,
  music: Pick<Music, "playing" | "energy" | "bass">,
) {
  const sec = Math.min(0.1, Math.max(0, (t - mark.t) / 1000 || 0)),
    to = music.playing ? music : { energy: 0, bass: 0 };
  mark.t = t;
  mark.loud += (to.energy - mark.loud) * (1 - Math.exp(-sec / 1.5));
  mark.bass += (to.bass - mark.bass) * (1 - Math.exp(-sec / 0.3));
  mark.clock += sec * (0.6 + mark.loud);
  const { clock, bass } = mark,
    soft = melts(clock, Math.min(1, mark.loud * 1.6));
  // Orbit's frame is packed for many screens: there it is on the front one.
  const front = layout.zones.find((z) => z.id === "tv-front"),
    { x, y, w, h, lw, lh, rotate, flip } = front ?? {
      ...{ x: 0, y: 0, w: layout.w, h: layout.h, rotate: 0, flip: "" },
      ...{ lw: layout.w, lh: layout.h },
    };
  const size = 0.05 * Math.max(lh, (lw * 9) / 16),
    unit = size / 24;
  ctx.save();
  ctx.setTransform(ctx.canvas.width / layout.w, 0, 0, 1, 0, 0);
  ctx.scale(1, ctx.canvas.height / layout.h);
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate((rotate * Math.PI) / 180);
  ctx.scale(flip.includes("h") ? -1 : 1, flip.includes("v") ? -1 : 1);
  ctx.translate(lw / 2 - size * 2.05, lh / 2 - size * 1.75);
  ctx.scale(unit, unit);
  ctx.transform(1, 0, -Math.tan((16 * Math.PI) / 180), 1, 3.8, 0);
  ctx.globalAlpha = 0.94;
  ctx.shadowColor = "#000000b0";
  ctx.shadowBlur = size * 0.16 * (ctx.canvas.width / layout.w);
  ctx.lineJoin = "round";
  ctx.lineWidth = 1.7;
  // A light passes over it now and then, along the slant.
  const at = ((clock * 0.09) % 1) * 90 - 25;
  bars.forEach(([left, tall, colour], i) => {
    const top = 12 - tall / 2 + 0.85,
      end = 12 + tall / 2 - 0.85,
      drip = soft * (2.2 + 1.6 * Math.sin(clock * 0.9 + i * 2.1));
    // The lower it is, the more it ripples. The top stays where it is.
    const edge = (side: number, k: number): [number, number] => [
      left +
        2 +
        side * 1.15 * (1 + 0.16 * soft * Math.sin(k * 7 - clock * 2.2 + i)) +
        soft * 0.75 * k * Math.sin(k * 5 - clock * 1.7 + i * 1.3),
      top + (end - top) * k,
    ];
    const steps = [0, 0.2, 0.4, 0.6, 0.8, 1];
    ctx.beginPath();
    for (const k of steps) ctx.lineTo(...edge(-1, k));
    const [a, low] = edge(-1, 1),
      [b] = edge(1, 1);
    ctx.bezierCurveTo(
      ...([a + 0.3, low + drip, b - 0.3, low + drip, b, low] as const),
    );
    for (const k of steps.reverse()) ctx.lineTo(...edge(1, k));
    ctx.closePath();
    const light = ctx.createLinearGradient(at - 9, 0, at + 9, 7);
    light.addColorStop(0, colour);
    light.addColorStop(0.5, lighter(colour, 0.35 + 0.35 * bass));
    light.addColorStop(1, colour);
    ctx.fillStyle = ctx.strokeStyle = light;
    ctx.stroke();
    ctx.shadowColor = "transparent";
    ctx.fill();
    ctx.shadowColor = "#000000b0";
  });
  ctx.restore();
}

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
