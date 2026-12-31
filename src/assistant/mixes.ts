import { isFavorite, mixId } from "../favorite-mix";
import { changeFavoriteMix, savedMixes } from "../mix-context";
import { receipt, stale, type Desk } from "./desk";
import { oneOf, only, requireThat, type Args } from "./input";
import { nameOf } from "./library";
import { listMixes } from "./sets";
import type { Approval } from "./turn";

export async function savedMixTool(desk: Desk, a: Args, approve: Approval) {
  const action = oneOf(a.action, ["list", "favorite", "unfavorite"]);
  if (action === "list")
    return { result: listMixes(desk.dir, a, savedMixes()) };
  only(a, "action mix");
  const id = desk.dir.mixes.read(a.mix);
  const mix = savedMixes().find((g) => mixId(g) === id);
  requireThat(mix, "List the saved mixes first.");
  const on = action === "favorite";
  const names = mix.flatMap((p) => {
    const song = desk.dir.read().track(p.id);
    return song ? [nameOf(song)] : [];
  });
  if (isFavorite(mix) === on)
    return { result: { unchanged: true, favorite: on } };
  await approve({
    kind: "change",
    title: on ? "Add to favorite mixes" : "Remove from favorite mixes",
    lines: names,
  });
  requireThat(changeFavoriteMix(mix, on), stale);
  return receipt(
    (on ? "Added to favorite mixes: " : "Removed from favorite mixes: ") +
      names.join(" + "),
  );
}
