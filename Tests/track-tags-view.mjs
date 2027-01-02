import assert from "node:assert/strict";
import process from "node:process";
import { contrast } from "../src/color-value.ts";
import {
  installDesk,
  openWindow,
  viewFixture,
  waitForDesk,
} from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("track-tags-view", process.argv[2]);
const { server, edge, call, e, shot, size } = await openWindow(suite);
const until = waitForDesk(edge, { log: true, picture: "tag-timeout" });
const $ = (q) => `document.querySelector('${q}')`;
const by = (id) => `[data-id="${id}"]`;
const click = async (q) => {
  await until("!!" + $(q));
  await e($(q) + ".click()");
};
const button = (id) => click(by(id));
const set = async (q, value) => {
  const item = $(q);
  await e(
    `(()=>{const el=${item}; Object.getOwnPropertyDescriptor(el.constructor.prototype,"value").set.call(el,${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName==="SELECT"?"change":"input",{bubbles:true}));return true})()`,
  );
};
const first = '[data-pane="0"] ';
const row = (n) =>
  `[...document.querySelectorAll('${first}.song')].find(r=>r.innerText.includes("Night Drive ${n}"))`;
const menu = (n) =>
  e(
    `${row(n)}.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:420,clientY:520}))`,
  );
const mockTags = mock.replace(
  'case "library":',
  `case "track_tags":{
 const old=catalog.track_tags??{revision:0,assigned:{}};
 if(req.revision!==old.revision)throw new Error("Stale tags");
 const assigned=structuredClone(old.assigned);
 for(const {key} of req.tracks)assigned[key]=[...new Set([...(assigned[key]??[]),...req.add])].filter(t=>!req.remove.includes(t));
 const known=req.definitions.map(t=>t.id);
 for(const key in assigned)assigned[key]=assigned[key].filter(t=>known.includes(t));
 catalog.track_tags={definitions:req.definitions,revision:old.revision+1,assigned};
 return catalog.track_tags.revision;
}
case "library":`,
);
try {
  await installDesk(call, mockTags, 1550, 980);
  await call("Page.navigate", {
    url: `http://127.0.0.1:${server.address().port}/index.html?library=5`,
  });
  await until("!!" + row(0));
  await menu(0);
  // The menu opens outside the desk and still has the colors of its decks.
  const decks = await e(`(()=>{
    const hex=c=>"#"+c.match(/[\\d.]+/g).map(v=>(+v).toString(16).padStart(2,"0")).join("");
    return [...document.querySelectorAll(".libraryMenu [data-load] b")].map(b=>{
      const s=getComputedStyle(b);
      return [hex(s.color),hex(s.backgroundColor)];
    });
  })()`);
  assert.equal(decks.length, 4);
  // A clear background reads as eight digits and is never a deck's color.
  for (const [ink, color] of decks)
    assert.ok(color.length === 7 && contrast(ink, color) >= 4.5, color);
  await button("tag-tracks");
  await button("dnb-tags");
  await click('.tagOption [aria-label="Jungle"]');
  await set('input[aria-label="Tag name"]', "Closer");
  await set(
    'select[aria-label="Parent tag"]',
    await e(
      '[...document.querySelector(\'select[aria-label="Parent tag"]\').options].find(o=>o.text==="DnB").value',
    ),
  );
  await button("stage-tag");
  await until("!!" + $('.tagOption [aria-label="Closer"]'));
  await shot("create");
  await button("save-tags");
  await until("!!" + $(first + ".tagChips"));
  assert.ok((await e(row(0) + ".innerText")).includes("Closer"));
  await e(row(0) + ".click()");
  await e(
    row(1) +
      ".dispatchEvent(new MouseEvent('click',{ctrlKey:true,bubbles:true}))",
  );
  await menu(1);
  await button("tag-tracks");
  const tag = '.tagOption [aria-label="Jungle"]';
  await until("!!" + $(tag));
  assert.equal(await e($(tag) + '.getAttribute("aria-checked")'), "mixed");
  await click('.tagOption [aria-label="Liquid"]');
  await shot("mixed");
  await button("save-tags");
  await until(`document.querySelectorAll('${first}.tagChips').length===2`);
  const card = "#filter-pane-0 ";
  await button("filters-0");
  const select = card + 'select[aria-label="Genre"]';
  await until("!!" + $(select));
  const dnb = await e(
    `[...${$(select)}.options].find(o=>o.text==="DnB").value`,
  );
  await set(select, dnb);
  await click(card + by("applyFilters"));
  await until(`document.querySelectorAll('${first}.song').length===2`);
  await button("filters-0");
  await click(card + by("manage-tags"));
  await click('[aria-label="Edit DnB"]');
  await e(
    `[...document.querySelectorAll(".tagForm button")].find(b=>b.textContent.includes("Delete")).click()`,
  );
  await button("delete-tag");
  await size(580, 705);
  await shot("narrow");
  assert.ok(
    await e(
      'document.querySelector(".personalTags").scrollWidth<=document.querySelector(".personalTags").clientWidth+2',
    ),
  );
  await size(1550, 980);
  await button("save-tags");
  await until(`document.querySelectorAll('${first}.song').length>2`);
  assert.equal(
    await e("catalog.track_tags.definitions.some(t=>!!t.parent)"),
    false,
  );
} finally {
  await suite.removeWithRetries(edge, server);
}
