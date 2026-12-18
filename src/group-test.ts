import { send } from "./api";
import { decorate } from "./music";
import type { harness } from "./trial";
function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw Error(label);
}
const el = (id: string) =>
  document.querySelector<HTMLElement>('[data-id="' + id + '"]');
export async function groupTest(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { wait, until, click, lib, snap } = h;
  const status = () =>
    send<{ configured: boolean; lab: boolean; vault: boolean }>("selecta", {
      op: "status",
    });
  const state = await status();
  check(
    state.lab && state.configured && state.vault,
    "isolated Group library required",
  );
  const open = async () => {
    await click("menu-Library");
    await click("selecta-open");
  };
  const photo = async (phase: string) => {
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      phase,
      22000,
    );
  };
  const saved = async () => {
    const data = decorate(await lib());
    const p = data.catalog?.playlists.find((p) => p.name === "Pair set");
    check(
      p?.ids.length === 2 && p.ids[0] === p.ids[1],
      "wrong occurrence order",
    );
    const song = data.songs.find((t) => t.id === p.ids[0]);
    check(
      song?.privateTrack && song.title === "Chimes",
      "missing private exact file",
    );
    notes.playlist = p.ids;
    return song;
  };
  const idle = async () => {
    const s = await snap();
    check(
      s.room?.role === "solo" &&
        !s.room.group &&
        !s.view.board.decks.some((d) => d.length || d.playing),
      "unrequested load, play or room join",
    );
  };
  if (name === "group-review") {
    await open();
    await click("selecta-disconnect");
    await wait(async () => !(await status()).configured, "service disconnect");
    const { id, marks } = await saved();
    await idle();
    await send("control", { change: { op: "select", side: 0, id, marks } });
    const ready = await until(
      "local copy loads",
      (s) => s.view.board.decks[0].id === id && s.view.board.decks[0].length,
    );
    check(!ready.view.board.decks[0].playing, "started on load");
    notes.offlineFrames = ready.view.board.decks[0].length;
    return;
  }
  const before = (await lib()).songs.length;
  await open();
  await click("selecta-groups");
  await click("selecta-group-0");
  await click("selecta-open-0");
  const button = await wait(() => el("selecta-download"), "offer Group audio");
  check(
    button.innerText.includes("1 file") &&
      el("selecta-count")?.textContent === "0 ready",
    "wrong copy count",
  );
  if (name === "group-one") await photo("group-preview");
  await click("selecta-download");
  await wait(
    () => el("selecta-error") || el("selecta-count")?.textContent === "2 ready",
    "transfer result",
  );
  await idle();
  if (name !== "group-one") {
    check(
      el("selecta-error") &&
        !el("selecta-save")?.matches(":enabled") &&
        !el("selecta-download")?.matches(":enabled"),
      "stale transfer could be reused",
    );
    check(
      (await lib()).songs.length === before,
      "failed download leaked into the library",
    );
    notes.blocked = true;
    return;
  }
  check(!el("selecta-error"), "authorized download failed");
  check(
    (await lib()).songs.length === before + 1 && !el("selecta-download"),
    "duplicate or absent copy",
  );
  await photo("group-ready");
  await click("selecta-save");
  await wait(() => el("selecta-saved"), "save Group order");
  await click("selecta-done");
  await saved();
  await idle();
}
