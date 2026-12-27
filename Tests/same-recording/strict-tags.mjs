// Today's strict tag rule, asked about every pair of files.
//   node Tests/same-recording/strict-tags.mjs files.tsv out.jsonl path/to/same-recording.exe
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { compatible } from "../../src/beatport-matches.ts";

const [files, out, reader] = process.argv.slice(2);
const tags = `${out}.tags`;
execFileSync(reader, ["tags", files, tags]);
const songs = readFileSync(tags, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));
rmSync(tags);
const source = (song) => ({
  title: song.meta.Mix ? `${song.title} (${song.meta.Mix})` : song.title,
  artist: song.artist,
  isrc: song.meta.ISRC,
  seconds: Number(song.meta.TotalTime),
});
// The rule needs lengths within two seconds, so only neighbours can pass.
songs.sort((a, b) => a.meta.TotalTime - b.meta.TotalTime);
const links = [];
songs.forEach((a, i) => {
  for (let j = i + 1; j < songs.length; j++) {
    const b = songs[j];
    if (b.meta.TotalTime - a.meta.TotalTime > 2) break;
    if (compatible(a, source(b)))
      links.push(
        JSON.stringify({ a: a.id, b: b.id, link: "same", offset: 0, rate: 1 }),
      );
  }
});
writeFileSync(out, links.join("\n"));
