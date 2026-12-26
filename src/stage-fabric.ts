import { music } from "./stage-music";

// One landscape per frame. The booth and the four columns look into the
// same moving surface; no additional animation clocks or audio requests.
const tau = Math.PI * 2;
const width = 1280,
  height = 720;
const cloth = document.createElement("canvas");
cloth.width = width;
cloth.height = height;
const c = cloth.getContext("2d")!;
let last = -1;

function atmosphere(x: number, y: number, r: number, colour: string) {
  const glow = c.createRadialGradient(x, y, 0, x, y, r);
  glow.addColorStop(0, colour);
  glow.addColorStop(1, "transparent");
  c.fillStyle = glow;
  c.fillRect(x - r, y - r, r * 2, r * 2);
}

// Folds are painted sequentially. Reuse the same cross-section buffers.
const cols = 128,
  rows = 33;
const upper = new Float32Array(cols + 1),
  lower = new Float32Array(cols + 1);
const axis = new Float32Array(cols + 1),
  twist = new Float32Array(cols + 1),
  radius = new Float32Array(cols + 1);

// Each thread follows a helical cross-section. Its normal selects a strip
// of the environment map, so highlights run along folds as they turn.
function fold(beat: number, layer: number, spread: number, turn: number) {
  const t = (beat * tau) / 64;
  const phase = layer * 2.14 + t * 0.68;
  const rise = 0.22 * Math.sin(t * 0.5) + 0.28 * Math.sin(phase);
  const centre = 640 + 150 * Math.sin(t * 0.71 + layer * 0.43);
  const span = (layer === 0 ? 180 : 133) * spread;
  const hot = layer === 1;
  const quiet = music.calm;
  const accent = Math.min(1, 2 * (1 - (music.decks[music.lead]?.weight ?? 1)));
  const focus = music.tension ** 2;
  const lift = music.release;
  const light = 0.4 + 0.43 * music.field;
  const strength =
    (hot ? 0.15 + 0.85 * accent : layer === 2 ? 0.64 : 1) * (1 - 0.56 * quiet);
  for (let j = 0; j <= cols; j++) {
    const x = j / cols;
    const a = (x * width - centre) / width;
    const k = 29 * x;
    const lo = Math.floor(k);
    const f =
      music.spectrum[lo] * (1 - k + lo) +
      music.spectrum[Math.min(29, lo + 1)] * (k - lo);
    axis[j] =
      360 +
      rise * a * height * (1 - focus) +
      spread *
        (118 * Math.sin(a * 6.8 + t + phase) +
          49 * Math.sin(a * 10.3 - t * 0.78 + phase) * Math.sin(a * 4.6)) +
      36 * Math.sin(t * 1.7 + phase) * music.bass +
      lift * (hot ? -1 : 1) * 125 * Math.cos(a * 4);
    twist[j] =
      a * (5.3 + turn) +
      Math.sin(a * 5.1 - t * 0.62 + phase) * 1.6 +
      phase +
      t * 0.44;
    radius[j] =
      span *
      (0.65 +
        0.32 * Math.cos(a * 6.3 + phase - t) +
        0.12 * f +
        0.045 * music.pulse);
  }
  const gradient = c.createLinearGradient(0, 0, width, 0);
  const glint = 0.5 + 0.28 * Math.sin(phase + t * 0.66) * (1 - focus);
  const spots = hot
    ? [
        "#180d33",
        "#94305c",
        "#ff774c",
        "#fff3c4",
        "#ff8a60",
        "#a32859",
        "#210d36",
      ]
    : [
        "#080f32",
        "#6551e5",
        "#578aff",
        "#cefffa",
        "#14cfc7",
        "#3046ba",
        "#170e43",
      ];
  for (const [i, stop] of [
    0,
    glint * 0.53,
    glint * 0.84,
    glint,
    glint + (1 - glint) * 0.23,
    glint + (1 - glint) * 0.58,
    1,
  ].entries())
    gradient.addColorStop(stop, spots[i]);
  c.fillStyle = gradient;
  c.lineJoin = "round";
  const step = width / cols;
  c.save();
  c.translate(640, 360);
  c.rotate(-0.54 * focus + lift * 0.72 + 0.21 * Math.sin(t * 0.73 + 1));
  const scale = 1.12 + focus * 0.25 + lift * 0.75;
  c.scale(scale, scale);
  c.translate(-640, -360);
  for (let i = 0; i <= rows; i++) {
    const u = i / rows,
      v = u * 2 - 1;
    const row = i % 2 ? upper : lower,
      prev = i % 2 ? lower : upper;
    for (let j = 0; j <= cols; j++) {
      const a = twist[j];
      row[j] =
        axis[j] +
        radius[j] *
          (v * Math.cos(a + v * 0.88) +
            0.32 * Math.sin(v * 3.4 + a * 1.14) +
            0.045 * Math.sin(v * 13 + a * 1.7));
    }
    if (!i) continue;
    c.beginPath();
    for (let j = 0; j <= cols; j++) c.lineTo(j * step, row[j]);
    for (let j = cols; j >= 0; j--) c.lineTo(j * step, prev[j]);
    c.closePath();
    const shine = 0.5 + 0.5 * Math.cos(v * 6 + t + layer);
    c.globalAlpha = (0.52 + 0.44 * shine) * strength;
    c.fillStyle = gradient;
    c.fill();
    c.fillStyle = "#030319";
    c.globalAlpha = 0.5 * (1 - shine) * strength;
    c.fill();
    c.beginPath();
    for (let j = 0; j <= cols; j++) c.lineTo(j * step, row[j]);
    const edge = i === rows || i === 1;
    c.strokeStyle = gradient;
    c.lineWidth = edge ? 1.8 : i % 7 === 0 ? 1.6 : 0.85;
    c.globalAlpha = Math.min(
      1,
      (edge ? 0.98 : 0.39 + light * shine) * strength,
    );
    c.stroke();
  }
  c.restore();
}

