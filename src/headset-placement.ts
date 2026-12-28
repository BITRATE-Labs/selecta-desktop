import registry from "./settings-registry.json" with { type: "json" };

export const axes = ["width", "distance", "offset", "height"] as const;
type Axis = (typeof axes)[number];
export type Placement = Record<Axis, number>;

// A six metre front view fits every allowed width and offset. Its midpoint
// is eye level. Moving the panel never changes the point we measured from.
const field = 6;
const aspect = 9 / 16;
export function placementStyle(place: Placement) {
  return {
    width: (100 * place.width) / field + "%",
    left: 50 + (100 * place.offset) / field + "%",
    top: 50 - (100 * place.height) / (field * aspect) + "%",
  };
}

export const axisInfo = (axis: Axis) => registry[`headset.${axis}`];
function limit(axis: Axis, value: number) {
  const { min, max } = axisInfo(axis);
  return Math.max(min, Math.min(max, Math.round(value * 100) / 100));
}

export function dragPanel(
  start: Placement,
  resize: boolean,
  across: number,
  dx: number,
  dy: number,
): Partial<Placement> {
  if (!(across > 0)) return {};
  const scale = field / across;
  if (resize) {
    // Project the pointer onto the 16:9 diagonal. Both edges move so a
    // resize always keeps the panel centred on its current position.
    const delta = (2 * scale * (dx + aspect * dy)) / (1 + aspect ** 2);
    return { width: limit("width", start.width + delta) };
  }
  return {
    offset: limit("offset", start.offset + dx * scale),
    height: limit("height", start.height - dy * scale),
  };
}

export function nudgePanel(place: Placement, key: string, fine: boolean) {
  const step = fine ? 0.01 : 0.05;
  switch (key) {
    case "ArrowLeft":
      return { offset: limit("offset", place.offset - step) };
    case "ArrowRight":
      return { offset: limit("offset", place.offset + step) };
    case "ArrowUp":
      return { height: limit("height", place.height + step) };
    case "ArrowDown":
      return { height: limit("height", place.height - step) };
    case "+":
    case "=":
      return { width: limit("width", place.width + step) };
    case "-":
    case "_":
      return { width: limit("width", place.width - step) };
  }
}
