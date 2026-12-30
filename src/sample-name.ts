// Match the room clock's character count, including supplementary Unicode.
function characters(raw: string) {
  return Array.from(raw.replace(/[\p{Cc}/\\]/gu, ""));
}

export function editableLabel(raw: string, limit: number) {
  return characters(raw).slice(0, limit).join("");
}

export function padLabel(title: string, limit: number) {
  const name = characters(title.trim());
  if (name.length <= limit) return name.join("").trim() || "Sample";

  // Keep the suggestion readable on older clocks with shorter labels.
  const head = name.slice(0, limit - 1).join("");
  const suffix = Math.max(head.lastIndexOf(" ("), head.lastIndexOf(" ["));
  const boundary = suffix > head.length / 2 ? suffix : head.lastIndexOf(" ");
  const end = boundary > head.length / 2 ? boundary : head.length;
  return head.slice(0, end).trim() + "…";
}
