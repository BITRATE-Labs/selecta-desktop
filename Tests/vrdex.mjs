// The samples are fictional and local. No VRDex account or network is used.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseVrdexInput,
  parseVrdexPerson,
  parseVrdexEvent,
  eventPage,
  playerUrl,
  playbackAvailability,
  getVrdexProfile,
  showVrdexPictures,
  storeVrdexProfile,
  storeVrdexPictures,
} from "../src/vrdex-data.ts";

const read = (name) =>
  JSON.parse(
    readFileSync(new URL("./vrdex/" + name + ".json", import.meta.url), "utf8"),
  );
const person = read("person"),
  event = read("event"),
  day = read("date-only");
const eventInput = parseVrdexInput(
  "event",
  "https://vrdex.net/phantom-ridge/events/practice-lagoon/",
);
assert.deepEqual(eventInput, {
  slug: event.slug,
  community: event.communitySlug,
});
assert.deepEqual(parseVrdexInput("person", " vrdex.net/Oxide-cloud "), {
  slug: person.slug,
});
assert.deepEqual(parseVrdexInput("event", event.slug), { slug: event.slug });
assert.deepEqual(parseVrdexInput("person", person.slug), { slug: person.slug });
for (const wrong of [
  "",
  "x",
  "aa",
  "x".repeat(65),
  "--invalid",
  "name--name",
  "name-",
  "a b",
  "https://example.invalid/person",
  "https://vrdex.net.evil.invalid/oxide-cloud",
  "https://vrdex.net/../oxide-cloud",
  "https://vrdex.net/oxide-cloud?extra=1",
  "http://vrdex.net/oxide-cloud",
]) {
  for (const kind of ["event", "person"])
    assert.equal(parseVrdexInput(kind, wrong), null);
}
assert.equal(parseVrdexInput("person", "vrdex.net/club/events/set"), null);
assert.equal(parseVrdexInput("event", "vrdex.net/oxide-cloud"), null);
assert.equal(parseVrdexInput("event", "upcoming"), null);

const ref = { slug: person.slug, id: person.id };
const selected = parseVrdexPerson(person, person.slug);
assert.deepEqual(selected, {
  ...ref,
  displayName: person.displayName,
  hasPicture: true,
});
assert.equal(
  parseVrdexPerson({ ...person, avatarImageUrl: undefined }, person.slug)
    .hasPicture,
  false,
);
assert.equal(parseVrdexPerson(person, "another-artist"), null);
for (const row of [
  null,
  {},
  { ...person, id: "" },
  { ...person, profileType: "community" },
  { ...person, updatedAt: -4 },
  { ...person, displayName: "  " },
])
  assert.equal(parseVrdexPerson(row, person.slug), null);

const local = new Map();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key) => local.get(key) ?? null,
    setItem: (key, value) => local.set(key, value),
    removeItem: (key) => local.delete(key),
  },
});
assert.equal(getVrdexProfile(), null);
assert.equal(showVrdexPictures(), false);
storeVrdexProfile(person);
assert.deepEqual(getVrdexProfile(), ref);
assert.deepEqual([...local.values()].map(JSON.parse), [ref]);
assert.equal(showVrdexPictures(), false);
storeVrdexPictures(true);
assert.equal(showVrdexPictures(), true);
storeVrdexProfile(null);
assert.equal(getVrdexProfile(), null);
assert.equal(showVrdexPictures(), true);
storeVrdexPictures(false);
assert.equal(local.size, 0);
assert.throws(() => storeVrdexProfile({ id: "../", slug: "wrong" }));
assert.equal(local.size, 0);
storeVrdexProfile(person);
local.set([...local.keys()][0], "{");
assert.equal(getVrdexProfile(), null);
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  get() {
    throw Error("Storage unavailable");
  },
});
assert.equal(getVrdexProfile(), null);
assert.equal(showVrdexPictures(), false);
delete globalThis.localStorage;

