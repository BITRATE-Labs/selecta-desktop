function label(s: string) {
  return s
    .trim()
    .replace(/^[▶▷◆●✓]+\s*/u, "")
    .replace(/[.…]+$/u, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}
export function hintAddsInfo(
  title: string,
  visible: string,
  detail: string,
  clipped: boolean,
) {
  const shown = label(visible);
  return (
    clipped ||
    !shown ||
    label(title) !== shown ||
    (!!detail.trim() && label(detail) !== shown)
  );
}