// At the drop the material rolls into an iris. The three surfaces have
// different winding numbers, so the highlights open at different speeds.
function iris(t: number, amount: number) {
  c.save();
  c.translate(640, 360);
  const size = 1 + music.release * 0.54 + 0.09 * music.pulse;
  c.scale(size, size);
  for (let n = 0; n < 3; n++) {
    const spin = t * 0.77 + (n * tau) / 3;
    c.save();
    c.rotate(spin);
    const light = c.createLinearGradient(-270, -150, 290, 170);
    const stops =
      n === 1
        ? ["#4a1348", "#df4267", "#ff9563", "#fff1cd", "#e04742", "#450e38"]
        : ["#131454", "#4531cc", "#427af2", "#cafffb", "#17cab9", "#252686"];
    stops.forEach((col, i) => light.addColorStop(i / 5, col));
    c.fillStyle = light;
    c.strokeStyle = light;
    for (let j = 0; j < 28; j++) {
      const u = j / 28;

      const arc = (a: number, v: number) => {
        const phi = -1.8 + v * 0.44 + a * 4.2;
        const r =
          112 +
          78 * a +
          v * (98 + 62 * Math.sin(a * 7 + t)) +
          38 * Math.sin(3 * phi + t * 1.7 + n) +
          20 * music.bass * Math.cos(5 * phi + 0.6 * n);
        c.lineTo(r * Math.cos(phi) * 1.14, r * Math.sin(phi));
      };
      c.beginPath();
      for (let i = 0; i <= 64; i++) arc(i / 64, u);
      for (let i = 64; i >= 0; i--) arc(i / 64, (j + 1) / 28);
      c.closePath();
      c.globalAlpha = amount * (0.35 + 0.6 * Math.sin(u * Math.PI));
      c.fill();
      c.globalAlpha = amount * (0.22 + 0.6 * u);
      c.lineWidth = j === 27 ? 3 : 1;
      c.stroke();
    }
    c.restore();
  }
  c.restore();
}