const parse = (patch) => parseVrdexEvent({ ...event, ...patch }, eventInput);
const details = parse();
assert.equal(details.title, event.title);
assert.equal(
  eventPage(details),
  "https://vrdex.net/phantom-ridge/events/practice-lagoon",
);
assert.equal(parse({ communitySlug: "wrong-club" }), null);
assert.equal(parse({ slug: "another-event" }), null);
assert.deepEqual(
  details.lineup.map((x) => x.label),
  ["Oxide Cloud b2b Otter Deck", "Crystal Step"],
);
assert.equal(details.lineup[0].start, event.startAt);
assert.equal(parse({ lineup: undefined }).lineup.length, 1);
assert.deepEqual(parse({ lineup: [], slots: [] }).lineup, []);
const now = details.start + 1;
const [quest, pc] = details.players;
assert.deepEqual(
  details.players,
  event.mediaLinks
    .filter((link) => link.presentation === "copy")
    .map(({ type, label, url }) => ({ type, label, url })),
);
assert.equal(
  playerUrl(details, pc, now),
  "rtspt://stream.vrcdn.live/live/example_final_mix_657",
);
assert.equal(
  playerUrl(details, quest, now),
  "https://stream.vrcdn.live/live/example_final_mix_657.live.ts",
);
for (const mismatch of [
  { url: event.slots[0].stream.pcUrl },
  { label: "Changed" },
  { type: "watch" },
])
  assert.equal(playerUrl(details, { ...pc, ...mismatch }, now), null);
assert.equal(playerUrl(details, pc, details.start - 1), null);
assert.equal(playerUrl(details, quest, details.end + 1), null);
assert(playerUrl(details, pc, details.end));
assert(
  playerUrl(
    parse({ doorsOpenAt: details.start - 60000 }),
    pc,
    details.start - 100,
  ),
);
assert.equal(
  playerUrl(parse({ endAt: undefined }), pc, details.start + 21600001),
  null,
);
const other = {
  ...pc,
  label: "Other platform",
  url: "rtspt://stream.vrcdn.live/live/other_production",
  presentation: "copy",
};
const multiple = parse({ mediaLinks: [...event.mediaLinks, other] });
assert.equal(multiple.players.length, 3);
assert.equal(playerUrl(multiple, other, now), other.url);
assert.equal(
  playerUrl(parse({ mediaLinks: [event.mediaLinks[0]] }), pc, now),
  null,
);
for (const patch of [
  { mediaLinks: [{ ...other, presentation: "open" }] },
  { mediaLinks: [{ ...other, label: "" }] },
  { mediaLinks: [{ ...other, presentation: undefined }] },
  { mediaLinks: undefined, authoredMediaLinks: event.mediaLinks },
  { watchSurfaceEnabled: false },
  { watchMode: "performer_sequence" },
  { status: "cancelled" },
  { mediaLinks: [{ ...other, type: "discord" }] },
  ...[
    "https://example.invalid/live/other_production.live.ts",
    "https://stream.vrcdn.live/live/other_production.m3u8",
    "https://stream.vrcdn.live/live/other_production.live.ts?query=1",
    "rtspt://stream.vrcdn.live/live/dashboard",
  ].map((url) => ({ mediaLinks: [{ ...other, url }] })),
]) {
  const result = parse(patch);
  assert(result);
  assert(playbackAvailability(result, now));
  for (const target of [pc, quest, other])
    assert.equal(playerUrl(result, target, now), null);
}
for (const invalid of [
  { source: null },
  { title: "" },
  { scheduleKind: "date_only" },
  { startAt: -1 },
  { endAt: event.startAt - 1 },
  { status: "unknown" },
  { watchSurfaceEnabled: "yes" },
])
  assert.equal(parse(invalid), null);
const dateInput = { slug: day.slug };
const date = parseVrdexEvent(
  { ...day, watchSurfaceEnabled: true, mediaLinks: event.mediaLinks },
  dateInput,
);
assert.equal(date.start, undefined);
assert.equal(date.eventDate, "2031-06-01");
assert.equal(date.lineup[0].start, undefined);
assert.equal(playerUrl(date, pc, now), null);
assert.equal(
  parseVrdexEvent({ ...day, eventDate: "2031-02-29" }, dateInput),
  null,
);
assert.equal(
  parseVrdexEvent({ ...day, startAt: event.startAt }, dateInput),
  null,
);
console.log(
  "VRDex offline checks passed. Public lookup, minimal opt-in storage, lineup order, date-only events, canceled feeds, PC and Quest links, withdrawn sources and room identities.",
);
