// Shared by the window and the release check. Use numeric order for 0.8.10
// and 0.8.9 and ignore future pages while preparing a release.
const version = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
function compare(a: string, b: string) {
  const right = b.split(".").map(Number);
  for (const [i, left] of a.split(".").entries()) {
    const diff = Number(left) - right[i];
    if (diff) return diff;
  }
  return 0;
}

export function noteVersions(all: string[], current: string) {
  return all
    .filter((v) => version.test(v) && compare(v, current) <= 0)
    .sort((a, b) => compare(b, a));
}

export function unseenNotes(pages: string[], shown: string) {
  return version.test(shown) ? pages.filter((v) => compare(v, shown) > 0) : [];
}

type Change = {
  id: string;
  key: string;
  tell?: boolean;
  was?: unknown;
  value?: unknown;
  says?: string[];
};
type Setting = { label: string; default?: unknown };

export function changeText(
  changes: Change[],
  registry: Record<string, Setting>,
  labels: { on: string; off: string },
) {
  function say(value: unknown) {
    if (typeof value === "boolean") return value ? labels.on : labels.off;
    if (typeof value === "number") return String(value);
    throw Error("Give the changed setting a pair of labels");
  }
  return changes
    .filter((c) => c.tell)
    .map((c) => {
      const setting = registry[c.key.split("@")[0]];
      if (!setting?.label) throw Error("Unknown setting " + c.key);
      const [before, after] = c.says ?? [
        say(c.was),
        say(c.value ?? setting.default),
      ];
      if (!before?.trim() || !after?.trim())
        throw Error("Missing labels for " + c.id);
      return { id: c.id, label: setting.label, before, after };
    });
}
