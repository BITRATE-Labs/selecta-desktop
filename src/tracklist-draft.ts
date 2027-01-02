import type { Review, Song } from "./api";

// Sort before clipping. Two decks already playing at the trim point still
// have a known order, even though the VRDex projection starts both at zero.
export function performedOrder(
  passages: Review["passages"],
  allowed: number[],
  start: number,
  end: number,
  /** Names a track, to list it once. Without it, every play is listed. */
  once?: (id: string) => string,
) {
  const ordered = allowed
    .filter((i) => passages[i].start < end && passages[i].end > start)
    .sort((a, b) => passages[a].start - passages[b].start || a - b);
  if (once) {
    const listed = new Set<string>();
    return ordered.filter((index) => {
      const key = once(passages[index].id);
      return !listed.has(key) && listed.add(key);
    });
  }
  return ordered.filter(
    (index, i) => !i || passages[index].id !== passages[ordered[i - 1]].id,
  );
}

export function suggestedCredit(track?: Pick<Song, "artist" | "title">) {
  const artist = track?.artist.trim();
  const title = track?.title.trim();
  if (!artist || !title) return "ID";
  const raw = artist + " - " + title;
  if (
    /[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|:\/|(?:^|\s)\/\S|\.\.\/|[a-f\d]{40}|\.(?:wav|aiff?|flac|mp3|m4a|ogg|opus|aac)\b/iu.test(
      raw,
    )
  )
    return "ID";
  const credit = raw
    .replace(/[\u2013\u2014]/g, "-")
    .replace(
      /\s*\((?:Original Mix|Extended(?: Mix| Version)?|Club Mix)\)/gi,
      "",
    )
    .replace(/\bExtended (?=Club Mix\))/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return credit.length > 160 || credit.endsWith(" -") ? "ID" : credit;
}

// These are editable suggestions. Local tags cannot prove a public release.
export function publicCredit(track?: Pick<Song, "artist" | "title">) {
  const full = suggestedCredit(track);
  if (!track || full === "ID") return { initial: "ID", full };
  const sensitive =
    /\b(?:dubplate|private|unreleased|exclusive|promo|vip|id|v\d+)\b/i.test(
      full,
    );
  const artist = suggestedCredit({ artist: track.artist, title: "ID" });
  const title = track.title
    .replace(/\s*(?:\([^()]*\b(?:remix|edit|bootleg|flip|vip)\)|vip)\s*$/i, "")
    .trim();
  const base =
    title && title !== track.title.trim()
      ? suggestedCredit({ artist: track.artist, title })
      : undefined;
  return {
    initial: sensitive ? "ID" : full,
    full,
    artist,
    base,
    edit: base && base.length <= 150 ? base + " (ID Edit)" : undefined,
  };
}

export function descriptionText(entries: { label: string }[]) {
  return [
    "Track List:",
    ...entries.map(({ label }, i) => `${i + 1}. ${label}`),
  ].join("\n");
}
