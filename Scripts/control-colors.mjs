// Adapt the shared desk's older neutral literals at build time. The fallback
// is always the original declaration. No runtime stylesheet scans, and the
// stage output, waveform pixels and media keep their own colors.
const literals = /#[a-f\d]{3,8}\b|\b(?:white|black)\b/gi;
const paint =
  /^(?:color|background(?:-color)?|outline(?:-color)?|border(?:-[\w-]+)?|--row-bg)$/;
const preserve =
  /::backdrop|\.djAvatar\b|\.rotor\b|\.rail(?:Base)? .*?\.(?:cap|track)\b|\.waveSurface|\.waveId|\.waveName|\.vocalSection|\.wideWave|\.stagePreview|\.cameraPreview|\.markPreview|\.cueDot|\.editorTag|\.editorNeedle|\.editorDeckPosition|\.sectionPin|\.trackArtwork|\.satField|\.hueStrip|\.systemColor/;

function channels(value) {
  const raw = { white: "ffffff", black: "000000" }[value] ?? value.slice(1);
  const hex = raw.length <= 4 ? raw.replace(/./g, "$&$&") : raw;
  // Leave translucent overlays, shadows and borders alone.
  if (hex.length !== 6) return;
  const [r, g, b] = [0, 2, 4].map((i) =>
    Number.parseInt(hex.slice(i, i + 2), 16),
  );
  const high = Math.max(r, g, b);
  const spread = high - Math.min(r, g, b);
  return {
    r,
    g,
    b,
    high,
    spread,
    light: 0.21 * r + 0.72 * g + 0.07 * b,
    neutral: spread < Math.max(24, high * 0.24),
  };
}

function neutralText(light) {
  if (light >= 205) return "ink";
  return light >= 165 ? "copy" : "quiet";
}
function foreground({ r, g, b, light, neutral }) {
  if (light < 77) return;
  if (neutral) return neutralText(light);
  if (light <= 118) return;
  if (r > b + 55 && g > b + 24) return "amber";
  if (r > g + 28) return "rose";
  if (b > g + 32 && r > g) return "violet";
  if (b > g + 13) return "sky";
  if (g > b + 13) return "green";
  if (g > r + 20) return "link";
}

const surfaces = [
  [17, "base"],
  [27, "under"],
  [36, "panel"],
  [48, "field"],
  [61, "button"],
];

function background({ r, g, high, spread, light, neutral }) {
  if (!high || light > 110) return;
  if (!neutral && spread > 40) return r > g ? "warn" : "tint";
  return surfaces.find(([limit]) => light < limit)?.[1] ?? "hover";
}

function tokenName(prop, c) {
  if (prop === "color") return foreground(c);
  if (prop === "--row-bg" || prop.startsWith("background"))
    return background(c);
  if (c.light < 140 && (c.neutral || c.spread < 43))
    return c.light < 62 ? "line" : "edge";
}
function token(value, prop) {
  const c = channels(value);
  const name = c && tokenName(prop, c);
  return name ? "var(--desk-" + name + ", " + value + ")" : value;
}

// Limit the transform to the desk. Color pickers and the stage have their own
// calibrated surfaces and must not inherit the UI's contrast adjustments.
function deskFile(file) {
  return (
    file?.includes("/src/") &&
    !file.includes("/web/src/") &&
    !/\/(?:theme|choose-color|stage[^/]*)\.css$/.test(file)
  );
}

function paintDeclaration(decl) {
  if (
    !paint.test(decl.prop) ||
    preserve.test(decl.parent.selector ?? "") ||
    /url\(|var\(--desk-/.test(decl.value)
  )
    return;
  decl.value = decl.value.replace(literals, (value) => token(value, decl.prop));
  if (decl.prop !== "color") return;
  if (
    decl.parent.nodes.some(
      (other) => other.prop === "background" && other.value === "var(--accent)",
    )
  )
    decl.value = "var(--desk-onAccent, " + decl.value + ")";
  else if (decl.value === "var(--color)")
    decl.value = "var(--color-label, var(--desk-link, var(--color)))";
  else if (decl.value === "var(--accent)")
    decl.value = "var(--desk-link, var(--accent))";
}

export const controlColors = {
  postcssPlugin: "selecta-desk-colors",
  Once(root) {
    root.walkDecls((decl) => {
      const file = decl.source?.input.file?.replaceAll("\\", "/");
      if (deskFile(file)) paintDeclaration(decl);
    });
  },
};
