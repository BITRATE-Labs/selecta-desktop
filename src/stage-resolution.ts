/** Backing pixels only. The venue layout and its packed UVs stay in source pixels. */
export function monitorSize(
  w: number,
  h: number,
  width: number,
  height: number,
  dpr: number,
) {
  const scale = Math.min(
    1,
    Math.min(width / w, height / h) * Math.min(1.5, dpr),
  );
  return [
    Math.max(1, Math.round(w * scale)),
    Math.max(1, Math.round(h * scale)),
  ] as const;
}
