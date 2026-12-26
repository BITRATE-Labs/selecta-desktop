import { providerReference } from "./deck-drop.ts";

// Construct the official player from an ID, never from imported URLs or labels.
export function soundCloudFrame(id: string) {
  if (providerReference(id) !== "SoundCloud") return;
  return player(
    "https://api.soundcloud.com/tracks/" + id.slice("ref:soundcloud:".length),
  );
}

export function soundCloudPlaylistFrame(link: string) {
  const match =
    /^https:\/\/(?:(?:www|m)\.)?soundcloud\.com\/([\w-]{1,256})\/sets\/([\w-]{1,256})\/?(?:[?#].*)?$/i.exec(
      link.trim(),
    );
  if (match)
    return player("https://soundcloud.com/" + match[1] + "/sets/" + match[2]);
}

function player(source: string) {
  const url = new URL("https://w.soundcloud.com/player/");
  url.search = new URLSearchParams({
    url: source,
    auto_play: "false",
    hide_related: "true",
    show_comments: "false",
    show_reposts: "false",
    color: "#187977",
  }).toString();
  return url.href;
}
