import { controls } from "../web/cdp.mjs";
import { publicCode } from "../src/room-link.ts";

// Exercise an existing composition, including a cold reopen and a room switch.
// Only the explicit Take may send an invitation to Program.
export async function checkRoomLayer({
  suite,
  desk,
  open,
  asked,
  says,
  token,
}) {
  const { e, edge, expect, same, ok, shot } = suite;
  const { click, key } = controls(edge.page);
  const start = asked.length;
  const actions = (name) => asked.slice(start).filter((v) => v.action === name);
  const room = "a".repeat(64);
  const code = publicCode(room);
  const base = {
    id: "Picture",
    content: "blank",
    color: "#1b222a",
    rect: [0, 0, 1280, 720],
    inset: 0,
  };
  const layout = { name: "Backdrop", size: [1280, 720], zones: [base] };
  desk.shows = { simple: { layout, revision: 1, fadeMs: 0 } };
  desk.library = {};
  desk.media = [];
  desk.logo = { src: null, mark: true, on: false, size: 1 };
  const editor = '[data-agent="visuals.layout"]';
  const button = ".vlWork .vjTake";
  const ready = 'document.querySelector(".vlWork .vjTake")?.disabled===false';
  const settled = '!document.querySelector(".vlWork .vjTake")';
  const change = "snap.room.public_id='b'.repeat(64);snap.token++";
  const listing = `joinRoom(); snap.room.public_id="a".repeat(64);
    Object.assign(snap.room.group.settings,{listing:"Public",listed:"Listed"});snap.token++`;
  const openDraft = async () => {
    await open(1440, 900);
    await click(editor);
    await expect("!!document.querySelector('[data-id=\"add-room-code\"]')");
  };
  const hasInk = (selector) => `(()=>{
    const c=document.querySelector('${selector}')?.contentDocument?.querySelector("canvas");
    if(!c)return false;
    const data=c.getContext("2d").getImageData(c.width*.036,c.height*.05,c.width*.223,c.height*.13).data;
    return data.some((n,i)=>i%4===0 && n>150);
  })()`;
  await e('localStorage.setItem("selecta-monitor-venue","simple")');
  await openDraft();
  await click('[data-id="add-room-code"]');
  await expect(
    'document.querySelector(\'[data-id="room-code-watch"]\')?.ariaPressed==="true"',
  );
  await expect(hasInk(".vlScene iframe"));
  await e(listing);
  await expect(ready);
  await expect(
    'document.querySelector(".vlInspector").textContent.includes("Apply with Take")',
  );
  await shot("room-code-layer");
  const saved = await says("save", () =>
    e(
      `[...document.querySelectorAll(".vjDesk>.vjBar button")].find(b=>b.textContent==="Save draft").click()`,
    ),
  );
  desk.library = saved.library;
  const draft = saved.library.simple.draft;
  same(draft.zones[0], base);
  same(draft.zones.at(-1).content, "room-code");
  same(actions("take").length, 0);
  same(actions("listener_link").length, 0);
  await e('document.querySelector(".vlWork .vjTake").click()');
  same(actions("listener_link").length, 0);
  const grant = await says("listener_link", () => click(button));
  same(
    [grant.room, grant.code, grant.venue, grant.revision],
    [room, code, "simple", 2],
  );
  await expect(settled);
  same(desk.shows.simple.layout.zones[0], base);
  await e(`{
    const viewer = document.createElement("iframe");
    viewer.id="liveCode";
    viewer.src=location.origin+${JSON.stringify(token)}+"?live=simple";
    viewer.style="position:fixed;bottom:0;opacity:0;pointer-events:none";
    document.body.append(viewer);
  }`);
  await expect(hasInk("#liveCode"));
  await click('[data-id="room-code-join"]');
  await expect(ready);
  same(actions("listener_link").length, 1);
  const join = await says("listener_link", () => click(button));
  same(join.revision, 3);
  same(desk.shows.simple.layout.zones.at(-1).join, true);
  await expect(settled);
  await click('.vlList [aria-label="Hide layer Room code"]');
  await expect(ready);
  await expect("!" + hasInk(".vlScene iframe"));
  await expect(hasInk("#liveCode"));
  await says("take", () => click(button));
  await expect(settled);
  await expect("!" + hasInk("#liveCode"));
  await click('.vlList [aria-label="Show layer Room code"]');
  await expect(ready);
  await says("listener_link", () => click(button));
  await expect(hasInk("#liveCode"));
  const revoke = await says("listener_link", () => e(change));
  same([revoke.venue, revoke.room], ["simple", ""]);
  await expect("!" + hasInk("#liveCode"));
  await e('document.querySelector("#liveCode").remove()');
  await openDraft();
  await e(listing);
  await expect(ready);
  await expect(hasInk(".vlScene iframe"));
  same(actions("listener_link").length, 4);
  const picker = 'document.querySelector(".vjBar select.destinations")';
  await expect(`!${picker}.disabled`);
  await e(`${picker}.focus()`);
  await key("ArrowDown");
  await expect(`${picker}.value==="orbit"`);
  await click('[data-id="add-room-code"]');
  await expect(
    `document.querySelector('.vlList [aria-pressed="true"] span')?.textContent==="Room code"`,
  );
  await expect(ready);
  await shot("room-code-orbit");
  const orbit = await says("listener_link", () => click(button));
  same([orbit.venue, orbit.code], ["orbit", code]);
  same(desk.shows.orbit.layout.zones.at(-1).id, "dmx");
  same(desk.shows.orbit.layout.zones.at(-2).content, "room-code");
  await expect(settled);
  await click(".vlInspector .vlDuplicate");
  await expect(ready);
  same(actions("listener_link").length, 5);
  await says("listener_link", () => click(button));
  same(desk.shows.orbit.layout.zones.at(-1).id, "dmx");
  same(
    desk.shows.orbit.layout.zones.filter((z) => z.content === "room-code")
      .length,
    2,
  );
  const hide = await says("listener_link", () =>
    e('snap.room.group.settings.listed="Hidden"; snap.token++'),
  );
  same([hide.venue, hide.room], ["orbit", ""]);
  await e('localStorage.setItem("selecta-monitor-venue","simple")');
  const data = JSON.stringify([...actions("save"), ...actions("take")]);
  ok(!data.includes(code) && !data.includes(room));
}
