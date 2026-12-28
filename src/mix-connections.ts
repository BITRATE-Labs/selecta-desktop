import type { Song } from "./library-data";

export type Route = {
  strength: number;
  marked: boolean;
  first?: string;
  second?: string;
};

function routeNames(rows: readonly Song[]) {
  const names = new Map<string, string>();
  for (const s of rows) {
    if (
      s.privateTrack ||
      s.privateList ||
      s.remote ||
      s.away ||
      s.unavailable ||
      !s.title
    )
      names.set(s.id, "");
    else if (!names.has(s.id)) names.set(s.id, s.title);
  }
  return names;
}

// Look up the intermediaries only if the graph found an indirect match.
// One unavailable or private link keeps the whole route unnamed.
export function describeRoutes(rows: readonly Song[]) {
  let names: Map<string, string> | undefined;
  return (route: Route) => {
    names ??= routeNames(rows);
    const first = route.first && names.get(route.first);
    const second = route.second && names.get(route.second);
    const count = route.second ? 3 : 2;
    const length = count + (route.marked ? " marked" : "") + " mixes away";
    return !first || (route.second && !second)
      ? length
      : length + " via " + first + (second ? " → " + second : "");
  };
}
