/** Sorts by rank and keeps the given order within one. Below 0 is no match. */
export function ranked<T>(rows: readonly T[], rank: (row: T) => number) {
  const groups: T[][] = [];
  for (const row of rows) {
    const n = rank(row);
    if (n >= 0) (groups[n] ??= []).push(row);
  }
  return groups.flat();
}
export const typedWords = (q: string) =>
  q.toLowerCase().split(/\s+/).filter(Boolean);
/** Whether a list has every word, in its name, its folders or its DJ. */
export function matchList(q: string) {
  const typed = typedWords(q);
  return ({ all }: { all: string }) => typed.every((w) => all.includes(w));
}
/** What the library tree's search shows: exact names, then names that start
 * so, then the rest. Each group keeps the given order. */
export function rankTree<T extends { list: { text: string; all: string } }>(
  rows: readonly T[],
  q: string,
) {
  const text = typedWords(q).join(" ");
  const matches = matchList(q);
  return ranked(rows, ({ list }) => {
    if (!matches(list)) return -1;
    if (list.text === text) return 0;
    return list.text.startsWith(text) ? 1 : 2;
  });
}
