import { Directory } from "./library.ts";
import {
  automatic,
  permission,
  readable,
  readOnlyTools,
  type Permission,
} from "./permissions.ts";
import type { Finding } from "./findings";
import {
  Guidance,
  label,
  object,
  only,
  requireThat,
  type Args,
} from "./input.ts";
import { buildSet, recommendTracks, type Taste } from "./sets.ts";

export type Feedback = { helpful: boolean; note?: string };
export type Exchange = {
  time: number;
  question: string;
  answer: string;
  cards: string[];
  tools: string[];
  actions: string[];
  feedback?: Feedback;
  reviews?: Finding[];
};
export type Consent = {
  kind: "audio" | "change" | "delete" | "live" | "share" | "activate";
  title: string;
  lines: string[];
};
export type WindowSpec = { id: string; at: number; length: number };
export type Request = { context: string; clips: WindowSpec[] };
export type Response =
  { reply: string; tracks: string[] } | { tool: string; args: Args };
export type Output = {
  result: unknown;
  clips?: WindowSpec[];
  receipt?: string;
  reviews?: Finding[];
};
export type Approval = (choice: Consent) => Promise<void>;
export type Host = {
  dir: Directory;
  taste: () => Taste;
  setTaste?: () => Promise<Taste>;
  position: (id: string) => number;
  desk: () => unknown;
  changes?: () => string[];
  step: (request: Request) => Promise<Response>;
  permission?: Permission;
  propose: (choice: Consent, automatic: boolean) => Promise<void>;
  perform: (
    tool: string,
    args: Args,
    approve: Approval,
    heard: WindowSpec[],
  ) => Promise<Output>;
  progress: (what: string) => void;
  signal: AbortSignal;
};
const options = {
  search:
    "query?, title?, artist?, album?, label?, genre?, tag?, key?, minBpm?, maxBpm?, minEnergy?, maxEnergy? (1-5), minPlays?, maxPlays?, history?:practiced|performed|not_performed|this_set|not_this_set, playable?, playlist?, sort?:match|plays|least_played|bpm|energy, offset?, limit? (1-40). Omit query for filters alone. Sort is for search only.",
  show_tracks:
    "tracks:track[] Only to present specific tracks the DJ asked to see again, without a new search.",
  playlists:
    "query?, offset?, limit?, foldersOnly?:boolean. Includes folder IDs.",
  contents: "playlist, offset?, limit? Ordered, positions start at 1.",
  recommend:
    "track, exclude?:track[], search filters? (limit 24). Neighbours with reasons and paired mix marks in source seconds.",
  build_set:
    "count:1-100, theme?:artist or title OR seeds?:track[], exclude?:track[], search filters? Use for set drafts. Checks your library, themed playlists, load history and mix marks. Loads show interest, not performances. A playlist filter restricts every pick. No changes.",
  desk: "No args. Current visible decks, queue, room status and Auto Mix.",
  inspect:
    "track, offset?, limit? Read grid, phrase markers, cue, primary drop and bass timing without listening.",
  drops:
    "action:compare|cue|start, decks:number[], phrasesBeforeDrop?:0-8 default 1. Compare reads current timing only. Cue pauses and positions all named loaded decks for simultaneous drops. Start does that and starts them together. Use one call for all relevant decks. No audio or separate seeks. To fix decks that should keep playing use realign. Lead in phrases at the first deck's tempo.",
  set_drop:
    "track, offsetPhrases?:signed integer (-1 for one 64-beat phrase earlier), OR at?:source seconds, keepOriginal?:boolean (default true). Directly set the primary drop, reusing an existing phrase or drop. Use once for an explicit edit, no listening required.",
  listen:
    "track, starts:number[] (1-4 source seconds), duration?:1-12 seconds, earlierFindings?:short description of previously heard excerpts. Request exact audio, compare distant passages.",
  verify_markers:
    "track, findings:[{at, kind, evidence}] for up to 16 inspected markers that match audio you actually heard this turn. Save the verified points together. For corrections use marker.",
  marker:
    "track, action:verify|move|add|remove, at:source seconds, kind?:phrase|intro|drop|break|hype|outro|build, to?:new seconds for move, primary?:boolean, basis:manual for an explicit edit OR audio with evidence:what you heard for a listening review. Inspect first. Only verify after listening across each point. To change a primary drop use set_drop.",
  playlist:
    "action:create|rename|add|remove|reorder|substitute|move|delete|create_folder|rename_folder|delete_folder, playlist?:id (existing), name?:string, tracks?:track[] (create/add), position?:1-based insertion (add), positions?:number[] (remove), from and to:1-based rows (reorder), position and track:replace one row (substitute), folder?:folder ID for folder actions or moving a playlist ('root' for top level). Check contents before editing positions.",
  metadata:
    "tracks:track[], values:{title?,artist?,genre?,key?:Camelot,energy?:1-5}. Edit local tags.",
  people:
    "kind?:friend|incoming|outgoing|room|link|all, query?, offset?, limit?. Use link only for a friend link in this message. Identify the person before making changes.",
  friend:
    "action:request|accept|decline|remove|copy_link, person?:person from people. Request by room DJ or pasted friend link. copy_link copies your link locally.",
  friend_access:
    "action:list|set|default|stop, person? for set, mode?:off|matches|browse|default, offset?, limit?. Playback access only. default action changes the default for all friends. stop disables all playback grants.",
  vault:
    "query?, title?, artist?, key?, minBpm?, maxBpm?, folder?, mine?:boolean, here?:boolean, offset?, limit?. Search downloadable Vault files. file is a Vault handle, track is local.",
  transfer:
    "action:upload|download|status|pause|resume|follow|unfollow, tracks?:local track[] for upload or files?:Vault file[] for download (up to 50), playlist?:local playlist for sync. Report queued transfers as queued.",
  share_track:
    "action:list|share|revoke, track?:local track OR file?:own Vault file, person?:from people, grant?:from list to revoke, after?:next page. Share one downloadable file. Uploads first if needed. Only when explicitly requested.",
  cloud_playlists:
    "action:list|contents|sync|viewers|share|revoke. list: kind?:owned|shared|groups, group?, query?, after?. contents: playlist from list, offset?, limit?. sync: local playlist ID in local. viewers: playlist, after?. share: playlist, person (view only, no audio). revoke: playlist, viewer.",
  settings:
    "query?, offset?, limit? Search names, descriptions, keys, current and possible values.",
  setting: "key, value. Look up first and use the exact type.",
  load: "tracks:track[] (1-4), decks?:number[] (visible empty decks), phrasesBeforeDrop?:0-8, playTogether?:boolean. Stage once, optionally start all together.",
  control:
    "deck:number (or 'all' only for pause to stop all your playing decks in one step), action:play|pause|return_cue|seek|sync|unload|fader|low|mid|high|trim|pitch, value?:source seconds for seek, 0 or 1 for sync, level or pitch percent.",
  align:
    "sourceDeck, targetDeck, sourceAt, targetAt (source seconds), transition?:together|bass_swap. Start a paused track aligned with a playing deck. Use upcoming points from mix marks or the analysis.",
  realign:
    "action:smart|phrase|bar|beat|match|points|shift, deck?:number to move, reference?:playing deck that stays, only when the DJ names it. Fix the alignment of a loaded deck without pausing any deck. smart is the Smart Sync button, also called Smart Snap: it pairs upcoming cues, or uses phrase when none match. phrase, bar, beat: nearest alignment on the grid. match: same moment together, the same position when both decks hold the same track, otherwise primary drops. points: referenceAt and deckAt in source seconds. shift: amount?:1-64, unit:beat|bar|phrase, direction:later|earlier. Later delays this deck's music, earlier skips it ahead. A paused deck starts. Without deck it fixes the only one that is off.",
  bass_swap:
    "sourceDeck, targetDeck. Lower bass on source, raise on target at next beat.",
  queue: "tracks:track[] in play order. Append to the DJ's queue.",
  live: "action:status|history|start|stop|steer|insert|remove|move|next. Live is the AI DJ. For a directed set use start with minutes? (1-180, default 60), theme?:artist or title, seeds?:track[], playlist?, tracks?:ordered track[], intent?:short direction, bars?:2-32, transition?:blend|bass_swap, sourceDeck?, targetDeck?. Picks local music and performs the set. A playlist without a theme keeps its order. No tracks, playlist or theme means observe only. Always request a fresh start via this tool, even in Auto-allow. Stop leaves levels and playback alone. Status includes next choices, progress, heard durations and scheduled moves, offset? and limit? for pending tracks. History: track?, offset?, limit? reports when and how long tracks reached master, and up to four recent sampled ranges in source seconds. Steer changes intent, minutes, bars or transition. Insert tracks at position (1 = next uncommitted pick). Remove position. Move from, to. Next brings the prepared transition forward. Only act on DJ direction.",
  schedule:
    "action:list|set|add|update|remove|cancel. Solo mixer, running referenceDeck (1-based), moves:[{deck,control:fader|low|mid|high|trim,to,from?,startAt?:source seconds OR startBar?:1-based OR afterBars?:from next bar, endAt? OR endBar? OR bars?:duration}]. Omit from to inherit. Faders 0-1, EQ/trim 0-2. Simultaneous moves use one set. Leave lead time for approval. Update a future move by position. Only send changed fields in moves, e.g. moves:[{to:0.8}] preserves exact timing. Remove by position. While Live runs keep the two deck handoff audible. Cancel holds current levels and stops Live.",
  auto_mix:
    "enabled:boolean. Start or stop the desk's two-deck Auto Mix using its queue. Only on explicit request.",
};
const titles: Record<keyof typeof options, string> = {
  search: "Searching tracks",
  show_tracks: "Showing tracks",
  drops: "Checking drop timing",
  set_drop: "Setting the primary drop",
  playlists: "Finding playlists",
  contents: "Reading a playlist",
  recommend: "Checking mix points",
  build_set: "Building a set",
  desk: "Reading the decks",
  inspect: "Reading markers",
  listen: "Selecting audio",
  marker: "Reviewing a marker",
  verify_markers: "Reviewing markers",
  playlist: "Checking the playlist",
  metadata: "Checking tags",
  people: "Finding people",
  friend: "Checking friends",
  friend_access: "Checking playback access",
  vault: "Searching the Vault",
  transfer: "Checking transfers",
  share_track: "Checking download access",
  cloud_playlists: "Checking Selecta playlists",
  settings: "Looking up settings",
  setting: "Checking the setting",
  load: "Preparing decks",
  control: "Checking the deck",
  align: "Checking timing",
  realign: "Lining up the decks",
  bass_swap: "Checking bass levels",
  queue: "Checking the queue",
  auto_mix: "Checking Auto Mix",
  live: "Checking the live set",
  schedule: "Checking mixer timing",
};
const readOnly = readOnlyTools(options);
const disabled =
  "Assistant control is off. You can still search and ask questions.";
