import { controls } from "../web/cdp.mjs";

export async function checkSceneControls({ suite, desk, open, asked, says }) {
  const { edge, e, expect, same, resize, shot } = suite;
  const { click } = controls(edge.page);
  const base = {
    id: "Picture",
    content: "blank",
    color: "#182537",
    rect: [0, 0, 1280, 720],
    inset: 0,
  };
  const waves = [120, 480].map((y, i) => ({
    id: "Wave" + i,
    content: "waveform",
    rect: [48, y, 1184, 120],
    inset: 0,
    overlay: true,
  }));
  const live = { name: "Base", size: [1280, 720], zones: [base] };
  const layout = { ...live, name: "Pair", zones: [base, ...waves] };
  desk.shows = { simple: { layout: live, revision: 1, fadeMs: 0 } };
  desk.library = {};
  desk.savedLayouts = {
    revision: 1,
    items: [{ id: "layout-1", name: "Two waves", venue: "simple", layout }],
  };
  desk.logo = { src: "made-up.svg", on: false, size: 1, mark: true };
  const start = asked.length;
  const changes = () =>
    asked
      .slice(start)
      .filter((v) =>
        ["take", "layout", "logo", "listener_link"].includes(v.action),
      );
  const control = (id) => `[data-id="scene-${id}"]`;
  const field = (id) => `document.querySelector('${control(id)}')`;
  const checked = (id, value) => expect(`${field(id)}?.checked===${value}`);
  const choose = (id) => click(control(id));
  const ready = 'document.querySelector(".vjSwitch .vjTake")?.disabled===false';
  await e('localStorage.setItem("selecta-monitor-venue","simple")');
  await open(1000, 700);
  // The Director must also fit when there is no layer mixer above it.
  await e('document.documentElement.style.setProperty("--text-scale", "1.5")');
  await expect(
    'document.querySelector(".vjVisuals .vjTile:last-child").getBoundingClientRect().bottom<=document.querySelector(".vjVisuals + .vjRow").getBoundingClientRect().top',
  );
  await e('document.documentElement.style.setProperty("--text-scale", "1")');
  await resize(1366, 768);
  await click('[aria-label="Preview Two waves"]');
  await expect(`${field("room")}.disabled`);
  await checked("waveforms", true);
  await choose("starting-soon");
  await expect(`${field("starting-soon")}.ariaPressed==="true"`);
  await checked("startingSoon", true);
  await checked("waveforms", false);
  await checked("ticker", false);
  await checked("logo", false);
  await choose("logo");
  await checked("logo", true);
  await expect(
    "!document.querySelector('.vjRow[aria-label=\"Logo\"] input').disabled",
  );
  await choose("ticker");
  await checked("ticker", true);
  await checked("startingSoon", true);
  await choose("waveforms");
  await checked("waveforms", true);
  await checked("startingSoon", true);
  await choose("startingSoon");
  await checked("startingSoon", false);
  await checked("ticker", true);
  await choose("starting-soon");
  await checked("waveforms", false);
  await checked("logo", true);
  await expect(ready);
  await expect(
    'document.querySelector(".vjMix li button[aria-pressed=true] b")?.textContent==="Starting soon"',
  );
  await shot("scene-starting-soon");
  await click('[data-agent="visuals.layout"]');
  await expect('document.querySelectorAll(".vjSceneControls").length===1');
  await checked("startingSoon", true);
  await choose("live");
  await checked("startingSoon", false);
  await checked("waveforms", true);
  await checked("logo", true);
  await e(`joinRoom(); snap.room.public_id="a".repeat(64);
    Object.assign(snap.room.group.settings,{listing:"Public",listed:"Listed"});snap.token++`);
  await expect(`!${field("room")}.disabled`);
  await choose("room");
  await checked("room", true);
  await choose("room");
  await checked("room", false);
  await click('[data-agent="visuals.switch"]');
  for (const [w, h] of [
    [1000, 700],
    [1440, 900],
    [1920, 1080],
  ]) {
    await resize(w, h);
    await expect(
      `innerWidth===${w} && [...document.querySelectorAll(".vjSceneControls, .vjSceneControls label, .vjRight")].every(el=>el.scrollWidth<=el.clientWidth+1)`,
    );
  }
  await expect(ready);
  await shot("scene-live");
  same(changes(), [], "The scene stays in Preview until Take");
  const take = await says("take", () => click(".vjSwitch .vjTake"));
  same(take.layout.zones[0], base);
  same(
    take.layout.zones
      .filter((z) => z.content === "waveform")
      .map((z) => z.rect),
    waves.map((z) => z.rect),
  );
  same(changes().length, 1);
}
