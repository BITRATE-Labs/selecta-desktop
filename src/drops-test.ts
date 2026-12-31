import { openLibraries } from "./tree-test";
import { send, type Song } from "./api";
import type { harness } from "./trial";

// The Windows driver supplies disk-backed files through WebView2 drag events.
// Its only synchronization with the UI is the next visible drop destination.
export async function testDrops(
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const notices: string[] = [];
  window.addEventListener("notice", (e) =>
    notices.push((e as CustomEvent).detail),
  );
  notes.notices = notices;
  const target = async (phase: string, selector: string) => {
    const el = await h.wait(
      () => document.querySelector<HTMLElement>(selector),
      selector,
    );
    el.scrollIntoView({ block: "nearest" });
    await h.sleep(100);
    // Loading audio can replace the empty waveform after this scroll.
    // Give the driver a selector it can resolve against the current paint.
    document.documentElement.dataset.dropTarget = selector;
    document.documentElement.dataset.dropPhase = phase;
  };
  const tracks = async (n: number) =>
    h.wait(async () => {
      const rows = (await h.lib()).songs;
      if (rows.length === n) return rows;
      if (rows.length > n) throw Error("Unexpected extra file");
      return null;
    }, "import " + n);
  const find = (rows: Song[], name: string) => {
    const track = rows.find((row) => row.path.endsWith(name));
    if (!track) throw Error("Missing " + name);
    return track.id;
  };
  const list = async () =>
    (await h.lib()).catalog?.playlists.find((l) => l.name === "Friday");
  const order = async (ids: string[]) =>
    h.wait(
      async () => {
        const current = await list();
        return current && String(current.ids) === String(ids)
          ? current
          : undefined;
      },
      "playlist with " + ids.length + " tracks",
    );

  await target("library", ".trackFooter .emptyState");
  const first = find(await tracks(1), "Alpha.wav");
  await send("playlist", { action: "create", name: "Friday", id: first });
  const key = (await order([first])).key;
  const pane = '[data-pane="0"] ';
  const tree = pane + '[data-list="' + key + '"]';
  await target("append", tree);
  const rows = await tracks(3);
  const b = find(rows, "β.wav"),
    c = find(rows, "C.wav");
  await order([first, c, b]);
  document.querySelector<HTMLButtonElement>(tree + " button")!.click();
  await target(
    "inside",
    pane + '.songs[data-playlist="' + key + '"] .song[data-track="' + c + '"]',
  );
  const d = find(await tracks(4), "Delta.wav");
  // β is in the list already, so Selecta asks before adding another copy.
  await h.click("add-duplicates");
  await order([first, d, b, c, b]);
  notes.playlist = [first, d, b, c, b];

  await target("deck", '.deck[data-point="deck0"]');
  const e = find(await tracks(5), "Echo.wav");
  const ready = await h.until(
    "loaded on deck",
    (s) => s.view.board.decks[0].id === e && s.view.board.decks[0].length,
  );
  if (ready.view.board.decks[0].playing) throw Error("Auto-started");
  await h.live(0, "play");
  await h.until("playing", (s) => s.view.board.decks[0].pos > 4096);
  await target("protected", '.deck[data-point="deck0"]');
  await tracks(6);
  const before = (await h.snap()).view.board.decks[0].pos;
  await target("wave", ".stacked .b");
  const g = find(await tracks(7), "Golf.wav");
  const finish = await h.until(
    "loaded through waveform",
    (s) => s.view.board.decks[1].id === g && s.view.board.decks[1].length,
  );
  const [one, two] = finish.view.board.decks;
  if (!one.playing || one.id !== e || one.pos <= before || two.playing)
    throw Error("Deck protection");
  await h.live(0, "pause");
  notes.loaded = [one.id, two.id];
  notes.playing = [one.playing, two.playing];
  await target("unsupported", ".stacked .b");
  await h.wait(
    () => notices.find((n) => n.includes("No playable audio")),
    "invalid file warning",
  );
  if (
    (await h.lib()).songs.length !== 7 ||
    (await h.snap()).view.board.decks[1].id !== g
  )
    throw Error("Bad file changed deck");
  // An addition on the linked tree stays in this app, including after refresh.
  await send("xml", { method: "detected", index: 0 });
  const linked = (await h.lib()).catalog?.linked?.lists[0];
  if (!linked || linked.ids.length !== 1) throw Error("Test playlist missing");
  await h.wait(
    () => document.querySelector(pane + '[data-source="xml"]'),
    "linked library",
  );
  await openLibraries();
  const linkedTree = pane + '[data-list="' + CSS.escape(linked.key) + '"]';
  await target("linked", linkedTree);
  const additions = async () =>
    (await h.lib()).catalog?.additions?.find((l) => l.key === linked.key)?.rows;
  await h.wait(
    async () => (await additions())?.length === 2,
    "linked addition",
  );
  await send("xml", { method: "refresh" });
  const after = (await h.lib()).catalog?.linked?.lists[0];
  if (
    !after ||
    String(after.ids) !== String(linked.ids) ||
    String((await additions())?.map((row) => row.id)) !== String([d, b])
  )
    throw Error("Refresh changed linked rows");
  document
    .querySelector<HTMLButtonElement>(linkedTree + " button[data-source]")!
    .click();
  const linkedRows = await h.wait(() => {
    // The second pane can already show this linked list before the click.
    const items = [
      ...document.querySelectorAll<HTMLElement>(
        pane + '.songs[data-playlist="' + CSS.escape(linked.key) + '"] .song',
      ),
    ];
    return items.length === 3
      ? items.map((node) => node.dataset.track)
      : undefined;
  }, "visible linked playlist");
  if (String(linkedRows) !== String([first, d, b]))
    throw Error("Linked playlist order");
  notes.linked = linkedRows;
  await send("qa_phase", { phase: "library", set: true });
  await h.sleep(600);
  document.documentElement.dataset.dropPhase = "done";
}