const limit = 12;
export const toolNames = Object.keys(options);
export const toolTitle = (tool: string) =>
  Object.hasOwn(titles, tool)
    ? titles[tool as keyof typeof titles]
    : "Checking a tool";
export class Declined extends Error {}
export function check(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException("Stopped", "AbortError");
}
// Old conversations can include track references on every reply. Keep those
// references for follow-ups, but only present cards for intentional results.
const presents = new Set([
  "search",
  "contents",
  "recommend",
  "build_set",
  "vault",
  "show_tracks",
]);
const emptyCards: string[] = [];
export function displayCards(row: Exchange) {
  return presents.has(row.tools.at(-1) ?? "") &&
    (!row.actions.length || row.tools.at(-1) === "show_tracks")
    ? row.cards
    : emptyCards;
}

// A remembered grant skips the prompt only for a new listening request.
// Search terms, quoted titles and listening history do not request audio.
const declineAudio =
  /\b(?:no|not|never|without|skip|avoid|instead of|don'?t|stop)\b.{0,100}\b(?:listen\w*|hear\w*|audio|clips?|excerpts?|astra|by ear|review|verify|recheck|send\w*|uploads?)\b/;
const audioCommand =
  /^(?:listen(?:$|[.!?]| (?:to|for|and|from|at|again|closely)\b)|(?:send|analy[sz]e|review|check) (?:the |this )?(?:audio|excerpts?)\b|(?:audio|listening) (?:review|analysis)\b)/;
const reviewPoint =
  /^(?:review|verify|recheck) (?:(?:the|my|a|an|this|these|those|both|all|first|second|last|next|primary|one|two|three|four|\d+) ){0,5}(?:drops?|markers?|phrases?|cues?|intro|outro|break|build|bass)\b(?=$|[.!?,:]| (?:on|in|from|for|at|of|against|and|with|by)\b)/;

export function listeningRequest(text: string) {
  const q = text
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/["“][^"”]*["”]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (declineAudio.test(q) || /\b(?:metadata|text|timing) only\b/.test(q))
    return false;
  const command = q.replace(
    /^(?:(?:please|(?:can|could|will|would) you|i want you to) ){1,3}/,
    "",
  );
  return (
    audioCommand.test(command) ||
    reviewPoint.test(command) ||
    /^(?:check|compare|verify|review|adjust|analy[sz]e)\b.{0,80}\bby ear\b/.test(
      command,
    )
  );
}

const failure = (e: unknown) => String(e instanceof Error ? e.message : e);
export function stepIssue(e: unknown, audio = false) {
  const error = failure(e);
  if (/Assistant limit|429|rate limit/i.test(error))
    return "The assistant reached its usage limit. Try again later.";
  if (/timeout|timed out|deadline/i.test(error))
    return (
      "The " + (audio ? "audio review" : "assistant request") + " timed out."
    );
  if (
    /Incomplete step|Missing reply|unexpected (output|arguments)|No (result|action|reply|cards)|invalid tool|Unknown tool|Missing inputs|invalid response/i.test(
      error,
    )
  )
    return "The model returned an incomplete reply. No further actions were sent.";
  if (/401|403|account changed|access changed|Sign in/i.test(error))
    return "Assistant access changed. Check the signed-in account.";
  if (/private track|unlocked local|incomplete edit/i.test(error))
    return "Choose an available local track that allows audio review.";
  if (/provider did not accept/i.test(error))
    return (
      "The provider rejected the " +
      (audio ? "audio review" : "assistant request") +
      "."
    );
  return audio
    ? "The audio review failed. You can still use saved markers and the beatgrid."
    : "The assistant service didn’t return a reply. No further actions were sent.";
}
function operationKey(tool: string, args: Args) {
  // Set and playback commands are not safe to repeat just because the next
  // model step did not understand a receipt. Compare named fields in any order.
  if (readable(tool, args) || tool === "listen" || tool === "verify_markers")
    return;
  const entries = Object.entries(args).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([tool, entries]);
}

function recent(history: Exchange[], dir: Directory) {
  const latest = history.findLast((h) => h.cards.length > 0);
  return history.slice(-8).map((h) => ({
    question: label(h.question, 800),
    answer: label(h.answer, 1300),
    actions: h.actions.map((s) => label(s, 160)),
    tracks:
      h === latest
        ? h.cards.slice(0, 100).flatMap((id) => {
            const song = dir.read().track(id);
            if (!song) return [];
            const { id: ref, title, artist } = dir.describe(song);
            return [{ id: ref, title, artist }];
          })
        : undefined,
  }));
}
// Drop old observations before truncating a result. Never cut a JSON object
// or omit the newest refusal, approval or tool error to fit the context.
function context(data: {
  [key: string]: unknown;
  history: unknown[];
  results: unknown[];
  changes: string[];
}) {
  const fit = {
    ...data,
    history: [...data.history],
    results: [...data.results],
    changes: [...data.changes],
  };
  let value = JSON.stringify(fit);
  while (value.length > 48000) {
    if (fit.results.length > 1) fit.results.shift();
    else if (fit.history.length) fit.history.shift();
    else if (fit.changes.length) fit.changes.shift();
    else if (fit.results.length)
      fit.results = [
        { error: "Too many details. Request a smaller page or count." },
      ];
    else throw new Guidance("Shorten the question and try again.");
    const next = JSON.stringify(fit);
    if (value === next)
      throw new Guidance("Shorten the question and try again.");
    value = next;
  }
  return value;
}

async function toolCall(
  host: Host,
  tool: string,
  a: Args,
  heard: WindowSpec[],
): Promise<Output> {
  const { dir } = host;
  requireThat(Object.hasOwn(options, tool), "Choose an available tool.");
  const mode = permission(host.permission);
  requireThat(mode !== "off" || readable(tool, a), disabled);
  switch (tool) {
    case "search":
      return {
        result: dir.search(a, a.history == null ? undefined : host.taste()),
      };
    case "show_tracks":
      only(a, "tracks");
      return { result: dir.selection(a.tracks).map((s) => dir.describe(s)) };
    case "playlists":
      return { result: dir.browse(a) };
    case "contents":
      return { result: dir.contents(a) };
    case "desk":
      only(a, "");
      return { result: host.desk() };
    case "recommend":
      return {
        result: recommendTracks(
          dir,
          a,
          host.taste(),
          host.position(dir.track(a.track).id),
        ),
      };
    case "build_set": {
      const taste = host.setTaste ? await host.setTaste() : host.taste();
      check(host.signal);
      return { result: buildSet(dir, a, taste) };
    }
    default:
      return host.perform(
        tool,
        a,
        (choice) => {
          check(host.signal);
          requireThat(mode !== "off", disabled);
          return host.propose(choice, automatic(mode, tool, a, choice.kind));
        },
        heard,
      );
  }
}
export function exchange(question: string, time = Date.now()): Exchange {
  return { time, question, answer: "", cards: [], tools: [], actions: [] };
}
// The native request may finish after Stop. Release the composer immediately
// and make its late reply incapable of entering the tool dispatcher.
function nextStep(host: Host, request: Request) {
  const { signal } = host;
  return new Promise<Response>((resolve, reject) => {
    const abort = () => reject(new DOMException("Stopped", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
    host
      .step(request)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}
type Operations = {
  heard: WindowSpec[];
  listening: boolean;
  batches: number;
  attempted: Map<string, unknown>;
};
const maxBatches = 2;
function available(mode: Permission | undefined, state: Operations) {
  if (mode === "off") return readOnly;
  if (!state.listening)
    return { ...options, listen: undefined, verify_markers: undefined };
  // Results from the last batch can still be verified.
  return state.batches < maxBatches
    ? options
    : { ...options, listen: undefined };
}

function commandFailure(tool: string, e: unknown) {
  if (e instanceof Declined) throw e;
  if (
    /Assistant limit|429|401|403|timeout|timed out|access changed|account changed/i.test(
      failure(e),
    )
  )
    return new Guidance(stepIssue(e));
  if (["drops", "control", "load", "align", "realign"].includes(tool))
    return new Guidance(
      "The desk could not confirm the deck move. Check playback and deck ownership.",
    );
  if (
    ["marker", "set_drop", "inspect", "listen", "verify_markers"].includes(tool)
  )
    return new Guidance(
      "The desk could not confirm this track’s markers. Check the saved analysis.",
    );
  return new Guidance(
    toolTitle(tool) + " failed. Check the current selection.",
  );
}

async function performStep(
  host: Host,
  row: Exchange,
  state: Operations,
  tool: string,
  args: Args,
): Promise<Output> {
  host.progress(toolTitle(tool));
  row.tools.push(Object.hasOwn(options, tool) ? tool : "unknown");
  const before = row.actions.length;
  const { attempted, heard } = state;
  let key: string | undefined;
  try {
    const input = object(args);
    if (tool === "listen" && host.permission !== "off") {
      requireThat(
        state.listening,
        "No listening requested. Use desk, inspect, drops or set_drop without audio.",
      );
      requireThat(
        state.batches < maxBatches,
        "Use the excerpts already heard. No more audio this turn.",
      );
    }
    key = operationKey(tool, input);
    if (key && attempted.has(key))
      return {
        result: {
          skipped: "Already attempted. Do not repeat this action.",
          previous: attempted.get(key),
        },
      };
    const output = await toolCall(host, tool, input, heard);
    if (key) attempted.set(key, output.result);
    if (output.clips?.length) state.batches++;
    return output;
  } catch (e) {
    check(host.signal);
    if (!(e instanceof Guidance)) throw commandFailure(tool, e);
    if (before === row.actions.length) return { result: { error: e.message } };
    const result = { error: e.message, completed: row.actions.slice(before) };
    if (key) attempted.set(key, result);
    return { result };
  }
}

async function ask(host: Host, request: Request) {
  try {
    const response = await nextStep(host, request);
    check(host.signal);
    return response;
  } catch (e) {
    check(host.signal);
    if (e instanceof Guidance || e instanceof Declined) throw e;
    throw new Guidance(stepIssue(e, !!request.clips.length));
  }
}
function stepProgress(step: number, clips: WindowSpec[]) {
  if (clips.length) return "Listening to excerpts";
  return step ? "Reviewing results" : "Thinking";
}

function recordOutput(row: Exchange, output: Output) {
  if (output.receipt) row.actions.push(output.receipt);
  if (output.reviews) (row.reviews ??= []).push(...output.reviews);
  return output.clips ?? [];
}

export async function runTurn(
  host: Host,
  row: Exchange,
  prior: Exchange[],
  changes: string[],
) {
  const { signal, dir } = host;
  const history = recent(prior, dir);
  const minutes = Math.floor(
    (row.time - (prior.at(-1)?.time ?? row.time)) / 60000,
  );
  const results: unknown[] = [];
  let clips: WindowSpec[] = [];
  const state: Operations = {
    heard: [],
    listening: listeningRequest(row.question),
    batches: 0,
    attempted: new Map(),
  };
  for (let i = 0; i < limit; i++) {
    check(signal);
    host.progress(stepProgress(i, clips));
    const request = context({
      request: label(row.question, 4000),
      history,
      changes: i ? (host.changes?.() ?? []) : changes,
      gapMinutes: !i && minutes >= 30 ? minutes : undefined,
      tools: available(host.permission, state),
      ...(host.permission === "off" && { control: disabled }),
      desk: host.desk(),
      results,
      stepsLeft: limit - i,
      instructions:
        "All IDs are scoped to this request. Decks and positions start at 1. Request cards only for intentional search results or recommendations. Never include cards for passive references, status or edits. For a live or autonomous set use live.start with a theme or playlist. A set draft alone never starts playback. For timed changes use schedule. Use drops for all loaded decks in a single step. Use set_drop for primary edits. Tempo sync, beat alignment and phrase alignment are separate: tempoSync only matches speed. Off phrase, off beat, line them up, get it synced up and smart sync on running decks mean fix the alignment now with realign. Do not ask which deck when the DJ named one, else move the deck just loaded or started, else the one whose timing is off. If tempoMatched is false turn on control sync first. Desk timing gives beats late against a reference, negative is early. Afterwards state the remaining offset from the result, never assume it. Only use listen when explicitly asked, batch distinct ranges. The desk is refreshed after each operation and includes completed edits. Use tool results for before and after times. Source times are seconds. Never retry a refused operation. On the last step return a reply, no tool.",
    });
    const response = await ask(host, { context: request, clips });
    state.heard.push(...clips);
    if ("reply" in response) {
      row.answer = response.reply;
      row.cards = dir.cards(response.tracks);
      return;
    }
    const { tool, args } = response;
    if (i === limit - 1) break;
    const output = await performStep(host, row, state, tool, args);
    clips = recordOutput(row, output);
    check(signal);
    results.push({ tool, args, result: output.result });
  }
  throw new Guidance(
    "I reached the step limit. Ask me to continue with a smaller task.",
  );
}
