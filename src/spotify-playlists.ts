// Parse a listener's own playlist export locally. This reader has no account,
// media, artwork, URL fetch or playback APIs. Retain only the lookup fields.
export type PlaylistTrack = {
  title: string;
  artist: string;
  spotify?: string;
  tidal?: string;
  isrc?: string;
  seconds?: number;
};
export type ExportedPlaylist = {
  name: string;
  tracks: PlaylistTrack[];
  skipped: number;
};
const text = (s: unknown) =>
  typeof s === "string"
    ? s
        .replace(/[\p{Cc}\p{Bidi_Control}]+/gu, " ")
        .trim()
        .slice(0, 320)
    : "";
const bad =
  "Choose a playlist CSV with title and artist columns or a Spotify Playlist.json file.";

// Track links in an export identify a recording. Never follow a link or keep
// its query string, which can contain account or sharing information.
export function tidalTrack(raw: unknown) {
  if (typeof raw !== "string") return;
  return /^(?:tidal:tracks?:|https:\/\/(?:www\.|listen\.)?tidal\.com\/(?:browse\/)?(?:album\/[1-9]\d{0,18}\/)?track\/)([1-9]\d{0,18})\/?(?:[?#].*)?$/i.exec(
    raw.trim(),
  )?.[1];
}

export function spotifyTrack(raw: unknown) {
  if (typeof raw !== "string") return;
  return /^(?:spotify:track:|https:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/)([a-zA-Z0-9]{22})(?:[?#].*)?$/.exec(
    raw.trim(),
  )?.[1];
}

function readTrack(
  title: unknown,
  artist: unknown,
  identity: { spotify?: string; tidal?: string },
  code?: unknown,
  ms?: unknown,
): PlaylistTrack | undefined {
  const isrc = text(code).replace(/-/g, "").toUpperCase();
  const seconds =
    typeof ms === "number" || typeof ms === "string" ? Number(ms) / 1000 : 0;
  if (!text(title) && !identity.spotify && !identity.tidal) return;
  return {
    title: text(title) || "Unknown title",
    artist: text(artist),
    ...identity,
    ...(/^[A-Z]{2}[A-Z\d]{3}\d{7}$/.test(isrc) && { isrc }),
    ...(seconds > 0 && seconds < 86400 && { seconds }),
  };
}
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function fromAccount(source: unknown): ExportedPlaylist | undefined {
  const row = object(source);
  if (!row || !Array.isArray(row.items)) return;
  const tracks: PlaylistTrack[] = [];
  for (const item of row.items) {
    const content = object(item);
    const t = object(content?.track) ?? object(content?.localTrack);
    if (!t) continue;
    const spotify = spotifyTrack(t.trackUri);
    const track = readTrack(
      t.trackName,
      t.artistName,
      spotify ? { spotify } : {},
      t.isrc,
      t.durationMs,
    );
    if (track) tracks.push(track);
  }
  return {
    name: text(row.name) || "Spotify playlist",
    tracks,
    skipped: row.items.length - tracks.length,
  };
}

// A quoted title can contain a comma, a quote or a newline.
function* csv(input: string, separator: string) {
  let value = "",
    quoted = false;
  let fields: string[] = [];
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === '"') {
      if (quoted && input[i + 1] === '"') {
        value += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === separator || c === "\n" || c === "\r")) {
      if (fields.length > 256) throw Error(bad);
      fields.push(value);
      value = "";
      if (c !== separator) {
        if (fields.length > 1 || fields[0]) yield fields;
        fields = [];
        if (c === "\r" && input[i + 1] === "\n") i++;
      }
    } else value += c;
    if (value.length > 65536) throw Error("A playlist field is too long.");
  }
  if (quoted) throw Error("A quoted CSV field is incomplete.");
  if (fields.length || value) yield [...fields, value];
}

