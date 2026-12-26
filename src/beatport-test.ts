import { openLibraries } from "./tree-test";
import { HZ, send } from "./api";
import { callBP, notCached, type Activity } from "./beatport";
import { browse } from "./rekordbox";
import type { harness } from "./trial";

function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw Error(label);
}
const el = (selector: string) => document.querySelector<HTMLElement>(selector);
const button = (id: string) => el('[data-id="' + id + '"]');
export async function testBeatport(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { lib, click, wait, until, snap, sleep, input } = h;
  const state = () => callBP<Activity>("status");
  const view = async () => (await browse(await lib())).beatport!;
  const ready = async (id: string) => (await view()).byId.get(id);
  const idle = async () => {
    const s = await snap();
    check(
      !s.view.board.decks.some((d) => d.playing || d.length) &&
        !s.record &&
        s.room?.role === "solo",
      "Beatport must never load or play automatically",
    );
  };
  const appear = async (selector: string) => wait(() => el(selector), selector);
  const photo = async (phase: string) => {
    await sleep(310);
    await new Promise(requestAnimationFrame);
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      phase,
      22000,
    );
  };
  const menu = async () => {
    await click("menu-Library");
    await click("beatport-open");
    await appear(".bpStudio");
  };
  const choose = async (n: string) => {
    (await appear('[data-bp-track="' + n + '"]')).click();
    await sleep(85);
  };
  const pane = '[data-pane="0"] ';
  const row = (n: string) => appear(pane + '.song[data-beatport="' + n + '"]');
  const activate = async (n: string) =>
    (await row(n)).dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, button: 0 }),
    );
  const login = async () => {
    await click("bp-tab-account");
    check(
      !el('.bpPreferences input[type="password"]') &&
        !/application ID|client ID|register the return/i.test(
          el(".bpPreferences")?.textContent ?? "",
        ),
      "account setup must not request credentials or developer configuration from the WebView",
    );
    check(
      button("bp-connect")?.textContent?.trim() === "Sign in to Beatport",
      "missing sign-in action",
    );
    await click("bp-connect");
    await wait(
      async () => (await state()).account.signed,
      "offline authorization",
    );
  };
  const done = async () => {
    return wait(
      async () => {
        const { task } = await state();
        return !task.active && task.total ? task : null;
      },
      "queue finished",
      24000,
    );
  };
  const list = async () => {
    const v = await view();
    const ids = v.lists.find((p) => p.key === "bp-playlist-92")?.ids;
    check(
      ids &&
        ids.length === 5 &&
        ids[1] === ids[3] &&
        ids[1] !== ids[2] &&
        v.byId.get("100004")?.beatport?.state === "review",
      "saved order and review",
    );
    for (const n of ["100002", "100003"]) {
      const file = v.byId.get(n);
      check(
        file?.privateTrack && !file.unavailable && file.id.length === 64,
        "private local download " + n,
      );
    }
    notes.playlist = ids;
  };
  const start = await state();
  check(
    start.account.lab && !start.account.signed && !start.task.total,
    "only the isolated offline service may run",
  );
  await idle();
  // On a return visit local downloads can appear before the linked source.
  // Require the source snapshot, then check every result without a retry.
  const indexed = await wait(
    async () => (await lib()).native,
    "linked library",
    45000,
  );
  const counts = { matched: 0, review: 0, missing: 0 };
  const index = await view();
  for (const song of index.tracks) {
    const kind = song.beatport?.state;
    if (kind && Object.hasOwn(counts, kind))
      counts[kind as keyof typeof counts]++;
  }
  notes.index = {
    records: indexed.records,
    playlists: indexed.lists,
    tracks: index.tracks.length,
    ...counts,
  };
  if (name === "beatport-sync") {
    await syncAccount(notes, h, {
      state,
      menu,
      login,
      appear,
      photo,
      activate,
    });
    return;
  }
  if (name === "beatport-review") {
    await list();
    check(
      start.purchases?.endsWith("Purchases"),
      "remembered the purchases folder",
    );
    notes.purchase = (await ready("100009"))?.id;
    await menu();
    await click("bp-tab-account");
    await click("bp-inbox-off");
    await wait(
      async () => !(await state()).purchases && !button("bp-inbox"),
      "stop watching purchases",
    );
    notes.stoppedWatching = true;
    await click("bp-done");
    notes.folder = (await ready("100013"))?.id;
    notes.tagged = (await ready("100014"))?.id;
    await openLibraries('[data-source="bp-playlist-92"]');
    (await appear(pane + '[data-source="bp-playlist-92"]')).click();
    await wait(
      () =>
        document.querySelectorAll(pane + '.song[data-beatport="100002"]')
          .length === 2,
      "playlist repeats",
    );
    const pickLocal = async (n: string) => {
      await menu();
      input(
        (await appear('[data-id="bp-library-search"]')) as HTMLInputElement,
        "#" + n,
      );
      return wait(
        () =>
          el('[data-bp-track="' + n + '"][aria-pressed="true"]') &&
          document.querySelectorAll("[data-bp-track]").length === 1
            ? el('[data-bp-track="' + n + '"]')
            : null,
        "select the exact number",
      );
    };
    const doubleClick = (node: HTMLElement) =>
      node.dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, button: 0 }),
      );
    const played = [];
    for (const [i, n] of (["100002", "100001", "100003"] as const).entries()) {
      if (i === 1) {
        const row = await pickLocal(n);
        await wait(
          () => button("bp-load")?.textContent?.includes("Deck 2"),
          "skip the first playing deck",
        );
        doubleClick(row);
        await wait(() => !el(".bpStudio"), "return to live decks");
      } else await activate(n);
      const s = await until(
        "manual deck load " + n,
        (s) => s.view.board.decks[i].length,
      );
      const d = s.view.board.decks[i];
      check(
        !d.playing &&
          (n === "100003"
            ? Math.abs(d.length - 24 * 48000) < 2400
            : d.length === 24 * 48000),
        "loading should wait for Play",
      );
      played.push(d.id);
      await click("play" + i);
      await until(
        "manual play " + n,
        (s) => s.view.board.decks[i].playing && s.view.board.decks[i].pos > 0,
      );
    }
    notes.played = played;
    await pickLocal("100009");
    await wait(
      () => button("bp-load")?.textContent?.includes("Deck 4"),
      "next free deck",
    );
    await photo("bp-direct");
    await click("bp-load");
    await wait(() => !el(".bpStudio"), "return after loading");
    const fourth = (
      await until("load purchase", (s) => s.view.board.decks[3].length)
    ).view.board.decks[3];
    check(
      !fourth.playing && !fourth.starts && fourth.id === notes.purchase,
      "a direct load waits for Play",
    );
    const full = await pickLocal("100013");
    await wait(
      () =>
        button("bp-load")?.matches(":disabled") &&
        button("bp-load")?.textContent?.includes("No free deck"),
      "all four decks are loaded",
    );
    doubleClick(full);
    await sleep(250);
    const allDecks = (await snap()).view.board.decks;
    const actual = allDecks.slice(0, 4);
    check(
      allDecks.slice(4).every((d) => !d.length && !d.starts),
      "hidden decks stay empty",
    );
    check(
      el(".bpStudio") &&
        actual.map((d) => d.id).join() === [...played, fourth.id].join() &&
        actual.every((d, i) => d.starts === (i === 3 ? 0 : 1)),
      "a fifth load does nothing",
    );
    notes.direct = {
      native: played[1],
      purchase: fourth.id,
      fullIgnored: true,
      starts: actual.map((d) => d.starts),
    };
    await click("bp-done");
    await photo("bp-restart");
    return;
  }
  const initial = index;
  check(
    initial.byId.get("100001")?.beatport?.state === "matched" &&
      initial.byId.get("100002")?.unavailable &&
      initial.byId.get("100004")?.beatport?.state === "review",
    "safe initial matches",
  );
  if (name === "beatport-fault") {
    await menu();
    await login();
    await click("bp-tab-local");
    await choose("100002");
    await click("bp-download");
    await click("bp-tab-queue");
    await wait(async () => (await state()).task.bytes > 0, "audio underway");
    await click("bp-pause");
    await done();
    await wait(() => button("bp-resume"), "manual pause");
    const held = await state();
    check(
      !held.task.complete &&
        !held.task.errors.length &&
        held.waiting.join() === "100002",
      "interrupted track stays first",
    );
    await click("bp-resume");
    await wait(async () => (await state()).task.bytes > 0, "resumed bytes");
    notes.paused = true;
    await click("bp-stop");
    const stop = await done();
    check(
      !stop.complete && !stop.errors.length && !(await state()).waiting.length,
      "cancel must leave the deck untouched",
    );
    notes.cancelled = true;
    await callBP("download", {
      tracks: [
        "100007",
        "100009",
        "100010",
        "100018",
        "100019",
        "100020",
        "100021",
        "100022",
        "100005",
        "100003",
      ],
    });
    const task = await done();
    check(
      !task.complete &&
        task.total === 10 &&
        task.errors.length === 9 &&
        task.errors[8].id === "100005",
      "denial, stream-only, wrong ID and incomplete file",
    );
    notes.errors = task.errors;
    await wait(
      () => document.querySelectorAll(".bpFault").length === 9,
      "visible issues",
    );
    await photo("bp-fault");
    check(
      el('[data-issue="100007"]')?.textContent?.includes("Glass Harbor"),
      "failed recording name",
    );
    check(
      !task.errors[1].recording,
      "wrong track metadata shown after ID mismatch",
    );
    await click("bp-resolve-100007");
    await wait(
      () => button("bp-detail")?.textContent?.includes("Glass Harbor"),
      "selected failed recording",
    );
    await click("bp-locate");
    await click("bp-link");
    await wait(() => button("bp-unlink"), "manual recovery saved");
    notes.recovered = (await ready("100007"))?.id;
    await click("bp-tab-queue");
    await wait(
      () => button("bp-fixed-100007"),
      "queue acknowledges local copy",
    );
    check(
      el('[data-issue="100007"]')?.textContent?.includes("Glass Harbor"),
      "the original catalog name survives a link to an untagged file",
    );
    check(
      (await state()).waiting.join() === "100003",
      "denial keeps unattempted files",
    );
    await photo("bp-paused");
    await click("bp-resume");
    const continued = await done();
    check(
      continued.total === 10 &&
        continued.complete === 1 &&
        continued.errors.length === 9,
      "Resume processes just the remaining entry",
    );
    notes.continued = (await ready("100003"))?.id;
    await wait(() => button("bp-retry"), "retry remaining errors");
    await photo("bp-fixed");
    await click("bp-retry");
    const retry = await done();
    check(
      retry.total === 8 &&
        retry.errors.length === 8 &&
        retry.errors.every((e) => e.id !== "100007"),
      "retry excluded the linked copy",
    );
    notes.retried = retry.total;
    await idle();
    return;
  }
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "k",
      code: "KeyK",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  const search = (await appear(".quickFind input")) as HTMLInputElement;
  await wait(() => document.activeElement === search, "focus global search");
  input(search, "Bluebird");
  await wait(
    () => el("#quick-hit-0")?.textContent?.includes("Bluebird"),
    "global result",
  );
  search.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "2",
      code: "Digit2",
      altKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  await appear('[data-id="bp-sign-here"]');
  await click("bp-done");
  const dataTransfer = new DataTransfer();
  const source = await row("100002");
  const drag = { dataTransfer, bubbles: true, cancelable: true };
  source.dispatchEvent(new DragEvent("dragstart", drag));
  (await appear('[data-point="deck1"]')).dispatchEvent(
    new DragEvent("drop", drag),
  );
  source.dispatchEvent(new DragEvent("dragend", drag));
  await appear(".bpDetail");
  check(
    button("bp-detail")?.textContent?.includes("Bluebird"),
    "open the right missing file",
  );
  await idle();
  await photo("bp-library");
  await click("bp-filter-Review");
  await choose("100004");
  await wait(
    () => document.querySelectorAll('[data-id="bp-option"]').length === 2,
    "two different versions",
  );
  await photo("bp-review");
  await send("qa_screen", { width: 1280, height: 720, scale: 1.25 });
  await photo("bp-small");
  check(
    el(".bpStudio")!.scrollWidth <= el(".bpStudio")!.clientWidth + 1,
    "Beatport fits small screen",
  );
  await send("qa_screen", { width: 1920, height: 1080, scale: 1.25 });
  await click("bp-filter-Possible copies");
  await choose("100011");
  const copies = () => [
    ...document.querySelectorAll<HTMLButtonElement>('[data-id="bp-option"]'),
  ];
  await wait(() => copies().length === 2, "two local possibilities");
  check((await ready("100011"))?.unavailable, "no inferred link");
  await photo("bp-options");
  copies()
    .find((b) => b.textContent?.includes("880011"))!
    .click();
  await wait(() => button("bp-proposal"), "different catalog number");
  check(
    button("bp-detail")?.textContent?.includes("#880011") &&
      button("bp-detail")?.textContent?.includes("#100011") &&
      button("bp-link")?.textContent?.includes("Use this edit"),
    "show both catalog numbers",
  );
  await photo("bp-different");
  const audition = (await appear(
    '[data-id="bp-preview-range"]',
  )) as HTMLInputElement;
  const ticket = Number(el(".bpListen")!.dataset.ticket);
  const playing = () =>
    button("bp-preview-play")?.getAttribute("aria-pressed") === "true";
  const previewFrame = () =>
    callBP<number | null>("preview_position", { ticket });
  input(audition, String(8 * HZ));
  await wait(
    () => button("bp-preview-position")?.textContent === "00:08",
    "choose preview start",
  );
  await click("bp-preview-play");
  await wait(playing, "start local audition");
  const at = await wait(async () => {
    const frame = await previewFrame();
    return frame && frame >= 9 * HZ ? frame : null;
  }, "candidate played from chosen time");
  await idle();
  check((await ready("100011"))?.unavailable, "listening made no link");
  await photo("bp-listen");
  await click("bp-preview-play");
  await wait(
    async () => !playing() && (await previewFrame()) === null,
    "stop audition",
  );
  await click("bp-preview-play");
  await wait(playing, "listen again");
  await click("bp-back");
  await wait(
    async () => !el(".bpListen") && (await previewFrame()) === null,
    "going back stops audition",
  );
  notes.audition = { start: 8 * HZ, at, stopped: true, decksEmpty: true };
  copies()
    .find((b) => !b.textContent?.includes("880011"))!
    .click();
  await wait(() => button("bp-proposal"), "renamed copy");
  const selected = Number(el(".bpListen")!.dataset.ticket);
  check(ticket !== selected, "new audition belongs to selected file");
  await click("bp-preview-play");
  await wait(playing, "listen to the renamed version");
  await click("bp-link");
  notes.suggested = await wait(async () => {
    const choice = await ready("100011");
    return choice && !choice.unavailable && choice.id.length === 64
      ? choice.id
      : null;
  }, "confirmed a suggested copy");
  check(
    (await callBP<number | null>("preview_position", { ticket: selected })) ===
      null,
    "link ends audition",
  );
  await idle();
  await click("bp-filter-All");
  await choose("100011");
  await click("bp-unlink");
  await click("bp-unlink-yes");
  await wait(() => button("bp-auto"), "detached suggestion");
  await click("bp-music-folders");
  await click("bp-folder-match");
  const folder = await wait(async () => {
    const t = await ready("100013");
    return t && !t.unavailable ? t : null;
  }, "untagged store filename matched a missing source");
  check(
    folder.privateTrack &&
      folder.title === "Mirror Lake" &&
      folder.artist === "Selecta Lab",
    "recognized only the purchased copy",
  );
  check(
    !(await lib()).songs.some((t) => t.path.endsWith("unrelated.wav")),
    "unrelated audio ignored",
  );
  notes.folder = folder.id;
  const tagged = await ready("100014");
  check(
    tagged?.privateTrack &&
      !tagged.unavailable &&
      tagged.path.endsWith("Night Route.flac"),
    "tagged purchase found without importing staged files",
  );
  notes.tagged = tagged.id;
  check(
    (await ready("100017"))?.beatport?.state === "review",
    "same number with different title needs a decision",
  );
  await choose("100011");
  await click("bp-locate");
  await click("bp-link");
  await wait(() => button("bp-unlink"), "confirmed manual copy");
  const manual = await ready("100011");
  check(manual && !manual.unavailable, "manual copy ready");
  notes.manual = manual.id;
  await click("bp-unlink");
  await click("bp-unlink-yes");
  await wait(() => button("bp-auto"), "unlink");
  check(
    !button("bp-download") && !button("bp-sign-here"),
    "unlinked track waits for an explicit choice",
  );
  check((await ready("100011"))?.unavailable, "detached file stayed separate");
  await idle();
  await login();
  const box = await appear('input[aria-label="Search Beatport catalog"]');
  input(box as HTMLInputElement, "Bluebird");
  await click("bp-search");
  await choose("100002");
  await photo("bp-search");
  input(
    box as HTMLInputElement,
    "https://www.beatport.com/track/copper-fields/100003",
  );
  await click("bp-search");
  await choose("100003");
  await click("bp-tab-lists");
  await click("bp-account-lists");
  (await appear('[data-bp-list="92"]')).click();
  await wait(
    () => document.querySelectorAll('[data-bp-track="100002"]').length === 2,
    "two occurrences",
  );
  const repeats = document.querySelectorAll<HTMLButtonElement>(
    '[data-bp-track="100002"]',
  );
  repeats[1].click();
  await wait(
    () =>
      repeats[1].ariaPressed === "true" && repeats[0].ariaPressed === "false",
    "one highlighted occurrence",
  );
  await click("bp-save");
  await wait(() => button("bp-batch"), "missing files in saved playlist");
  await choose("100001");
  await photo("bp-list");
  check(!(await state()).task.total, "browsing and saving must not download");
  await click("bp-batch");
  check(
    el(".bpConfirm")?.textContent?.includes("2 missing"),
    "skip playing, repeated and review entries",
  );
  await click("bp-batch-yes");
  await click("bp-tab-queue");
  await wait(async () => (await state()).task.bytes > 0, "audio bytes");
  await photo("bp-queue");
  const finished = await done();
  check(
    finished.total === 2 && finished.complete === 2 && !finished.errors.length,
    "download exactly two",
  );
  await list();
  await click("bp-tab-account");
  await photo("bp-settings");
  await click("bp-disconnect");
  await wait(async () => !(await state()).account.signed, "sign out");
  check(
    !(await state()).purchases && (await ready("100009"))?.unavailable,
    "browser files require opt-in",
  );
  await click("bp-inbox-select");
  await wait(() => button("bp-inbox"), "chosen purchases folder");
  const purchase = await wait(
    async () => {
      const t = await ready("100009");
      return t && !t.unavailable ? t : null;
    },
    "browser purchase arrived",
    35000,
  );
  check(
    purchase.privateTrack &&
      purchase.artist === "Side Garden" &&
      purchase.title === "Inside Out",
    "only the intended private purchase was added",
  );
  const files = (await lib()).songs;
  check(
    !files.some(
      (t) => t.path.endsWith("picnic.wav") || t.path.endsWith(".crdownload"),
    ),
    "unrelated and unfinished files ignored",
  );
  check(
    !(await state()).account.signed && (await state()).task.complete === 2,
    "folder matching without account access or downloads",
  );
  notes.purchase = purchase.id;
  await photo("bp-purchases");
  await click("bp-tab-lists");
  const saved = await appear('[data-local-bp-list="bp-playlist-92"]');
  check(
    saved.textContent?.includes("4 of 5"),
    "four ready entries including both repeats",
  );
  await photo("bp-saved");
  const findList = button("bp-find-list") as HTMLInputElement;
  input(findList, "After hours");
  await click("bp-lists-missing");
  const imported = await wait(() => {
    const rows = el(".bpSaved")?.querySelectorAll<HTMLElement>(
      "[data-local-bp-list]",
    );
    return rows?.length === 1 && rows[0].textContent?.includes("Rekordbox")
      ? rows[0]
      : null;
  }, "find a playlist in the linked collection");
  imported.click();
  await wait(
    () =>
      el(".bpGroup h3")?.textContent === "After hours" &&
      document.querySelectorAll('[data-bp-track="100002"]').length === 2,
    "both occurrences in the linked playlist",
  );
  await click("bp-back-to-lists");
  (await appear('[data-local-bp-list="bp-playlist-92"]')).click();
  await wait(
    () =>
      el(".bpGroup h3")?.textContent === "Night drive" &&
      document.querySelectorAll("[data-bp-track]").length === 5,
    "offline playlist rows",
  );
  check(
    !button("bp-save") && button("bp-forget"),
    "no disabled Sync while offline",
  );
  notes.offlineLists = {
    ready: 4,
    entries: 5,
    importedRepeats: 2,
    account: false,
  };
  // Simulate the browser's paste event without reading or writing the system clipboard.
  await click("bp-tab-local");
  const paste = (url: string) => {
    const data = new DataTransfer();
    data.setData("text/plain", url);
    const event = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: data,
    });
    check(
      !button("bp-library-search")!.dispatchEvent(event),
      "library accepted link",
    );
  };
  const selection = () => el('.bpRows [aria-pressed="true"]')?.dataset.bpTrack;
  paste("https://www.beatport.com/track/inside-out/100009?utm_source=example");
  await wait(
    () => selection() === "100009" && button("bp-change"),
    "find purchased audio offline",
  );
  paste("https://www.beatport.com/library/playlists/92");
  await wait(
    () =>
      document.querySelectorAll('[data-bp-track="100002"]').length === 2 &&
      el(".bpGroup h3")?.textContent === "Night drive",
    "open saved list with both occurrences offline",
  );
  const localBox = button("bp-library-search") as HTMLInputElement;
  input(localBox, "100002");
  await sleep(70);
  localBox.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    }),
  );
  await wait(
    () => selection() === "100002" && localBox.value === "#100002",
    "exact number in playlist",
  );
  check(
    document.querySelectorAll('[data-bp-track="100002"]').length === 2,
    "lookup preserved the repeats",
  );
  await photo("bp-local-link");
  paste("https://www.beatport.com/track/unknown/987654321");
  await wait(
    () => selection() === "987654321" && button("bp-locate"),
    "unsaved link can be paired locally",
  );
  check(!(await ready("987654321")), "viewing an ID must not add a recording");
  paste("https://www.beatport.com.example.org/track/other/100002");
  await wait(
    () => el(".bpStudio")?.textContent?.includes("Paste a Beatport track"),
    "reject unrelated domain",
  );
  check(
    selection() === "987654321" &&
      !(await state()).account.signed &&
      (await state()).task.complete === 2,
    "pasted links never enqueue or change the provider session",
  );
  notes.links = {
    purchase: "100009",
    playlist: "92",
    repeated: "100002",
    unlinked: true,
    wrongHostRejected: true,
  };
  await click("bp-done");
  await idle();
}

