import type { Route } from "./mix-connections";
import type { Group } from "./mix-marks";
import type { ListeningHistory } from "./set-history";

type Evidence = {
  groups?: readonly Group[];
  recorded?: readonly [string, string][];
  history?: ListeningHistory;
  resolve?: (id: string) => string;
  hidden?: (id: string) => boolean;
  playlist?: boolean;
  explain?: (route: Route) => string;
};
type Links = Map<string, Map<string, number>>;
type Step = { strength: number; count: number; route: Route };
type Layer = Map<string, Step>;
type Relation = { score: number; reason: string };

function remember(links: Links, a: string, b: string, weight: number) {
  const peers = links.get(a) ?? new Map<string, number>();
  peers.set(b, Math.max(weight, peers.get(b) ?? 0));
  links.set(a, peers);
}

// A pair can be in a marked passage, a recording and multiple saved sets.
// Use its strongest evidence, not a vote for every copy or deck orientation.
function network({
  groups,
  recorded,
  history,
  resolve = (id) => id,
  hidden,
}: Evidence) {
  const links: Links = new Map();
  function pair(left: string, right: string, weight: number) {
    const a = resolve(left),
      b = resolve(right);
    if (!a || !b || a === b || hidden?.(a) || hidden?.(b)) return;
    remember(links, a, b, weight);
    remember(links, b, a, weight);
  }
  for (const points of groups ?? []) {
    const audible = points.filter((p) => !p.offMaster);
    audible.forEach((point, i) => {
      for (let j = 0; j < i; j++) pair(point.id, audible[j].id, 1);
    });
  }
  for (const [a, b] of recorded ?? []) pair(a, b, 0.6);
  function saved(index: Links | undefined, confidence: number) {
    for (const [a, peers] of index ?? []) {
      for (const [b, count] of peers) {
        if (count > 0) pair(a, b, confidence * (1 - 0.35 / (count + 1)));
      }
    }
  }
  saved(history?.livePairs, 0.96);
  saved(history?.practicePairs, 0.56);
  return links;
}

// Votes from all distinct intermediaries contribute to the score. Retain
// just the strongest example to explain a match without walking the graph twice.
function add(
  layer: Layer,
  id: string,
  strength: number,
  via?: string,
  prior?: Route,
  weight = strength,
) {
  const known = layer.get(id);
  const best = weight * (prior?.strength ?? 1);
  if (known) {
    known.strength += strength;
    known.count++;
    if (known.route.strength >= best) return;
  }
  const route = {
    strength: best,
    marked: weight === 1 && (prior?.marked ?? true),
    first: prior?.first ?? via,
    second: prior?.first ? via : undefined,
  };
  if (known) known.route = route;
  else layer.set(id, { strength, count: 1, route });
}

function direct(
  links: Links,
  seeds: Iterable<string>,
  excluded: ReadonlySet<string>,
) {
  const result: Layer = new Map();
  for (const id of seeds) {
    for (const [peer, weight] of links.get(id) ?? []) {
      if (!excluded.has(peer)) add(result, peer, weight);
    }
  }
  return result;
}

// Expand each intermediary at most once. A popular track with hundreds of
// partners tells us much less about any particular one than a close pairing.
function expand(links: Links, from: Layer, seen: Set<string>) {
  const next: Layer = new Map();
  for (const [id, via] of from) {
    const peers = links.get(id)!;
    const evidence =
      Math.log2(1 + via.strength) / Math.max(2, Math.sqrt(peers.size - 1));
    for (const [other, weight] of peers) {
      if (!seen.has(other))
        add(next, other, evidence * weight, id, via.route, weight);
    }
  }
  for (const id of next.keys()) seen.add(id);
  return next;
}

function credit(
  result: Map<string, Relation>,
  layer: Layer,
  distance: 2 | 3,
  explain: Evidence["explain"],
) {
  for (const [id, { strength, count, route }] of layer) {
    const score = ((distance === 2 ? 20 : 9) * strength) / (1 + strength);
    if (score <= (result.get(id)?.score ?? 0)) continue;
    const reason =
      distance === 3
        ? "Linked through two other tracks"
        : count === 1
          ? "One partner in common"
          : count + " shared mix partners";
    result.set(id, {
      score,
      reason: explain ? reason + " · " + explain(route) : reason,
    });
  }
}

export function indirectPairs(
  anchors: ReadonlySet<string>,
  evidence: Evidence,
) {
  const result = new Map<string, Relation>();
  if (!anchors.size) return result;
  const links = network(evidence);
  const adjacent = direct(links, anchors, anchors);
  function walk(first: Layer) {
    // Follow only shortest paths. A cycle cannot confirm a direct match, nor
    // can a triangle make a second-order match count again at distance three.
    const seen = new Set([...anchors, ...adjacent.keys()]);
    const second = expand(links, first, seen);
    credit(result, second, 2, evidence.explain);
    credit(result, expand(links, second, seen), 3, evidence.explain);
  }
  // Playlists pool evidence. Separate decks never create a common partner
  // by adding unrelated links from different tracks.
  if (anchors.size === 1 || evidence.playlist) walk(adjacent);
  else for (const id of anchors) walk(direct(links, [id], anchors));
  return result;
}

// Credits and actual mixes are independent. Never let a remix credit turn
// into a played pairing or a route through somebody's saved performance.
export function contributorLinks(credits: Iterable<readonly string[]>) {
  const links: Links = new Map();
  for (const names of credits) {
    // A long compilation credit is poor evidence for any particular pair.
    if (names.length < 2 || names.length > 6) continue;
    const strength = 1 / Math.sqrt(names.length - 1);
    for (const a of names)
      for (const b of names) if (a !== b) remember(links, a, b, strength);
  }
  return links;
}

export function contributorPaths(anchors: ReadonlySet<string>, links: Links) {
  const seen = new Set(anchors);
  let layer: Layer = new Map();
  for (const id of anchors) if (links.has(id)) add(layer, id, 1);
  const result = new Map<string, Relation>();
  for (const [cap, reason] of [
    [4, "Artists share a credit"],
    [2, "Linked through one artist"],
    [1, "Linked through two artists"],
  ] as const) {
    if (!layer.size) break;
    layer = expand(links, layer, seen);
    for (const [id, { strength }] of layer)
      result.set(id, { reason, score: cap * Math.min(1, 2 * strength) });
  }
  return result;
}

export function energyFit(a?: number, b?: number) {
  return a && b ? Math.max(0, 5 - 2.5 * Math.abs(a - b)) : 0;
}
