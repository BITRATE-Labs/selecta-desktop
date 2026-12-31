// Replies are shown as written, apart from dashes. Names and quotations keep
// theirs: a track is called what it is called.
const dash = /\s*(?:[\u2014\u2015]|(?<=\s)(?:\u2013|--)(?=\s))\s*/g;
const quoted = /"[^"\n]*"|\u201c[^\u201d\n]*\u201d/g;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function plain(text: string, first: boolean, last: boolean) {
  return text.replace(dash, (found, at: number) => {
    const before = text.slice(0, at),
      after = text.slice(at + found.length);
    if (found.includes("\n")) return "\n";
    if (/\d$/.test(before) && /^\d/.test(after)) return " to ";
    // Nothing to join at the edge of the reply, or after other punctuation.
    if ((first && !before.trim()) || (last && !after.trim())) return "";
    return /[.,;:!?]$/.test(before) || /^[.,;:!?]/.test(after) ? " " : ", ";
  });
}

// The model's own words from earlier turns are not names.
const prose = new Set(["answer", "error", "note", "next", "instructions"]);
function* names(value: unknown): Generator<string> {
  if (typeof value === "string") {
    if (/[\u2013\u2014\u2015]|--/.test(value)) yield value;
  } else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value))
      if (!prose.has(key)) yield* names(item);
}

/** `seen` is what this request showed the model: tracks, people, playlists. */
export function withoutDashes(reply: string, seen?: unknown) {
  const kept = [...new Set(names(seen))]
    .sort((a, b) => b.length - a.length)
    .map(escape);
  const keep = new RegExp([quoted.source, ...kept].join("|"), "g");
  let out = "",
    from = 0;
  for (const m of reply.matchAll(keep)) {
    out += plain(reply.slice(from, m.index), !from, false) + m[0];
    from = m.index + m[0].length;
  }
  return out + plain(reply.slice(from), !from, true);
}

/** The house style for a reply of a sentence or two. Sent with each request,
 * so it stays short. */
export const style =
  "Write like a person in the booth. One or two short sentences, plain words, active voice. Never use em dashes, use a period or comma. Say what you did or what is there now, with the number. No greeting, praise, apology, filler, recap of the request or closing offer. No lists or bold unless asked. Say 'is' instead of 'serves as'. Don't write 'not just X but Y'.";
