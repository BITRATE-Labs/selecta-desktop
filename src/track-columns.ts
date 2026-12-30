// What the list writes in a track's title, format and colour. No DOM, so node
// tests import it.
import type { Song } from "./api";
import { splitMixTitle } from "./track-lineage.ts";
import { displayed, creditOf } from "./display-credits.ts";

type Row = Pick<Song, "path" | "meta">;
// Best first among equals. ALAC and AAC share their file names.
const codecs: [name: string, pattern: RegExp][] = [
  ["FLAC", /\bflac\b/],
  ["AIFF", /\bai(ff|f|fc)\b/],
  ["WAV", /\b(wave?|pcm)\b/],
  ["ALAC", /\b(alac|apple lossless)\b/],
  ["Opus", /\bopus\b/],
  ["OGG", /\b(ogg|oga|vorbis)\b/],
  ["MP3", /\b(mp3|mpeg audio)\b/],
  ["AAC", /\b(aac|m4a|m4b|mp4|mpeg-4)\b/],
];
const tagNumber = (text?: string) => Math.max(0, Number.parseFloat(text!)) || 0;
function audioTags({ path, meta }: Row) {
  const kind = meta?.Kind ?? "";
  let [codec] = [meta?.AudioCodec, kind, path.match(/\.\w+$/)?.[0]].flatMap(
    (text = "") =>
      codecs.find(([, pattern]) => pattern.test(text.toLowerCase()))?.[0] ?? [],
  );
  let kbps = tagNumber(meta?.BitRate);
  if (kbps > 10000) kbps /= 1000;
  // A library that only knows the name of the file.
  if (codec === "AAC" && kbps > 512) codec = "ALAC";
  // Selecta counts what is in the file. Other tags are in it too.
  if (codec === "MP3") kbps = Math.min(320, kbps);
  return { kind, codec, kbps };
}

export function audioFormat(row: Row) {
  const { kind, codec, kbps } = audioTags(row);
  const { meta } = row;
  const lossless = /^(FLAC|AIFF|WAV|ALAC)$/.test(codec ?? "");
  const rate = tagNumber(meta?.SampleRate);
  const bits = tagNumber(meta?.BitsPerSample);
  const detail = lossless
    ? rate && rate / 1000 + (bits > 16 ? "/" + bits : "")
    : Math.round(kbps);
  const order = codecs.findIndex(([name]) => name === codec);
  return {
    lossless,
    kbps,
    label: codec ? codec + (detail ? " " + detail : "") : kind,
    /** For sorting. Equal ones stay together by codec. */
    quality: codec
      ? (lossless ? 1e6 + rate * (bits || 16) : Math.round(kbps)) - order / 10
      : kind && -1,
  };
}

const colors = Object.entries({
  Pink: "#ff3d9a",
  Red: "#ff3b3b",
  Orange: "#ff9f2e",
  Yellow: "#ffe23d",
  Green: "#3ddc5a",
  Aqua: "#25fde9",
  Blue: "#3d7dff",
  Purple: "#a24dff",
  White: "#ffffff",
  Grey: "#9aa0a6",
}).map(([name, css]) => ({ name, css }));
const channels = (hex: string) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** A colour's name, or RGB as in a Rekordbox XML export, as the nearest of
 * Rekordbox's eight colours, white and grey. */
export function trackColor(value = "") {
  const rgb = /^0x([\da-f]{6})$/i.exec(value)?.[1];
  const far = (css: string) => {
    const at = channels("#" + rgb);
    return channels(css).reduce((sum, v, i) => sum + (v - at[i]) ** 2, 0);
  };
  return rgb
    ? colors.reduce((a, b) => (far(b.css) < far(a.css) ? b : a))
    : colors.find(({ name }) => name === value);
}

const words = (text: string) =>
  " " +
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim() +
  " ";
/** Rekordbox and others may keep the name of the mix apart from the title. */
export function shownTitle({ title, meta }: Pick<Song, "title" | "meta">) {
  const mix = meta?.Mix?.trim().replace(/^\((.*)\)$/, "$1");
  return !mix || words(title).includes(words(mix).replace(/^ +$/, ""))
    ? title
    : title + " (" + mix + ")";
}

type TitleSource = Pick<Song, "title" | "artist" | "meta">;
const parts = new WeakMap<
  TitleSource,
  { title: string; mix?: string; result: ReturnType<typeof splitMixTitle> }
>();

// The unsplit title remains the search, copy matching and edit value.
export function titleParts(song: TitleSource) {
  const view = displayed(song);
  const { title, meta } = view,
    mix = meta?.Mix || creditOf(song).versionLabel;
  const old = parts.get(view);
  if (old && old.title === title && old.mix === mix) return old.result;
  const result = splitMixTitle(shownTitle(view), mix);
  parts.set(view, { title, mix, result });
  return result;
}
