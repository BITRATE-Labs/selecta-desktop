import { layersOf, type VisualScene } from "./visual-show.ts";

// Hidden layers stay in the list and the inspector. Only the packed frame
// skips them when drawing edit handles.
export function indexLayers(layout: VisualScene) {
  const zones = layersOf(layout);
  const byId = new Map<string, VisualScene["zones"][number]>();
  const groups = new Set<string>();
  let hasMark = false;
  for (const layer of zones) {
    byId.set(layer.id, layer);
    const group = String(layer.group ?? "");
    if (group) groups.add(group);
    if (layer.content === "mark") hasMark = true;
  }
  const simple = !layout.zones.some((z) => z.id === "dmx");
  return { zones, byId, groups: [...groups], simple, hasMark };
}

export function layerSelection(
  { zones, byId, simple }: ReturnType<typeof indexLayers>,
  selected: string[],
) {
  // Keep selection order, including the primary layer, across layout edits.
  const ids = selected.filter((id) => byId.has(id));
  const picked = ids.map((id) => byId.get(id)!);
  const roomsOnly =
    picked.length > 0 && picked.every((z) => z.content === "room-code");
  const canEditLayers = simple || roomsOnly;
  const canRemove =
    canEditLayers &&
    ids.length > 0 &&
    ids.length < zones.length &&
    picked.every((z) => z.overlay === true);
  return {
    ids,
    picked,
    primary: picked[0],
    roomsOnly,
    canEditLayers,
    canRemove,
  };
}
