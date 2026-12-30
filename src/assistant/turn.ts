import { Directory } from "./library.ts";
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
  kind: "audio" | "change" | "delete" | "live" | "share";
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
  step: (request: Request) => Promise<Response>;
  propose: Approval;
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
  listen:
    "track, starts:number[] (1-4 source seconds), duration?:1-12 seconds, earlierFindings?:short description of previously heard excerpts. Request exact audio, compare distant passages.",
  verify_markers:
    "track, findings:[{at, kind, evidence}] for up to 16 inspected markers that match audio you actually heard this turn. Save the verified points together. For corrections use marker.",
  marker:
    "track, action:verify|move|add|remove, at:source seconds, kind?:phrase|intro|drop|break|hype|outro|build, to?:new seconds for move, primary?:boolean, evidence:what you heard. Inspect first. Verify or correct only after listening across each point. Findings can also be reported without edits.",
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
    "deck, action:play|pause|return_cue|seek|sync|unload|fader|low|mid|high|trim|pitch, value?:source seconds for seek, 0 or 1 for sync, level or pitch percent.",
  align:
    "sourceDeck, targetDeck, sourceAt, targetAt (source seconds), transition?:together|bass_swap. Start a paused track aligned with a playing deck. Use upcoming points from mix marks or the analysis.",
  bass_swap:
    "sourceDeck, targetDeck. Lower bass on source, raise on target at next beat.",
  queue: "tracks:track[] in play order. Append to the DJ's queue.",
  auto_mix:
    "enabled:boolean. Start or stop the desk's two-deck Auto Mix using its queue. Only on explicit request.",
};
const titles: Record<keyof typeof options, string> = {
  search: "Searching tracks",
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
  bass_swap: "Checking bass levels",
  queue: "Checking the queue",
  auto_mix: "Checking Auto Mix",
};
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
  switch (tool) {
    case "search":
      return {
        result: dir.search(a, a.history == null ? undefined : host.taste()),
      };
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
      return host.perform(tool, a, host.propose, heard);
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
  const heard: WindowSpec[] = [];
  for (let i = 0; i < limit; i++) {
    check(signal);
    host.progress(
      clips.length
        ? "Listening to excerpts"
        : i
          ? "Reviewing results"
          : "Thinking",
    );
    const request = context({
      request: label(row.question, 4000),
      history,
      changes: i ? [] : changes,
      gapMinutes: !i && minutes >= 30 ? minutes : undefined,
      tools: options,
      desk: host.desk(),
      results,
      stepsLeft: limit - i,
      instructions:
        "All IDs are scoped to this request. Decks and positions start at 1. Return the exact track handles for cards. Source times are seconds. Never retry a refused operation. On the last step return a reply, no tool.",
    });
    const response = await nextStep(host, { context: request, clips });
    check(signal);
    heard.push(...clips);
    clips = [];
    if ("reply" in response) {
      row.answer = response.reply;
      row.cards = dir.cards(response.tracks);
      return;
    }
    const { tool, args } = response;
    if (i === limit - 1) break;
    host.progress(toolTitle(tool));
    row.tools.push(Object.hasOwn(options, tool) ? tool : "unknown");
    let output: Output;
    const before = row.actions.length;
    try {
      output = await toolCall(host, tool, object(args), heard);
    } catch (e) {
      if (!(e instanceof Guidance)) throw e;
      output = {
        result: {
          error: e.message,
          ...(before < row.actions.length && {
            completed: row.actions.slice(before),
          }),
        },
      };
    }
    if (output.receipt) row.actions.push(output.receipt);
    if (output.reviews) (row.reviews ??= []).push(...output.reviews);
    check(signal);
    clips = output.clips ?? [];
    results.push({ tool, args, result: output.result });
  }
  throw new Guidance(
    "I reached the step limit. Ask me to continue with a smaller task.",
  );
}
