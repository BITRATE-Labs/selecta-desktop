import type { Song } from "./library-data";
import type { Group } from "./mix-marks";

type Route = { via: string[]; strength: number; marked: boolean };
type Connection = { score: number; steps: number; explanation: string };

// Each undirected edge is one piece of evidence, even if both decks
// marked the same transition or a recording contains it many times.
function graph(groups: Group[], recorded: readonly [string, string][]) {
  const links = new Map<string, Map<string, boolean>>();
  function pair(a: string, b: string, marked: boolean) {
    if (a === b) return;
    function add(from: string, to: string) {
      const peers = links.get(from) ?? new Map<string, boolean>();
      peers.set(to, marked || !!peers.get(to));
      links.set(from, peers);
    }
    add(a, b);
    add(b, a);
  }
  for (const group of groups) {
    const ids = [...new Set(group.map((t) => t.id))];
    for (let i = 1; i < ids.length; i++)
      for (let j = 0; j < i; j++) pair(ids[i], ids[j], true);
  }
  for (const [a, b] of recorded) pair(a, b, false);
  return links;
}

export function mixConnections(
  rows: Song[],
  groups: Group[],
  recorded: readonly [string, string][],
  loaded: ReadonlySet<string>,
) {
  const best = new Map<string, Connection>();
  if (!loaded.size || (!groups.length && !recorded.length)) return best;
  const links = graph(groups, recorded);
  const names = new Map<string, string>();
  for (const song of rows)
    if (
      !song.privateTrack &&
      !song.privateList &&
      !song.remote &&
      !song.away &&
      !song.unavailable &&
      song.title
    )
      names.set(song.id, song.title);
  const direct = new Set<string>();
  for (const id of loaded)
    for (const peer of links.get(id)?.keys() ?? []) direct.add(peer);
  // Each layer visits a vertex once per deck. Keep the best shortest path
  // instead of enumerating the exponentially many paths through a busy hub.
  for (const root of loaded) {
    const seen = new Set([...loaded, ...direct]);
    let frontier = new Map<string, Route>();
    for (const [id, marked] of links.get(root) ?? []) {
      if (!loaded.has(id))
        frontier.set(id, { via: [], strength: marked ? 1 : 0.65, marked });
    }
    for (const steps of [2, 3]) {
      if (!frontier.size) break;
      const next = new Map<string, Route>(),
        shared = new Map<string, number>();
      for (const [via, path] of frontier) {
        const peers = links.get(via);
        if (!peers) continue;
        const specificity = Math.min(1, Math.sqrt(8 / peers.size));
        for (const [id, edge] of peers) {
          if (seen.has(id)) continue;
          const marked = path.marked && edge;
          if (steps === 2 && marked) shared.set(id, (shared.get(id) ?? 0) + 1);
          const strength = path.strength * specificity * (edge ? 1 : 0.65);
          if ((next.get(id)?.strength ?? 0) >= strength) continue;
          next.set(id, { via: [...path.via, via], strength, marked });
        }
      }
      for (const [id, path] of next) {
        seen.add(id);
        const common = shared.get(id) ?? 0;
        const score =
          (steps === 2 ? 9 : 4) * path.strength +
          Math.min(9, Math.max(0, common - 1) * 4);
        const prior = best.get(id);
        if (
          prior &&
          (prior.steps < steps ||
            (prior.steps === steps && prior.score >= score))
        )
          continue;
        const titles = path.via.map((i) => names.get(i));
        const via = titles.every(Boolean) ? " via " + titles.join(" → ") : "";
        const how =
          steps + (path.marked ? " marked" : "") + " mixes away" + via;
        const explanation =
          common > 1 ? common + " shared mix partners · " + how : how;
        best.set(id, { score, steps, explanation });
      }
      frontier = next;
    }
  }
  return best;
}
