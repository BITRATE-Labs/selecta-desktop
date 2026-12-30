// Keep the answer key outside the product and out of the planning input.
// IDs should already represent the same version in both lists.
export function scoreSet(proposed, performed) {
  const gold = new Set(performed);
  const picks = new Set(proposed);
  const hits = [...picks].filter((id) => gold.has(id)).length;
  const pairs = (rows) =>
    new Set(rows.slice(1).map((id, i) => JSON.stringify([rows[i], id])));
  const expected = pairs(performed);
  const ordered = [...pairs(proposed)].filter((p) => expected.has(p)).length;
  // Longest common subsequence respects direction and repeated plays.
  const lengths = Array(performed.length + 1).fill(0);
  for (const id of proposed) {
    let previous = 0;
    for (let i = 1; i < lengths.length; i++) {
      const old = lengths[i];
      lengths[i] =
        id === performed[i - 1] ? previous + 1 : Math.max(lengths[i - 1], old);
      previous = old;
    }
  }
  return {
    requested: performed.length,
    returned: proposed.length,
    distinctPerformed: gold.size,
    distinctPicks: picks.size,
    hits,
    precision: hits / (picks.size || 1),
    recall: hits / (gold.size || 1),
    inOrder: lengths.at(-1),
    directedPairs: ordered,
    possiblePairs: expected.size,
  };
}
