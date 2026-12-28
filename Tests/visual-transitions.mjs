import { controls } from "../web/cdp.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { transitions, glitches } from "../src/shader/scene-mix.ts";

// The dialog rehearses the effects locally. Applying it is one draft edit.
export async function checkTransitions({ suite, desk, open, asked, gpu }) {
  const { edge, expect, same, e, shot, resize } = suite;
  const { click, key } = controls(edge.page);
  const layout = {
    name: "Main",
    size: [1280, 720],
    zones: [
      {
        id: "show",
        rect: [0, 0, 1280, 720],
        inset: 0,
        content: "shader",
        scene: "auto",
      },
    ],
  };
  desk.shows.simple = { layout, revision: 73, fadeMs: 0 };
  desk.library = {};
  desk.savedLayouts = { revision: 0, items: [] };
  const trigger = '[data-agent="visuals.transitions"]';
  const apply = ".vjChoiceActions button:last-child";
  const seen = (action) => asked.filter((v) => v.action === action).length;
  const before = seen("take"),
    director = seen("director");
  const checkbox = '.vjChoices [role="switch"]';
  const pick = (name) =>
    click('.vjChoices [aria-label="Include ' + name + '"]');
  const change = async () => {
    await click(trigger);
    for (const group of ["Scene transitions", "Glitches"])
      await click(
        '.vjChoices [aria-label="' +
          group +
          '"] .vjChoiceHead button:last-child',
      );
    await pick("Shatter");
    await pick("Tile grid");
    await e(`document.querySelector(".vjChoices select").focus()`);
    await key("ArrowDown");
    await e(
      `document.querySelector(".vjChoices label:last-child select").focus()`,
    );
    await key("ArrowDown");
    await expect(
      `document.querySelectorAll('${checkbox}[aria-checked=true]').length===2`,
    );
  };
  await open(1440, 900);
  await click(trigger);
  await expect(
    `document.querySelectorAll('${checkbox}[aria-checked=true]').length===12`,
  );
  if (gpu) {
    for (const [, name] of [...transitions, ...glitches]) {
      await click('.vjChoices [aria-label="Preview ' + name + '"]');
      await expect(
        `document.querySelector(".vjSample span")?.textContent==="${name}"`,
      );
      await expect(
        `document.querySelector(".vjSample canvas").getContext("2d").getImageData(0,0,320,180).data.some((v,i)=>i%4!==3 && v>48)`,
      );
      const first = await e(
        'document.querySelector(".vjSample canvas").toDataURL()',
      );
      // click() already held for 150 ms. Catch the short glitch before it clears.
      await delay(glitches.some(([, label]) => name === label) ? 260 : 800);
      same(
        (await e('document.querySelector(".vjSample canvas").toDataURL()')) !==
          first,
        true,
        "moving preview of " + name,
      );
      if (["Shatter", "Tile grid", "Twin drop"].includes(name))
        await shot("transitions-" + name.split(" ")[0]);
    }
  }
  await resize(760, 400);
  await expect(
    `innerWidth===760 && document.querySelector(".vjChoices").closest("dialog").scrollWidth<=document.querySelector(".vjChoices").closest("dialog").clientWidth+1`,
  );
  await shot("transitions-min");
  await key("Escape");
  await expect('!document.querySelector(".vjChoices")');
  await expect('document.querySelector(".vjDesk").ariaHidden==="false"');
  await resize(1440, 900);
  await change();
  await shot("transitions-selected");
  await click(apply);
  const ready = 'document.querySelector(".vjSwitch .vjTake")?.disabled===false';
  await expect(ready);
  await e(
    '[...document.querySelectorAll(".vjDesk>.vjBar button")].find(b=>b.textContent==="Undo").click()',
  );
  await expect('!document.querySelector(".vjSwitch .vjTake")');
  await click(trigger);
  await expect(
    `document.querySelectorAll('${checkbox}[aria-checked=true]').length===12`,
  );
  await key("Escape");
  await change();
  await click(apply);
  await expect(ready);
  await e(
    '[...document.querySelectorAll(".vjDesk>.vjBar button")].find(b=>b.textContent==="Save draft").click()',
  );
  await expect(
    '[...document.querySelectorAll(".vjDesk>.vjBar button")].some(b=>b.textContent==="Saved")',
  );
  desk.library = asked.findLast((v) => v.action === "save").library;
  const mix = { transitions: [8], glitches: [3], beats: 1, takeBeats: 2 };
  same(desk.library.simple.draft, { ...layout, sceneMix: mix });
  await open(1440, 900);
  await click(trigger);
  await expect(
    `document.querySelectorAll('${checkbox}[aria-checked=true]').length===2`,
  );
  await click(".vjChoiceActions button:first-child");
  await key("Escape");
  same(seen("take"), before);
  same(seen("director"), director);
  same(desk.shows.simple.layout, layout);
  await expect(ready);
  await click(".vjSwitch .vjTake");
  await expect('!document.querySelector(".vjSwitch .vjTake")');
  same(seen("take"), before + 1);
  same(desk.shows.simple.layout.sceneMix, mix);
  same(
    [690, 1000].includes(desk.shows.simple.fadeMs),
    true,
    "two beats at 174 or fallback 120 BPM",
  );
}
