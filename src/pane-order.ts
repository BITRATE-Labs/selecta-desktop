/** Old pane index at each new position, including parked panes. */
export function paneOrder(from: number, to: number, picks: number[]) {
  const all = [0, 1, 2, 3];
  if (from >= to) return [...picks, ...all.filter((i) => !picks.includes(i))];
  let parked = from;
  return all.map((slot) => {
    const index = picks.indexOf(slot);
    return index < 0 ? parked++ : index;
  });
}