function taggedId(
  link: string | undefined,
  raw: string,
  otherLink: string | undefined,
  valid: RegExp,
) {
  if (otherLink || (link && raw && link !== raw)) return;
  if (link) return link;
  return valid.test(raw || "") ? raw : undefined;
}

function csvIdentity(platform: string, id: string, link: string) {
  const service = platform?.trim().toLowerCase();
  const raw = id?.trim();
  const spotify = spotifyTrack(link);
  const tidal = tidalTrack(link);
  // A mismatched ID or service should never silently select a recording.
  if (service === "tidal") {
    const value = taggedId(tidal, raw, spotify, /^[1-9]\d{0,18}$/);
    return value ? { tidal: value } : {};
  }
  if (service === "spotify") {
    const value = taggedId(spotify, raw, tidal, /^[a-zA-Z0-9]{22}$/);
    return value ? { spotify: value } : {};
  }
  if (service) return {};
  return spotify ? { spotify } : tidal ? { tidal } : {};
}

function fromCsv(source: string, name: string) {
  const separator = source
    .slice(0, 65536)
    .match(/^[^,;\t|\r\n]*([,;\t|])/u)?.[1];
  if (!separator) throw Error(bad);
  const reader = csv(source, separator);
  const first = reader.next();
  if (first.done) throw Error(bad);
  const headings = first.value.map((k) => k.trim().toLowerCase());
  const field = (...keys: string[]) =>
    headings.findIndex((k) => keys.includes(k));
  const title = field("track name", "track title", "title");
  const artist = field("artist name(s)", "artist name", "artist", "artists");
  const url = field(
    "track uri",
    "spotify uri",
    "track url",
    "spotify url",
    "tidal url",
    "url",
    "link",
  );
  const platform = field("platform", "service");
  const id = field("trackid", "track id", "track_id");
  const code = field("isrc");
  const length = field(
    "duration (ms)",
    "track duration (ms)",
    "duration_ms",
    "duration ms",
  );
  const seconds = field(
    "duration",
    "duration (s)",
    "duration (seconds)",
    "duration_s",
  );
  if (title < 0 || artist < 0) throw Error(bad);
  const tracks: PlaylistTrack[] = [];
  let skipped = 0;
  for (const data of reader) {
    if (tracks.length + skipped >= 100000)
      throw Error("Choose a playlist with at most 100,000 rows.");
    const track = readTrack(
      data[title],
      data[artist]?.replace(/;\s*/g, ", "),
      csvIdentity(data[platform], data[id], data[url]),
      data[code],
      data[length] || Number(data[seconds]) * 1000,
    );
    if (track) tracks.push(track);
    else skipped++;
  }
  return {
    name: text(name.replace(/\.csv$/i, "")) || "Playlist",
    tracks,
    skipped,
  };
}

export function playlistExport(
  text: string,
  filename = "Playlist.json",
): ExportedPlaylist[] {
  const source = text.replace(/^\uFEFF/, "").trim();
  if (/\.csv$/i.test(filename)) return [fromCsv(source, filename)];
  let item: unknown;
  try {
    item = JSON.parse(source);
  } catch {
    throw Error(bad);
  }
  const lists = object(item)?.playlists;
  if (!Array.isArray(lists)) throw Error(bad);
  const result = lists
    .map(fromAccount)
    .filter((x): x is ExportedPlaylist => !!x);
  if (!result.length) throw Error("No playlists in this file.");
  return result;
}
export async function readPlaylistExports(files: File[]) {
  if (
    !files.length ||
    files.length > 64 ||
    files.reduce((n, f) => n + f.size, 0) > 32 * 1024 * 1024
  )
    throw Error("Choose up to 32 MB of playlist files at a time.");
  const result: ExportedPlaylist[] = [];
  for (const file of files) {
    for (const list of playlistExport(await file.text(), file.name))
      result.push(list);
  }
  if (result.reduce((n, l) => n + l.tracks.length, 0) > 100000)
    throw Error(
      "Choose fewer files. Selecta can review 100,000 tracks at a time.",
    );
  return result;
}
