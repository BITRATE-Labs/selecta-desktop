import { send } from "./api";
import { showMissing } from "./missing-tracks";
import type { harness } from "./trial";
function verify(ok: unknown, what: string): asserts ok {
  if (!ok) throw Error(what);
}
const left = '[data-pane="0"] ',
  right = '[data-pane="1"] ';
export async function automaticLibrary(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { wait, click, sleep, lib, snap, live, until, input, takes, loadRow } =
    h;
  const shot = async (phase: string) => {
    await wait(
      () => phase !== "empty" || !find("dialog[open]"),
      "ready for image",
    );
    await sleep(620);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      phase + " captured",
    );
  };
  const find = (q: string) => document.querySelector<HTMLElement>(q);
  const close = async () => {
    find(
      'dialog[open] :is([data-id="editor-back"], button[aria-label="Close"])',
    )!.click();
    await wait(() => !find("dialog[open]"), "close dialog");
  };
  const rows = (pane: string) =>
    Array.from(
      document.querySelectorAll<HTMLElement>(pane + ".song"),
      (el) => el.dataset.track,
    );
  const initial = await lib();
  verify(
    !initial.demos.length &&
      !initial.practice?.length &&
      (await takes()).length === 0 &&
      !find(".practiceLists") &&
      !find('[data-source="demo"]'),
    "example in personal profile",
  );
  if (name.startsWith("auto-drop-")) {
    const { checkLinkedDrag } = await import("./track-drag-test");
    await checkLinkedDrag(name.endsWith("review"), notes, h, shot);
    return;
  }
  async function checkEmptyLibrary() {
    verify(
      !initial.songs.length &&
        !initial.catalog?.linked &&
        find(".trackFooter .emptyState"),
      "unclean first launch",
    );
    const shelves = Array.from(
      document.querySelectorAll<HTMLElement>(".shelf"),
    );
    verify(
      shelves.length === 2 &&
        shelves.every((p) => {
          const filter = p
            .querySelector(".filtersButton")
            ?.getBoundingClientRect();
          const bounds = p.getBoundingClientRect();
          return (
            filter &&
            filter.width > 0 &&
            filter.left >= bounds.left &&
            filter.right <= bounds.right
          );
        }),
      "filter missing from one of the panes",
    );
    await shot("empty");
    shelves[0]
      .querySelector<HTMLButtonElement>('[data-id^="show-list-search"]')!
      .click();
    await wait(
      () => shelves[0].querySelector('input[aria-label="Search playlists"]'),
      "find playlist",
    );
    verify(
      !shelves[1].querySelector('input[aria-label="Search playlists"]'),
      "playlist search linked across panes",
    );
    shelves[0]
      .querySelector('input[aria-label="Search playlists"]')!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    for (let i = 0; i < 2; i++) {
      await click("filters-" + i);
      await wait(
        () => shelves[i].querySelector(".filterCard:popover-open"),
        "open pane filter " + i,
      );
      shelves[i].querySelector<HTMLElement>(".filterCard")!.hidePopover();
    }
    await click("mode-0-sampler");
    await click("pad-0-0");
    await wait(() => find(".sampleEditor"), "empty pad opens editor");
    await close();
    await click("mode-0-jump");
    await click("audio-settings");
    await wait(() => find('[data-id="audio-driver"]'), "device settings");
    await shot("devices");
    await click("obs-tab");
    await wait(() => find('[data-id="obs-output"]'), "OBS settings");
    await click("devices-tab");
    verify(find('[data-id="audio-driver"]'), "driver not restored");
    notes.empty = true;
  }
  if (name === "auto-empty") return checkEmptyLibrary();
  const review = name === "auto-review";
  showMissing(true);
  await wait(() => find(left + '[data-source="xml"]'), "linked library", 45000);
  // Only open the fixture's first folder. Expanding arbitrary branches
  // scrolls the virtual tree away from the list this test needs.
  for (const pane of [left, right]) {
    find(pane + ".sourceList")!.scrollTop = 0;
    const folder = await wait(
      () =>
        [
          ...document.querySelectorAll<HTMLElement>(pane + ".sourceBranch"),
        ].find((row) => row.textContent?.trim() === "All nights"),
      "first linked folder",
    );
    if (folder.getAttribute("aria-expanded") === "false") folder.click();
  }
  await wait(
    () =>
      find(right + '[data-source="xml"]') &&
      rows(right).length === 4 &&
      rows(left).length > 4,
    "indexed playlists",
    45000,
  );
  const raw = await lib();
  verify(
    raw.discovery?.database &&
      raw.discovery.files.length &&
      raw.catalog?.linked?.native &&
      raw.native?.records === 18539 &&
      raw.native.lists === 581 &&
      raw.native.missing === 8572,
    "native source did not take priority over XML",
  );
  verify(
    raw.songs.length === (review ? 1 : 0),
    "prepared music before first use",
  );
  const first = raw.songs[0]?.id ?? "rb:1";
  verify(
    JSON.stringify(rows(right)) ===
      JSON.stringify([first, "rb:2", first, "rb:18539"]),
    "playlist occurrences or unavailable entry dropped",
  );
  verify(find(right + ".song.missing"), "missing file was playable");
  notes.index = raw.native;
  notes.firstVisible = rows(left).length;
  const tracks = find(left + ".songs")!;
  const rowHeight = find(left + ".song")!.offsetHeight;
  // Jump beyond the rendered window. The browser must not add a second
  // scroll adjustment as the virtual list replaces its spacer and rows.
  tracks.scrollTop = 100 * rowHeight;
  await wait(
    () => !find(left + '.song[aria-posinset="1"]'),
    "virtual track window advanced",
  );
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  verify(
    Math.abs(tracks.scrollTop - 100 * rowHeight) <= 1 &&
      find(left + '.song[aria-posinset="101"]'),
    "track window jumped after scrolling",
  );
  tracks.scrollTop = 0;
  await wait(
    () => find(left + '.song[aria-posinset="1"]'),
    "return to first track",
  );
  notes.domRows = document.querySelectorAll(".playlistItem").length;
  verify(
    Number(notes.domRows) < 130,
    "playlist tree rendered offscreen buttons",
  );
  const tree = find(left + ".sourceList")!;
  tree.scrollTop = tree.scrollHeight;
  await wait(
    () => !find(left + 'button[data-source="rk-list-1"]'),
    "scroll past all playlists",
  );
  tree.scrollTop = 0;
  await wait(
    () => find(left + 'button[data-source="rk-list-1"]'),
    "return to first list",
  );
  const repeated = Array.from(
    document.querySelectorAll<HTMLElement>(right + ".song"),
  );
  repeated[2].click();
  await wait(
    () => repeated[2].classList.contains("selected"),
    "select second occurrence",
  );
  verify(
    !repeated[0].classList.contains("selected"),
    "selected wrong repeated track",
  );
  notes.readyMs = performance.now();
  if (!review) await shot("library");
  await loadRow(0, first, left);
  const state = await until(
    "local track opens",
    (s) => !!s.view.board.decks[0].length,
  );
  const d = state.view.board.decks[0];
  verify(
    !d.playing && d.marks.bpm === 174 && /^[0-9a-f]{64}$/i.test(d.id),
    "wrong audio identity or unrequested start",
  );
  notes.first = d.id;
  await wait(
    () =>
      rows(left).includes(d.id) &&
      rows(right).filter((id) => id === d.id).length === 2,
    "identity in both panes",
  );
  const resolved = await lib();
  verify(
    resolved.songs.length === 1 &&
      resolved.songs[0].artist === (review ? "Night line" : "Line"),
    "wrong metadata or too many files opened",
  );
  if (!review) {
    await click("play0");
    await until("playing", (s) => s.view.board.decks[0].playing);
    await click("play0");
    await until("stopped", (s) => !s.view.board.decks[0].playing);
    await live(0, "seek", 6 * 48000);
    await until("cue frame", (s) => s.view.board.decks[0].pos === 6 * 48000);
    await click("edit0");
    await click("points0");
    await click("new-marker");
    await wait(() => find('[data-id="marker-name"]'), "name");
    input(
      document.querySelector<HTMLInputElement>('[data-id="marker-name"]')!,
      "My cue",
    );
    await click("store-cue");
    (await wait(() => find('[data-cue^="mine-"]'), "own cue"))!.click();
    await click("type-hot");
    await click("assign-0");
    await wait(
      () => find('[data-id="assign-0"][aria-pressed="true"]'),
      "assigned pad",
    );
    await click("show-rb-skip");
    await click("visibility-rb-skip");
    await wait(() => find('[data-cue="rb-skip"].mutedCue'), "hidden cue");
    await close();
    await click("xml");
    await wait(() => find('[data-id="xml-count"]'), "collection summary");
    await shot("connected");
    await click("follow-source");
    await wait(
      async () => (await lib()).catalog?.source_paused,
      "pause source",
    );
    await click("follow-source");
    await wait(
      async () => !(await lib()).catalog?.source_paused,
      "resume source",
    );
    await close();
  } else {
    await click("edit0");
    await click("points0");
    await wait(
      () => find(".cueList")?.textContent?.includes("Next phrase"),
      "automatic refresh",
    );
    verify(
      find(".cueList")?.textContent?.includes("My cue") &&
        find('[data-cue="rb-skip"].mutedCue'),
      "cue layers lost",
    );
    await shot("current");
    await close();
    await click("mode-0-hot");
    await click("pad-0-0", true);
    await until(
      "local pad priority",
      (s) =>
        !s.view.board.decks[0].playing &&
        s.view.board.decks[0].pos === 6 * 48000,
    );
    await click("xml");
    await click("source-change");
    await click("choose-xml");
    await wait(
      () => find(".sourceTitle")?.textContent?.includes("XML collection"),
      "custom XML",
    );
    verify(!(await lib()).native, "old index still active");
    await click("source-change");
    await click("use-native");
    await wait(
      () =>
        find(".sourceTitle")?.textContent?.includes("Local collection") &&
        rows(right).length === 4,
      "default library again",
      30000,
    );
    await close();
    // Another collection forgets which file a row opened. The DJ's cues belong
    // to the file, so they are there again once the row is loaded.
    await loadRow(1, rows(right)[0]!, right);
    await until("same file again", (s) => s.view.board.decks[1].id === d.id);
    await wait(
      () => rows(right)[0] === d.id && rows(right)[2] === d.id,
      "exact edits after returning to library",
    );
    verify(
      (await lib()).catalog?.local[d.id]?.cues.some((c) => c.name === "My cue"),
      "lost own cue after returning to library",
    );
    find(left + '[data-source="rk-list-1"]')!.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
      }),
    );
    await click("duplicate-list");
    await click("save-list");
    const copy = await wait(
      async () => (await lib()).catalog?.playlists[0],
      "playlist copied",
    );
    verify(
      copy.ids.length === 3 &&
        copy.ids[0] === d.id &&
        copy.ids[2] === d.id &&
        copy.ids[1] !== d.id,
      "incomplete copy of an unprepared list",
    );
    notes.copy = copy.ids;
    const before = (await snap()).view.board.decks[0];
    verify(
      before.id === d.id && !before.playing,
      "changed source affected deck",
    );
  }
}
