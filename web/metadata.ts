import type { RoomSurface } from "../src/room-link.ts";

const site = "https://selecta.basicbit.net";
const image = site + "/selecta-card.png?v=2";
const alt = "Selecta above a waveform in RGB and three-band color";

const home = {
  path: "/",
  title: "Selecta · Live DJ rooms",
  description:
    "Listen to a live set, watch the decks or play back to back with friends. Open Selecta in your browser or download it for Windows.",
};
const app = {
  path: "/app",
  title: "Selecta · DJ in your browser",
  description:
    "Load your tracks, line up the beats and play a set on up to eight decks. Practice on your own or join a friend in a DJ room.",
};
const download = {
  path: "/download",
  title: "Download Selecta for Windows",
  description:
    "Get the Windows DJ app or the portable edition. Play on up to eight decks, use a controller and share a set online.",
};

function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function card({ path, title, description }: typeof home, transient = false) {
  const url = escape(site + path);
  const heading = escape(title);
  const summary = escape(description);
  return [
    "<title>" + heading + "</title>",
    '<meta name="description" content="' + summary + '" />',
    transient
      ? '<meta name="robots" content="noindex, nofollow" />'
      : '<link rel="canonical" href="' + url + '" />',
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="Selecta" />',
    '<meta property="og:url" content="' + url + '" />',
    '<meta property="og:title" content="' + heading + '" />',
    '<meta property="og:description" content="' + summary + '" />',
    '<meta property="og:image" content="' + image + '" />',
    '<meta property="og:image:type" content="image/png" />',
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    '<meta property="og:image:alt" content="' + alt + '" />',
    '<meta name="twitter:card" content="summary_large_image" />',
    '<meta name="twitter:title" content="' + heading + '" />',
    '<meta name="twitter:description" content="' + summary + '" />',
    '<meta name="twitter:image" content="' + image + '" />',
    '<meta name="twitter:image:alt" content="' + alt + '" />',
  ].join("\n    ");
}

export function pageMetadata(path: string) {
  const page =
    path === "/app.html" ? app : path === "/download.html" ? download : home;
  return [
    '<meta name="theme-color" content="#101425" />',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
    "<!--selecta-card-->" + card(page) + "<!--/selecta-card-->",
  ].join("\n    ");
}

const descriptions: Record<RoomSurface, string> = {
  watch: "Listen live and watch the decks in your browser.",
  compact: "Watch the waveforms and see what’s playing as you listen.",
  listen: "Listen to the set in your browser. No account required.",
  join: "Open the DJ app to join the room and play back to back.",
};

function label(raw: unknown, limit: number) {
  if (typeof raw !== "string") return "";
  const text = raw
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return Array.from(text).slice(0, limit).join("");
}

export function roomMetadata(
  path: string,
  view: RoomSurface,
  room?: { name?: unknown; dj?: unknown },
) {
  const name = label(room?.name, 48);
  const dj = label(room?.dj, 28);
  const title = name || "Selecta · DJ room";
  const description = (dj ? "Hosted by " + dj + ". " : "") + descriptions[view];
  return card({ path, title, description }, true);
}
