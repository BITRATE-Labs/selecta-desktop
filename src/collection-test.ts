// Real WebView controls, the live Rust engine and an isolated local library.
import { openLibraries } from "./tree-test";
import { HZ, type Song } from "./api";
import type { harness } from "./trial";
import {
  check,
  find,
  findAll,
  first,
  right,
  prepareCollection,
  type Trial,
} from "./collection-fixture";
import { effects, instruments } from "./collection-controls-test";

const row = (t: Song) => '.song[data-track="' + t.id + '"]';
const second = '[data-pane="1"] ';

export async function collection(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const trial = await prepareCollection(notes, h);
  if (name === "fx") return effects(trial);
  if (name === "instruments") return instruments(trial);

  const refresh = name === "relink";
  const source = await openExport(trial, refresh);
  if (refresh) await relinked(trial, source);
  else await firstImport(trial, source);
  await checkPads(trial, source, refresh);
}

async function openExport(
  { data, h, tag, notes, close }: Trial,
  refresh: boolean,
) {
  const { click, wait, lib } = h;
  if (refresh)
    check(data.changed && data.catalog?.linked, "changed XML not detected");
  else
    check(
      data.discovery?.files.length && !data.catalog?.linked,
      "discover a local export",
    );
  await click("xml");
  await tag(refresh ? "Refresh" : "ImportXML");
  await click(refresh ? "refresh-xml" : "found-xml-0");
  await wait(
    () =>
      document.querySelector('[data-id="xml-count"]') &&
      !document.querySelector("progress") &&
      !find('[data-id="refresh-xml"]').disabled,
    "linked",
  );
  const after = await lib();
  const linked = after.catalog!.linked!;
  check(
    linked.lists.length === 2 &&
      linked.missing === 1 &&
      linked.skipped_refs === 1,
    "playlist references",
  );
  const song = after.songs.find((t) => t.title === "Echo Glass")!;
  checkExport(linked, song, refresh);
  notes.link = {
    items: Object.keys(linked.items).length,
    lists: linked.lists,
    unavailable: linked.missing,
  };
  await close();
  return { after, linked, song };
}
type Exported = Awaited<ReturnType<typeof openExport>>;

function checkExport(linked: Exported["linked"], song: Song, refresh: boolean) {
  check(
    song &&
      song.artist === (refresh ? "Frost & Light ensemble" : "Frost & Light") &&
      song.key === (refresh ? "Am" : "Dm") &&
      song.marks.bpm === 174 &&
      song.marks.cue === (refresh ? 72000 : 48000),
    "tags, cue and tempo",
  );
  const list = linked.lists[0];
  check(
    list.name === "Night bus" &&
      list.folder.join("/") === "Basement" &&
      list.ids[0] === song.id,
    "nested list",
  );
}

async function firstImport(trial: Trial, { song, linked }: Exported) {
  const { h, tag, loaded } = trial;
  const { sleep, click, wait } = h;
  const list = linked.lists[0];
  find(first + '[data-source="xml"]').click();
  await sleep(140);
  check(findAll(first + ".song").length === 3, "missing file hidden");
  await click("missing-0");
  check(
    findAll(first + ".song").length === 4 &&
      findAll(first + ".song.missing").length === 1,
    "missing file",
  );
  right(first + ".song.missing");
  await wait(
    () =>
      document
        .querySelector('.trackOptions [role="status"]')
        ?.textContent?.trim(),
    "missing file reason",
  );
  check(!document.querySelector("[data-load]"), "missing file offered");
  check(!find(".libraryMenu").matches(":modal"), "menu blocks deck controls");
  const sortPlays = find(first + '[data-id="sort-plays"]');
  sortPlays.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  sortPlays.click();
  await wait(() => !document.querySelector(".libraryMenu"), "outside press");
  await sleep(160);
  check(find(first + ".song").dataset.track === song.id, "play count sort");
  right(first + ".songHead");
  await wait(() => document.querySelector(".fieldChoices"), "columns");
  await click("field-album");
  await tag("Columns");
  await click("close-columns");
  check(
    !document.querySelector(second + ".songHead [data-id=sort-album]"),
    "column settings leaked",
  );
  await click("panes-one");
  await loaded(song.id);
  await copyAndCreate(trial, song, list);
  await editCues(trial, song);
}