function render() {
  const beat = music.showBeat ?? 0,
    t = (beat * tau) / 64;
  c.fillStyle = "#050515";
  c.fillRect(0, 0, width, height);
  atmosphere(340 + 155 * Math.sin(t), 278, 540, "#30207c95");
  atmosphere(984, 460 + 140 * Math.cos(t), 450, "#17478574");
  const open =
    1 - 0.82 * music.tension ** 2 + 0.33 * music.release - 0.16 * music.calm;
  const turn = 1.7 * Math.sin(t * 0.41) + 0.7 * music.mid;
  fold(beat, 2, open * 0.77, turn);
  fold(beat, 1, open * (0.65 + 0.43 * music.energy), turn);
  fold(beat, 0, open * (0.85 + 0.21 * music.bass), turn);
  const age = music.sinceDrop;
  const burst = Number.isFinite(age)
    ? Math.min(1, age * 2, Math.max(0, (16 - age) / 5))
    : 0;
  const phrase = Math.sin((Math.PI * (beat % 128)) / 128);
  const overlap = Math.min(1, 2 * (1 - (music.decks[music.lead]?.weight ?? 1)));
  const bloom = Math.max(
    burst,
    Math.max(0, Math.min(1, (phrase - 0.85) * 7)) *
      overlap *
      (1 - music.tension) *
      (1 - music.calm),
  );
  if (bloom > 0) {
    c.globalAlpha = bloom * 0.75;
    c.fillStyle = "#040416";
    c.fillRect(0, 0, width, height);
    c.globalAlpha = 1;
    iris(t, bloom);
  }
  c.globalCompositeOperation = "screen";
  if (music.tension > 0) {
    c.globalAlpha = music.tension ** 2;
    atmosphere(640, 360, 136, "#ff9963d0");
    atmosphere(640, 360, 40, "#fff3dffe");
    c.globalAlpha = 1;
  }
  atmosphere(
    640 + 180 * Math.sin(t * 0.63),
    360,
    260 + 90 * music.release,
    "#7460ca52",
  );
  for (let i = 1; i <= 220; i++) {
    const x =
      width * ((i * 0.61803398875 + beat * (0.0006 + 0.0003 * (i % 4))) % 1);
    const y = 360 + 315 * Math.sin(i * 179.1) + 36 * Math.cos(t + i);
    const size = 1 + (i % 11 === 0 ? 2 : 0);
    c.fillStyle = i % 4 ? "#bcd9ff" : "#ffbfa7";
    c.globalAlpha =
      (0.18 + 0.45 * music.high) * (0.65 + 0.35 * Math.sin(i + t));
    c.fillRect(x, y, size, size);
  }
  c.globalAlpha = 1;
  c.globalCompositeOperation = "source-over";
  const shade = c.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, "#020411ae");
  shade.addColorStop(0.35, "#03031100");
  shade.addColorStop(0.68, "#04031200");
  shade.addColorStop(1, "#02030cce");
  c.fillStyle = shade;
  c.fillRect(0, 0, width, height);
  c.fillStyle = "#030517";
  c.globalAlpha = Math.max(0, 0.65 - music.brightness * 0.2 - music.field * 2);
  c.fillRect(0, 0, width, height);
  c.globalAlpha = 1;
}
export function fabric(
  ctx: CanvasRenderingContext2D,
  t: number,
  w: number,
  h: number,
  style: "pillar" | "front" | "simple" | "mirror",
  variant: number,
) {
  if (t !== last) {
    render();
    last = t;
  }
  if (style === "pillar") {
    // The four TVs are separated around the room. Turn the long sweep
    // upright on each one, and shift the sampled band across the fold.
    const sw = variant === 1 || variant === 2 ? width * 0.76 : width;
    const sh = (sw * w) / h;
    const y =
      (height - sh) *
      (0.5 +
        0.36 * Math.sin((variant * tau) / 4 + (music.showBeat * tau) / 64));
    ctx.save();
    if (variant % 2) {
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
    }
    ctx.translate(w, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(cloth, (width - sw) / 2, y, sw, sh, 0, 0, h, w);
    ctx.restore();
  } else if (style === "front") {
    const sh = (width * h) / w;
    ctx.drawImage(cloth, 0, (height - sh) / 2, width, sh, 0, 0, w, h);
  } else if (style === "mirror") {
    const sw = (height * w) / h;
    ctx.drawImage(cloth, (width - sw) / 2, 0, sw, height, 0, 0, w, h);
  } else ctx.drawImage(cloth, 0, 0, w, h);
}
