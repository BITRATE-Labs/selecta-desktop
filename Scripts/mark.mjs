import { writeFileSync } from "node:fs";

// One drawing for the title bar, browser tab and Windows taskbar.
const bars = ["2855cf", "995fff", "e28bff", "538bff"].map((color, i) => ({
  color,
  x: 4 + 7 * i,
  h: [12, 21, 15, 23][i],
}));
const shear = Math.tan((16 * Math.PI) / 180);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 33 24">
  <g transform="translate(3.8 0) skewX(-16)">
${bars.map(({ x, h, color }) => `    <rect x="${x}" y="${12 - h / 2}" width="4" height="${h}" rx="0.85" fill="#${color}"/>`).join("\n")}
  </g>
</svg>\n`;
writeFileSync("src/selecta.svg", svg);

// Small icon sizes use their own coverage mask to keep the tilted bars apart.
function icon(n) {
  const stride = Math.ceil(n / 32) * 4;
  const frame = Buffer.alloc(40 + n * n * 4 + stride * n);
  frame.writeUInt32LE(40, 0);
  frame.writeUInt32LE(n, 4);
  frame.writeUInt32LE(n * 2, 8);
  frame.writeUInt16LE(1, 12);
  frame.writeUInt16LE(32, 14);
  const aa = 8;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const bottom = n - y - 1;
      const px = 40 + 4 * (bottom * n + x);
      let a = 0,
        r = 0,
        g = 0,
        b = 0;
      for (let v = 0; v < aa; v++)
        for (let u = 0; u < aa; u++) {
          const sy = ((y + (v + 0.5) / aa) * 33) / n - 4.5;
          const sx = ((x + (u + 0.5) / aa) * 33) / n - 3.8 + shear * sy;
          for (const bar of bars) {
            const dx = Math.max(0, Math.abs(sx - bar.x - 2) - 1.15);
            const dy = Math.max(0, Math.abs(sy - 12) - bar.h / 2 + 0.85);
            if (dx * dx + dy * dy > 0.85 * 0.85) continue;
            const c = parseInt(bar.color, 16);
            r += c >> 16;
            g += (c >> 8) & 255;
            b += c & 255;
            a++;
            break;
          }
        }
      if (!a) {
        frame[40 + n * n * 4 + stride * bottom + (x >> 3)] |= 128 >> (x % 8);
        continue;
      }
      frame[px] = Math.round(b / a);
      frame[px + 1] = Math.round(g / a);
      frame[px + 2] = Math.round(r / a);
      frame[px + 3] = Math.round((a * 255) / aa / aa);
    }
  return frame;
}
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
const frames = sizes.map((n, i) => {
  const data = icon(n);
  const pos = 6 + 16 * i;
  header[pos] = header[pos + 1] = n % 256;
  header.writeUInt16LE(1, pos + 4);
  header.writeUInt16LE(32, pos + 6);
  header.writeUInt32LE(data.length, pos + 8);
  header.writeUInt32LE(offset, pos + 12);
  offset += data.length;
  return data;
});
writeFileSync("src-tauri/icons/mark.ico", Buffer.concat([header, ...frames]));
