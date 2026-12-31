import { controls } from "../web/cdp.mjs";

export async function checkSceneControls({ suite, desk, open, asked, says }) {
  const { edge, e, expect, same, resize, shot } = suite;
  const { click, key } = controls(edge.page);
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
      .filter((v) => ["take", "logo", "listener_link"].includes(v.action));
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
  await choose("startingSoon");
  await choose("waveforms");
  await checked("startingSoon", true);
  await checked("waveforms", false);
  await checked("logo", false);
  await choose("logo");
  await checked("logo", true);
  await expect(
    "!document.querySelector('.vjRow[aria-label=\"Logo\"] input').disabled",
  );
  await choose("ticker");
  await checked("ticker", true);
  await choose("ticker");
  await checked("ticker", false);
  await expect(ready);
  await expect(
    '[...document.querySelectorAll(".vjMix li b")].some(b=>b.textContent==="Starting soon")',
  );
  await sceneList({ suite, desk, click, key });
  // The offer to undo stands over the switches until the mouse has left it.
  await suite.call("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: 5,
    y: 5,
  });
  await expect('!document.querySelector("[data-id=undo]")');
  await click('[data-agent="visuals.layout"]');
  await expect('document.querySelectorAll(".vjSceneControls").length===1');
  await click('[aria-label="Preview Two waves"]');
  await checked("startingSoon", false);
  await checked("waveforms", true);
  await choose("logo");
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
  await shot("scene-list");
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

  // One press puts a scene on air, but never the DJ's face.
  const face = {
    ...{ id: "Face", content: "webcam", inset: 0, overlay: true },
    rect: [900, 40, 320, 180],
  };
  const { revision, items } = desk.savedLayouts;
  desk.savedLayouts = {
    revision: revision + 1,
    items: [
      ...items,
      {
        id: "layout-" + (revision + 1),
        name: "Face",
        venue: "simple",
        layout: { ...live, zones: [base, face] },
      },
    ],
  };
  await open(1366, 768);
  const press = (n) =>
    suite.call("Input.dispatchKeyEvent", {
      type: "keyDown",
      ...{ key: "!", code: "Digit" + n, modifiers: 8 },
    });
  const shown = await says("take", () => press(1));
  same(
    shown.layout.zones.length,
    desk.savedLayouts.items[0].layout.zones.length,
  );
  const before = changes().length;
  await e(
    'window.dispatchEvent(new CustomEvent("visual-action",{detail:"visuals.scene-3"}))',
  );
  await expect(
    'document.querySelector(".vjSwitch .vjTake")?.textContent==="Take & show webcam"',
  );
  same(changes().length, before);
}

/** Add, rename, reorder, duplicate, update and delete, each as the desk hears it. */
async function sceneList({ suite, desk, click, key }) {
  const { e, expect, same, shot } = suite;
  const names = () => desk.savedLayouts.items.map((item) => item.name);
  const shown = (list) =>
    expect(
      `JSON.stringify([...document.querySelectorAll("[data-scene]")].map(b=>b.querySelector(":scope > span:last-of-type").textContent))===${JSON.stringify(JSON.stringify(list))}`,
    );
  const scene = (name) => `[aria-label="Preview ${name}"]`;
  const field = `document.querySelector('[aria-label="Scene name"]')`;
  const type = (text) =>
    e(
      `{const i=${field};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,${JSON.stringify(text)});i.dispatchEvent(new Event("input",{bubbles:true}))}`,
    );
  const menu = async (name, item) => {
    await e(
      `document.querySelector('${scene(name)}').dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:900,clientY:200}))`,
    );
    const button = `[...document.querySelectorAll(".libraryMenu button")].find(b=>b.textContent==="${item}")`;
    await expect(`!!${button}`);
    await e(button + ".click()");
  };
  // What was changed in Preview is kept only when the DJ says so.
  await click('[data-id="update-scene"]');
  await expect('!document.querySelector("[data-id=update-scene]")');
  same(desk.savedLayouts.items[0].layout.zones.length, 5);
  await click("[data-id=undo]");
  await expect('!!document.querySelector("[data-id=update-scene]")');
  same(desk.savedLayouts.items[0].layout.zones.length, 3);

  await click('[data-id="add-scene"]');
  await expect(`${field}?.value==="Scene 2"`);
  await e(`${field}.focus()`);
  await type("Doors");
  await key("Enter");
  await shown(["Two waves", "Doors"]);
  same(desk.savedLayouts.items[1].layout.zones.length, 5);
  await e(`document.querySelector('${scene("Doors")}').focus()`);
  await key("F2");
  await expect(`!!${field}`);
  await type("Never");
  await key("Escape");
  await shown(["Two waves", "Doors"]);
  await expect('document.querySelector(".vjDesk").ariaHidden==="false"');

  await menu("Two waves", "Duplicate");
  await expect(`${field}?.value==="Two waves 2"`);
  await e(`${field}.focus()`);
  await key("Enter");
  await shown(["Two waves", "Two waves 2", "Doors"]);
  await menu("Doors", "Move left");
  await shown(["Two waves", "Doors", "Two waves 2"]);
  await e(`{const from=document.querySelector('${scene("Two waves")}'),to=document.querySelector('${scene("Two waves 2")}'),
    dataTransfer=new DataTransfer(),r=to.getBoundingClientRect();
    from.dispatchEvent(new DragEvent("dragstart",{bubbles:true,dataTransfer}));
    for(const type of ["dragover","drop"])to.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer,clientX:r.right-2,clientY:r.top+4}))}`);
  await shown(["Doors", "Two waves 2", "Two waves"]);
  await shot("scene-list-edit");

  await e(`document.querySelector('${scene("Doors")}').focus()`);
  await key("Delete");
  await shown(["Two waves 2", "Two waves"]);
  await click("[data-id=undo]");
  await shown(["Doors", "Two waves 2", "Two waves"]);
  await menu("Two waves 2", "Delete");
  await shown(["Doors", "Two waves"]);
  same(names(), ["Doors", "Two waves"]);
}
