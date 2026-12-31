// Runs only when a packaged desktop is explicitly launched in an isolated --lab profile.
import { send } from "./api";
import {
  harness,
  check,
  selector,
  sleep,
  snap,
  wait,
  type Report,
} from "./trial-driver";
import { controls, preview, response } from "./trial-decks";
import { duet, pairTrial } from "./trial-rooms";
import { fresh, resume } from "./trial-recordings";

export { harness };

// Load only the chosen external suite. The exact cases have no variant argument.
type Single = (notes: Report, h: typeof harness) => Promise<unknown>;
const singles = new Map<string, () => Promise<Single>>([
  ["replay-one", async () => (await import("./replay-test")).testScrub],
  ["drops-one", async () => (await import("./drops-test")).testDrops],
  ["meters-one", async () => (await import("./meters-test")).testMeters],
  [
    "tracklist-one",
    async () => (await import("./tracklist-test")).tracklistTest,
  ],
  ["faders-one", async () => (await import("./fader-test")).measureFaders],
  ["motion-one", async () => (await import("./motion-test")).runMotion],
  [
    "diagnostics-one",
    async () => (await import("./diagnostics-test")).diagnosticTest,
  ],
  ["tools-one", async () => (await import("./deck-tools-test")).deckTools],
  ["displays-one", async () => (await import("./display-test")).displayTest],
  ["monitor-one", async () => (await import("./headset-test")).monitorTest],
]);

type Series = (
  name: string,
  notes: Report,
  h: typeof harness,
) => Promise<unknown>;
// Specific prefixes go first, including set-pass- before set and beatport-index- before beatport-.
const series: [prefix: string, load: () => Promise<Series>][] = [
  [
    "beatport-index-",
    async () => (await import("./music-folders-test")).testIndex,
  ],
  ["beatport-", async () => (await import("./beatport-test")).testBeatport],
  ["set-pass-", async () => (await import("./set-pass-test")).setPass],
  ["tempo-", async () => (await import("./tempo-test")).tempoTest],
  ["rates-", async () => (await import("./rates-test")).rateTest],
  ["group-", async () => (await import("./group-test")).groupTest],
  ["auto-", async () => (await import("./auto-library-test")).automaticLibrary],
  ["mapping-", async () => (await import("./midi-learn-test")).learnTest],
  [
    "resize-",
    async () => (await import("./library-resize-test")).resizeLibrary,
  ],
  ["updates-", async () => (await import("./update-test")).updateTest],
  ["connections-", async () => (await import("./services-test")).servicesTest],
  ["cuts-", async () => (await import("./sampler-test")).sampleTest],
  ["usage", async () => (await import("./usage-test")).usageTest],
  ["roles-", async () => (await import("./room-people-test")).membership],
  ["circle-", async () => (await import("./session-test")).circle],
  ["set", async () => (await import("./endurance")).endurance],
  ["quad-", async () => (await import("./workspace")).shared],
  [
    "duet-flx10-parts-",
    async () => (await import("./controller-room-test")).controllerRoom,
  ],
];

function initialLibrary(name: string) {
  if (
    ["meters-one", "drops-one", "replay-one", "auto-empty"].includes(name) ||
    name.startsWith("updates-") ||
    name.startsWith("internet-") ||
    name.startsWith("pointers-")
  )
    return ".trackFooter .emptyState";
  return name === "libraries-one" ? ".trackFooter .emptyState,.song" : ".song";
}

async function ready(name: string, notes: Report) {
  const library = initialLibrary(name);
  await wait(
    () => document.querySelector(library),
    "initial library",
    name.startsWith("auto-") ? 45000 : 12000,
  );
  notes.screen = [
    innerWidth,
    innerHeight,
    document.documentElement.scrollWidth,
    document.documentElement.scrollHeight,
  ];
  notes.initial = (await snap()).audio;
  check(
    !document.querySelector(selector("quant0")),
    "timing aid shown by default",
  );
  check(
    !(await snap()).record && !!document.querySelector(selector("record")),
    "Record must require a press",
  );
  await sleep(130);
}

const report = async (result: Report) =>
  send("qa_result", {
    result: {
      ...result,
      ignoredPhysicalInput: (
        window as Window & { labInput?: Record<string, number> }
      ).labInput,
    },
  });

async function run(name: string, notes: Report) {
  const single = singles.get(name);
  if (single) {
    const scenario = await single();
    return scenario(notes, harness);
  }
  const match = series.find(([prefix]) => name.startsWith(prefix));
  if (match) {
    const scenario = await match[1]();
    return scenario(name, notes, harness);
  }
  if (name.startsWith("internet-")) {
    const { hosted } = await import("./hosted-test");
    return hosted(name === "internet-one", notes, harness);
  }
  if (name.startsWith("libraries-")) {
    const { checkCollections } = await import("./collections-test");
    return checkCollections(name === "libraries-restart", notes, harness);
  }
  if (name.startsWith("pointers-")) {
    const { testPointers } = await import("./pointers-test");
    return testPointers(name.endsWith("host"), notes, harness);
  }
  if (name.startsWith("flx10") || name.startsWith("flx-models")) {
    const { controllerTest } = await import("./controller-test");
    return controllerTest(name, notes, harness);
  }
  if (["instruments", "importxml", "relink", "fx"].includes(name)) {
    const { collection } = await import("./collection-test");
    return collection(name, notes, harness);
  }
  if (["four", "restore", "small"].includes(name)) {
    const { workspace } = await import("./workspace");
    return workspace(name, notes, harness);
  }
  return runLocal(name, notes);
}

// Two windows can start with different recording roles or disjoint libraries.
async function runLocal(name: string, notes: Report) {
  if (name.startsWith("duet-") || name.startsWith("flip-"))
    return duet(name, notes);
  if (name === "host" || name === "friend") return pairTrial(name, notes);
  if (name === "controls") return controls(notes);
  if (name === "response") return response(notes);
  if (name === "preview" || name === "probe")
    return preview(name, notes, report);
  if (name === "fresh") return fresh(notes);
  if (name === "resume") return resume(notes);
}

export async function trial(name: string) {
  // Idle lab windows, for looking at the app by hand and for
  // Tests/voice-pair.mjs and Tests/own-computers.mjs, which drive two of them;
  // they never exit.
  if (
    name === "look" ||
    name === "profiles-one" ||
    name === "internet-voice" ||
    name === "computers" ||
    name === "beatport-signin"
  )
    return;
  const notes: Report = { scenario: name };
  try {
    await ready(name, notes);
    await run(name, notes);
    await report({ ...notes, ok: true });
  } catch (e) {
    await report({
      ...notes,
      ok: false,
      error: String(e),
      text: document.body.innerText.slice(0, 2500),
    });
  } finally {
    await sleep(400);
    await send("qa_exit");
  }
}
