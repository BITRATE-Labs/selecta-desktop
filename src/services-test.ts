import { type BuildInfo, send } from "./api";
import { getVrdexProfile, showVrdexPictures } from "./vrdex-data";
import type { harness } from "./trial";
function check(value: unknown, label: string): asserts value {
  if (!value) throw Error(label);
}
const el = (id: string) =>
  document.querySelector<HTMLInputElement>('[data-id="' + id + '"]')!;
export async function servicesTest(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { wait, until, click, lib, input, sleep } = h;
  const build = await send<BuildInfo>("build");
  notes.build = build;
  const photo = async (phase: string) => {
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      "picture " + phase,
      22000,
    );
  };
  const local = await lib();
  const order = [local.demos[0], local.demos[1], local.demos[0]];
  const saved = async () =>
    (await lib()).catalog?.playlists.find((p) => p.name === "Practice pair");
  const restored = async () => {
    const list = await saved();
    check(
      list && JSON.stringify(list.ids) === JSON.stringify(order),
      "ordered playlist occurrences",
    );
    notes.playlist = list;
  };
  const open = async (menu: string, panel: string) => {
    await click("menu-" + menu);
    await click(panel + "-open");
  };
  if (name === "connections-review") {
    await restored();
    check(
      getVrdexProfile()?.slug === "oxide-cloud" && showVrdexPictures(),
      "linked profile on restart",
    );
    await open("Session", "vrdex");
    await click("vrdex-person");
    await click("vrdex-remove");
    await click("vrdex-pictures");
    await click("vrdex-done");
    check(!getVrdexProfile() && !showVrdexPictures(), "remove profile");
    await click("room");
    check(!el("share-profile"), "removed profile attached again");
    await click("enter-room");
    const next = await until(
      "no profile",
      (s) => s.room?.online && s.room.group?.people.length === 1,
    );
    check(!next.room?.group?.people[0].profile, "second room kept profile");
    notes.removed = true;
    await click("leave-room");
    return;
  }
  const state = await send<{ lab: boolean; configured: boolean }>("selecta", {
    op: "status",
  });
  check(state.configured && state.lab, "isolated fixture required");
  check(
    !getVrdexProfile() && !showVrdexPictures(),
    "unexpected profile default",
  );
  await open("Library", "selecta");
  await click("selecta-shared");
  await click("selecta-open-0");
  await wait(() => el("selecta-save")?.matches(":enabled"), "playlist preview");
  notes.preview = el("selecta-count").innerText;
  await photo("playlist");
  await click("selecta-waiting");
  await photo("unresolved");
  await click("selecta-beatport");
  await click("bp-tab-account");
  await wait(() => el("bp-open-downloads"), "local Beatport options");
  check(
    !el("bp-connect") &&
      document.querySelector(".bpDeveloper summary")?.textContent ===
        "Configure sign-in",
    "unconfigured sign-in is clearly labeled",
  );
  await photo("local-beatport");
  await click("bp-tab-local");
  await click("bp-locate");
  await click("bp-link");
  await wait(() => el("bp-unlink"), "local copy linked to Beatport");
  await click("bp-done");
  await wait(
    () => el("selecta-count")?.textContent === "4 ready",
    "linked Selecta occurrence in place",
  );
  await send("beatport", { op: "unlink", track: "7001234" });
  await click("selecta-open-0");
  await wait(
    () => el("selecta-count")?.textContent === "3 ready",
    "unlinked platform reference stays visible",
  );
  await click("selecta-waiting");
  await click("selecta-beatport");
  await click("bp-auto");
  await click("bp-choose-linked");
  await click("bp-link");
  await wait(
    () => el("bp-unlink") && !el("bp-choose-linked"),
    "confirm an existing recording for Selecta",
  );
  await click("bp-done");
  await wait(
    () => el("selecta-count")?.textContent === "4 ready",
    "existing recording accepted in place",
  );
  await send("beatport", { op: "unlink", track: "7001234" });
  await click("selecta-open-0");
  await wait(
    () => el("selecta-count")?.textContent === "3 ready",
    "unlinked existing recording",
  );
  notes.beatport = { afterLink: 4, afterUnlink: 3, afterChoosingExisting: 4 };
  await click("selecta-all");
  await click("selecta-save");
  await wait(() => el("selecta-saved"), "playlist saved");
  await restored();
  let denied = false;
  try {
    await send("selecta_apply", {
      name: "Practice pair",
      source: "playlist-a",
      revision: 7,
      ids: [order[0]],
      expected: [order[1]],
    });
  } catch {
    denied = true;
  }
  check(denied, "stale local update overwrote playlist");
  notes.staleBlocked = denied;
  await restored();
  await click("selecta-done");
  await open("Library", "selecta");
  await click("selecta-shared");
  await click("selecta-open-0");
  await wait(
    () => el("selecta-name")?.value === "Practice pair",
    "reopen exact list",
  );
  await click("selecta-disconnect");
  check(
    !(await send<{ configured: boolean }>("selecta", { op: "status" }))
      .configured,
    "disconnect",
  );
  await photo("connect");
  document
    .querySelector<HTMLButtonElement>('dialog button[aria-label="Close"]')!
    .click();
  await sleep(110);
  await open("Session", "vrdex");
  input(el("vrdex-input"), "practice-lagoon");
  await click("vrdex-find");
  await wait(() => el("vrdex-lineup"), "lineup");
  check(el("vrdex-lineup").innerText.includes("Crystal Step"), "lineup labels");
  check(
    el("vrdex-copy-pc") && el("vrdex-copy-quest"),
    "published media buttons",
  );
  notes.lineup = el("vrdex-lineup").innerText;
  await photo("event");
  await click("vrdex-person");
  input(el("vrdex-input"), "oxide-cloud");
  await click("vrdex-find");
  await wait(() => el("vrdex-use"), "DJ preview");
  check(
    !el("vrdex-avatar") && el("vrdex-initials"),
    "unexpected image on join",
  );
  await click("vrdex-pictures");
  await wait(() => el("vrdex-avatar")?.matches("img"), "image");
  check(
    !(await send<string>("vrdex_picture", {
      slug: "oxide-cloud",
      id: "different-person",
    })),
    "recycled slug",
  );
  await click("vrdex-use");
  await photo("profile");
  await click("vrdex-sets");
  check(
    el("vrdex-handle")?.value === "oxide-cloud" && !el("vrdex-gigs-result"),
    "explicit sandbox lookup",
  );
  await click("vrdex-gigs");
  await wait(() => el("vrdex-gig-practice-lagoon"), "scheduled public event");
  check(!el("vrdex-gig-cancelled"), "cancelled event");
  await click("vrdex-gig-practice-lagoon");
  await wait(() => el("vrdex-review-slot-1"), "verified performer credit");
  const sharedRows = el("vrdex-slots").querySelectorAll("li").length;
  check(
    sharedRows === 1 &&
      el("vrdex-slots").innerText.includes("Otter Deck") &&
      !el("vrdex-air"),
    "shared credit without assumed live status",
  );
  await photo("my-sets");
  const selection = {
    op: "review",
    slug: "oxide-cloud",
    profileId: "person-0101",
    event: "practice-lagoon",
    eventId: "event-001",
    setId: "slot-1",
    credits: ["person-0101", "person-0102"],
  };
  let staleRejected = 0;
  for (const change of [
    { profileId: "person-0103" },
    { eventId: "different" },
    { setId: "slot-2" },
    { credits: ["person-0101", "someone-else"] },
  ]) {
    try {
      await send("vrdex_sets", { ...selection, ...change });
    } catch {
      staleRejected++;
    }
  }
  check(
    staleRejected === 4,
    "reject stale performer, event, set and shared credit",
  );
  await click("vrdex-refresh");
  await wait(() => el("vrdex-review-slot-1"), "refresh set choices");
  await click("vrdex-review-slot-1");
  const setUrl = await wait(
    () => el("vrdex-opened")?.innerText,
    "validated sandbox set link",
  );
  check(
    setUrl ===
      "https://sandbox.vrdex.net/phantom-ridge/events/practice-lagoon#set-slot-1",
    "specific public event row",
  );
  notes.setReview = {
    url: setUrl,
    staleRejected,
    sharedRows,
    observation: !!el("vrdex-air"),
  };

  await click("vrdex-done");
  await click("room");
  const testInvite =
    "selecta2/127.0.0.1:1/" +
    "00".repeat(32) +
    "/" +
    "00".repeat(16) +
    "/" +
    (build.network.major + 1) +
    ".0-0";
  document.querySelector<HTMLButtonElement>('[data-room-tab="join"]')!.click();
  await sleep(100);
  input(el("enter-invite"), testInvite);
  await click("enter-room");
  const failure = await wait(
    () => document.querySelector("dialog [role=alert]")?.textContent,
    "version recommendation",
  );
  check(
    failure.includes("newer Selecta") && (await h.snap()).room?.role === "solo",
    "incompatible invite altered local set",
  );
  notes.incompatible = failure;
  await photo("incompatible");
  document.querySelector<HTMLButtonElement>('[data-room-tab="room"]')!.click();
  await sleep(120);
  check(el("share-profile")?.checked, "chosen profile attach");
  input(el("dj-name"), "Practice DJ");
  await click("enter-room");
  const joined = await until(
    "profile through clock",
    (s) =>
      s.room?.online &&
      s.room.group?.people[0]?.profile?.slug === "oxide-cloud",
  );
  const dj = joined.room!.group!.people[0];
  check(
    dj.name === "Practice DJ" &&
      dj.access === "owner" &&
      dj.build.app === build.app,
    "independent identity and release",
  );
  const url = await wait(
    () =>
      document.querySelector<HTMLImageElement>(".people .djAvatar img")
        ?.naturalWidth,
    "room image",
  );
  check(url > 0, "missing portrait");
  await wait(
    () =>
      document.querySelector<HTMLImageElement>(
        'header [data-id="room"] [data-hint="Practice DJ"] img',
      )?.naturalWidth,
    "shared portrait in the title bar",
  );
  notes.room = {
    app: dj.build.app,
    network: dj.build.network,
    profile: dj.profile,
    width: url,
  };
  document.querySelector<HTMLElement>(".connection summary")!.click();
  await sleep(180);
  check(
    el("room-network").innerText ===
      build.network.major + "." + build.network.minor,
    "network detail",
  );
  await photo("linked");
  await click("leave-room");
  await until("offline", (s) => s.room?.role === "solo");
}