// The account's playlists arrive by themselves after sign-in, while a deck
// plays. All names are generated by Tests/beatport.py.
async function syncAccount(
  notes: Record<string, unknown>,
  h: typeof harness,
  t: {
    state: () => Promise<Activity>;
    menu: () => Promise<void>;
    login: () => Promise<void>;
    appear: (selector: string) => Promise<HTMLElement>;
    photo: (phase: string) => Promise<void>;
    activate: (n: string) => Promise<boolean>;
  },
) {
  const { click, wait, until, snap, lib, sleep } = h;
  const before = (await t.state()).sync.synced;
  const second = !!before;
  await t.activate("100001");
  await until("deck loaded", (s) => s.view.board.decks[0].length);
  await click("play0");
  await until("deck playing", (s) => s.view.board.decks[0].playing);
  const start = await snap();
  // The longest gap between painted frames while the sync runs.
  let worst = 0,
    last = performance.now(),
    sampling = true;
  const frame = (now: number) => {
    worst = Math.max(worst, now - last);
    last = now;
    if (sampling) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  // The same measure with the deck playing and no sync, for comparison.
  await sleep(5000);
  const baseline = worst;
  worst = 0;
  await t.menu();
  const began = performance.now();
  await t.login();
  await click("bp-tab-lists");
  if (!second) {
    await wait(async () => {
      const s = (await t.state()).sync;
      return s.running && s.done >= 3;
    }, "sync underway");
    await t.appear('[data-id="bp-sync"] progress');
    await t.photo("bp-sync-progress");
  }
  const sync = await wait(
    async () => {
      const s = (await t.state()).sync;
      return !s.running && s.synced && s.synced !== before ? s : null;
    },
    "sync finished",
    280000,
  );
  const seconds = (performance.now() - began) / 1000;
  sampling = false;
  const end = await snap();
  const deck = end.view.board.decks[0];
  // The 24-second test track can end during a long sync.
  check(deck.pos > start.view.board.decks[0].pos, "deck kept playing");
  const view = (await browse(await lib())).beatport!;
  notes[second ? "again" : "sync"] = {
    requests: sync.requests,
    done: sync.done,
    total: sync.total,
    skipped: sync.skipped,
    problems: sync.problems.map((p) => p.name),
    seconds: Math.round(seconds * 10) / 10,
    worstFrameMs: Math.round(worst),
    baselineFrameMs: Math.round(baseline),
    late: end.late,
    misses: end.room?.group?.misses ?? 0,
    duringPlay: end.room?.group?.during_play ?? 0,
    lists: Object.fromEntries(
      view.lists
        .filter((l) => /^bp-(playlist|rekordbox)-/.test(l.key))
        .map((l) => [l.key, l.ids.length]),
    ),
    notCached: view.lists.filter(notCached).length,
    warnings: view.lists.filter((l) => l.warning).map((l) => l.key),
  };
  if (second) return;
  await wait(() => document.querySelector("[data-local-bp-list]"), "lists");
  await t.photo("bp-sync-lists");
  await click("bp-tab-account");
  await click("bp-check");
  await wait(
    () =>
      document
        .querySelector('[data-id="bp-check-result"]')
        ?.textContent?.includes("Connection check"),
    "connection check",
  );
  const report = await send<{ text: string }>("diagnostics", {
    action: "preview",
  });
  const diagnostics = JSON.parse(report.text) as {
    beatport: { check: { steps: Record<string, unknown>[] } };
  };
  check(
    !/Generated set|Tone \d|generated-test-only/.test(report.text),
    "names stay out of Diagnostics",
  );
  notes.check = diagnostics.beatport.check.steps.map((s) => ({
    step: s.step,
    status: s.status,
    ok: s.ok,
    rows: s.rows,
    parsed: s.parsed_rows,
    missing: s.missing,
  }));
  await click("bp-done");
  await wait(() => !document.querySelector(".bpStudio"), "panel closed");
  await t.photo("bp-sync-sidebar");
}