async function copyAndCreate(
  { h }: Trial,
  song: Song,
  list: Exported["linked"]["lists"][number],
) {
  const { click, wait, lib, input } = h;
  const listButton =
    '.playlistItem [data-source="' + CSS.escape(list.key) + '"]';
  await openLibraries(listButton);
  right(first + listButton);
  await click("duplicate-list");
  await click("save-list");
  const copy = await wait(
    async () =>
      (await lib()).catalog?.playlists.find(
        (p) => p.name === list.name + " copy" && p.ids.includes(song.id),
      ),
    "saved copy",
  );
  // The source can be folded or outside the mounted rows of a large tree.
  const mine = await wait(
    () =>
      document.querySelector<HTMLButtonElement>(
        first + '.sourceRow [data-pick="you"]',
      ),
    "My playlists source",
  );
  mine.click();
  await wait(
    () =>
      document.querySelector(
        first + '[data-source="' + CSS.escape(copy.key) + '"]',
      ),
    "copied playlist",
  );
  right(first + row(song));
  const picker = await wait(
    () =>
      findAll(".trackOptions .playlistPicker > button").find(
        (b) => b.textContent?.trim() === "Add to playlists",
      ),
    "playlist menu",
  );
  picker.click();
  const create = await wait(
    () =>
      document.querySelector<HTMLButtonElement>(
        '.playlistSide[aria-label="Add to playlists"] > button',
      ),
    "new playlist action",
  );
  create.click();
  await wait(
    () => document.querySelector('[data-id="playlist-name"]'),
    "playlist edit",
  );
  const newName = find<HTMLInputElement>('[data-id="playlist-name"]');
  check(
    document.activeElement === newName &&
      newName.value.length > 0 &&
      newName.selectionStart === 0 &&
      newName.selectionEnd === newName.value.length,
    "new playlist name should be ready to replace",
  );
  input(newName, "New doubles");
  await click("save-list");
  const created = await wait(async () => {
    const top = (await lib()).catalog?.playlists[0];
    return top?.name === "New doubles" && top.ids[0] === song.id ? top : null;
  }, "new playlist");
  // The save can reach the catalogue before the pane switches lists.
  await wait(
    () =>
      document.querySelector<HTMLElement>(first + ".songs")?.dataset
        .playlist === created.key,
    "new playlist on screen",
  );
}

async function editCues({ h, tag, seek, close }: Trial, song: Song) {
  const { click, wait, until, input } = h;
  // Opening the new list selects its own track order. Save a deliberate
  // sort on this list, then check that exact choice after relinking.
  const plays = () => find(first + '[data-id="sort-plays"]');
  if (plays().dataset.sort !== "descending") plays().click();
  await wait(
    () => plays().dataset.sort === "descending",
    "save play count sort",
  );
  await click("play0");
  await wait(
    () => find(first + row(song) + " .plays").textContent === "43",
    "DJ count",
  );
  await click("play0");
  await until("paused", (s) => !s.view.board.decks[0].playing);
  await tag("PlayCounts");
  await seek(6 * HZ);
  await click("edit0");
  await click("points0");
  await click("new-marker");
  await wait(() => document.querySelector('[data-id="marker-name"]'), "name");
  input(find('[data-id="marker-name"]'), "My cut");
  await click("store-cue");
  (await wait(
    () => document.querySelector<HTMLElement>('[data-cue^="mine-"]'),
    "my cue",
  ))!.click();
  await click("type-hot");
  await click("assign-0");
  await wait(
    () => document.querySelector('[data-id="assign-0"][aria-pressed="true"]'),
    "assigned pad",
  );
  await click("show-hot-1");
  await click("visibility-hot-1");
  await click("confirm-remove-marker");
  await wait(
    () => document.querySelector('[data-cue="hot-1"].mutedCue'),
    "hidden",
  );
  await tag("CueLayers");
  await close();
  await click("edit0");
  await click("editor-grid");
  input(find<HTMLInputElement>('input[name="cue"]'), "1.5");
  await click("saveEdit");
  await until(
    "local start cue",
    (s) => s.view.board.decks[0].marks.cue === 72000,
  );
  await wait(() => !document.querySelector("dialog[open]"), "grid closed");
}

