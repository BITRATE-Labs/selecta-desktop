export type Hex = `#${string}`;
export type HSV = { h: number; s: number; v: number };

export function isHex(value: unknown): value is Hex {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

export function readHex(text: string) {
  const value = text.trim().replace(/^#/, "").toLowerCase();
  const expanded = value.length === 3 ? value.replace(/./g, "$&$&") : value;
  const hex = "#" + expanded;
  return isHex(hex) ? hex : undefined;
}

export function hsv(hex: Hex, hue = 0): HSV {
  const [r, g, b] = [1, 3, 5].map((i) =>
    Number.parseInt(hex.slice(i, i + 2), 16),
  );
  const peak = Math.max(r, g, b);
  const width = peak - Math.min(r, g, b);
  const sector = peak === r ? g - b : peak === g ? b - r : r - g;
  const offset = peak === r ? 0 : peak === g ? 2 : 4;
  return {
    h: width ? ((sector / width + offset) * 60 + 360) % 360 : hue,
    s: peak ? (width * 100) / peak : 0,
    v: (peak * 100) / 255,
  };
}

export function rgb({ h, s, v }: HSV): Hex {
  const byte = (offset: number) => {
    const part = (h / 60 + offset) % 6;
    const ramp = Math.max(0, Math.min(1, part, 4 - part));
    const unit = (v / 100) * (1 - (s / 100) * ramp);
    return Math.round(unit * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${byte(5)}${byte(3)}${byte(1)}`;
}

/** Contrast of two opaque sRGB swatches. */
export function contrast(a: Hex, b: Hex) {
  function light(hex: Hex) {
    return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
      const x = Number.parseInt(hex.slice(i * 2 + 1, i * 2 + 3), 16) / 255;
      const linear = x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      return sum + weight * linear;
    }, 0);
  }
  const x = light(a) + 0.05,
    y = light(b) + 0.05;
  return Math.max(x / y, y / x);
}

export function swatchInk(hex: Hex) {
  return contrast(hex, "#000000") > contrast(hex, "#ffffff")
    ? "#000000"
    : "#ffffff";
}

export function colorValue(name: string, palette: Record<string, string>): Hex {
  const value = palette[name] ?? name;
  return isHex(value) ? value : "#78eade";
}
