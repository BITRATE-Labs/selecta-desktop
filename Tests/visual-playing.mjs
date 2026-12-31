import { controls } from "../web/cdp.mjs";

// A solo name belongs to the current desk, including when a saved Program
// starts from the broadcast controls before anyone opens Visuals.
export async function checkPlaying({ suite, desk, open, asked, says }) {
  const { edge, e, expect, same, ok, shot } = suite;
  const { click } = controls(edge.page);
  const back = {
    id: "back",
    content: "blank",
    rect: [0, 0, 1280, 720],
    color: "#e6e8ea",
    inset: 0,
  };
  const layout = { name: "Credits", size: [1280, 720], zones: [back] };
  desk.shows = { simple: { layout, revision: 1, fadeMs: 0 } };
  desk.library = {};
  desk.media = [];
  desk.logo = { src: null, on: false, size: 1, mark: true };
  await suite.open(1440, 900);
  const requests = asked.length;
  const actions = (kind) =>
    asked.slice(requests).filter((v) => v.action === kind);
  const rename = (name) =>
    e(`localStorage.setItem("selecta-room-name",${JSON.stringify(name)});
    window.dispatchEvent(new Event("selecta-profile"))`);
  await e('localStorage.setItem("selecta-monitor-venue","simple")');
  await rename("Solo One");
  await open(1440, 900);
  const editor = '[data-agent="visuals.layout"]';
  await click(editor);
  await expect('!!document.querySelector(".vlInspector")');
  same(actions("solo_dj"), []);
  const add = () =>
    e(`[...document.querySelectorAll(".vlList button")]
    .find(b=>b.innerText==="Now playing").click()`);
  same((await says("solo_dj", add)).name, "Solo One");
  const ready = 'document.querySelector(".vlWork .vjTake")?.disabled===false';
  await expect(ready);
  // Sample the first deck's bar on the actual Preview canvas.
  await expect(`(() => {
    const canvas=document.querySelector('.vlScene iframe')?.contentDocument?.querySelector("canvas");
    if(!canvas)return false;
    const [r,g,b]=canvas.getContext("2d").getImageData(canvas.width*.0455,canvas.height*.72,1,1).data;
    return r<120 && g>160 && b>160;
  })()`);
  await shot("playing-preview");
  same((await says("solo_dj", () => rename("Solo Two"))).name, "Solo Two");
  const eye = (verb) => click(`.vlList [aria-label="${verb} layer Playing1"]`);
  same((await says("solo_dj", () => eye("Hide"))).name, "");
  same((await says("solo_dj", () => eye("Show"))).name, "Solo Two");
  same(actions("take").length, 0, "editing stays in Preview");

  await expect(ready);
  const send = () => click(".vlWork .vjTake");
  const take = await says("take", send);
  const layer = take.layout.zones.at(-1);
  same(
    [layer.content, layer.display, layer.titles],
    ["deck", "playing", "audible"],
  );
  ok(!JSON.stringify(take.layout).includes("Solo Two"));
  await expect('!document.querySelector(".vlWork .vjTake")');

  const restored = await says("solo_dj", async () => {
    await suite.open(1440, 900);
    await e('window.dispatchEvent(new Event("stage-change"))');
  });
  same(restored.name, "Solo Two");
  same(await e('!!document.querySelector(".vjDesk:not(.vjHidden)")'), false);
  same(actions("take").length, 1);
  same((await says("solo_dj", () => rename(""))).name, "");
  same((await says("solo_dj", () => rename("Solo Three"))).name, "Solo Three");
  await click('[data-agent="visuals.open"]');
  await expect('!!document.querySelector(".vjVisuals")');
  await click(editor);
  await click('.vlItem:has([aria-label="Hide layer Playing1"]) .vlPick');
  await e(
    `[...document.querySelectorAll(".vlInspector button")].find(b=>b.innerText==="Remove layer").click()`,
  );
  await expect(
    'document.querySelector("dialog[open] p")?.textContent.includes("Playing1")',
  );
  await click("dialog[open] .vlDelete");
  await expect(ready);
  same(desk.shows.simple.layout.zones.length, 2);
  same(actions("solo_dj").at(-1).name, "Solo Three");
  same((await says("solo_dj", send)).name, "");
  await expect('!document.querySelector(".vlWork .vjTake")');
  same(desk.shows.simple.layout.zones.length, 1);
  same(actions("take").length, 2);
}