async function relinked(
  { h, tag, loaded, close }: Trial,
  { after, song }: Exported,
) {
  const { click, wait } = h;
  check(!after.changed, "stale profile after refresh");
  check(
    after.catalog?.playlists.length === 2 &&
      after.catalog.playlists[0].name === "New doubles" &&
      after.catalog.local[song.id].hidden.includes("hot-1"),
    "local data lost",
  );
  check(findAll(".shelf").length === 1, "lost pane count");
  check(
    find(first + '[data-id="sort-plays"]').dataset.sort === "descending",
    "lost play count sort",
  );
  await wait(
    () => find(first + row(song) + " .plays").textContent === "52",
    "play count after refresh",
  );
  check(
    find(first + row(song) + " .album").textContent === "Ocean floor",
    "separate metadata",
  );
  await loaded(song.id);
  await click("edit0");
  await click("points0");
  await wait(
    () => find(".cueList").textContent?.includes("New point"),
    "new cue",
  );
  check(
    find(".cueList").textContent?.includes("My cut") &&
      find(".cueList").textContent?.includes("local cue on pad"),
    "collision",
  );
  await tag("RefreshedCues");
  await close();
}

async function checkPads(
  { h, mode, pad, tag, close, notes }: Trial,
  { song, linked, after }: Exported,
  refresh: boolean,
) {
  const { click, until, wait, lib } = h;
  await mode("hot");
  await pad(0, true);
  await until(
    "local wins on pad one",
    (s) => s.view.board.decks[0].pos === 6 * HZ,
  );
  check(
    find('[data-id="pad-0-1"]:not(.assigned)').getAttribute("data-hint") ===
      "Set hot cue 2 here",
    "hidden pad",
  );
  await click("edit0");
  await click("points0");
  await click("show-hot-0");
  await click("marker-more");
  await click("go-hot-0");
  await until(
    "imported alternate",
    (s) => s.view.board.decks[0].pos === (refresh ? 4 : 2) * HZ,
  );
  if (refresh) {
    await click("edit0");
    await click("points0");
    await click("show-hot-1");
    await click("visibility-hot-1");
    await wait(() => !document.querySelector(".mutedCue"), "restored");
    await close();
    await pad(1, true);
    await until(
      "restored latest version",
      (s) => s.view.board.decks[0].pos === 8 * HZ,
    );
    await pad(2, true);
    await until("new point", (s) => s.view.board.decks[0].pos === 9 * HZ);
    await pad(3);
    await until(
      "loop",
      (s) =>
        s.view.board.decks[0].playing &&
        s.view.board.decks[0].loop_in === 10 * HZ &&
        s.view.board.decks[0].loop_out === 12 * HZ,
    );
    await tag("LinkedPads");
    await h.live(0, "pause");
  }
  const refreshed = await lib();
  const target = refreshed.songs.find((t) => t.id === song.id)!;
  check(
    target.marks.cue === 72000 &&
      refreshed.catalog?.local[song.id].pinned.join() === "cue",
    "local cue affected other fields",
  );
  notes.metadata = {
    artist: target.artist,
    key: target.key,
    cue: target.marks.cue,
  };
  notes.plays = find(first + row(song) + " .plays").textContent;
  notes.cues = linked.items[song.id].cues;
  notes.overlay =
    after.catalog?.local[song.id] ?? (await lib()).catalog?.local[song.id];
}
