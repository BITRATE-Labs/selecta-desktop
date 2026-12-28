// Real menu, keyboard, form, launch order and handoff with a synthetic native
// host. No profile, storage or credentials outside the temporary browser.
import assert from "node:assert/strict";
import console from "node:console";
import { controls } from "../web/cdp.mjs";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { install, navigate, edge, call, key, e, until, shot, dispose } =
  await openDesk("profiles");
const { click, size } = controls(edge.page);
const fixture =
  mock +
  `
{
  const w=window, api=w.__TAURI_INTERNALS__, ordinary=api.invoke;
  const book={current:"default",items:[{id:"default",name:"Default"},{id:"studio",name:"Club"},{id:"long",name:"X".repeat(48)}]};
  w.pick=q=>document.querySelector(q);
  w.requests=[];
  w.proof=[];
  w.run=ask.get("run");
  const seeded=ask.has("seed"), fresh=ask.has("welcome");
  if(seeded||fresh) {
    w.__SELECTA_WINDOW_SETUP__=true;
    localStorage.removeItem("selecta-setup-v1");
    localStorage.setItem("selecta-drop-offsets-v2","{}");
  }
  if(!seeded&&!fresh) {
    localStorage.setItem("selecta-room-name","Example");
    localStorage.setItem("selecta.gridReviews.v1","{}");
    localStorage.setItem("selecta-playlist-pins","[]");
    localStorage.setItem("private-key","no-copy");
  }
  api.invoke=async(command,args)=>{
    const req=args?.req;
    if(command!=="request"||req.cmd!=="profiles"){
      if(w.proof.length<6) w.proof.push("other");
      return ordinary(command,args);
    }
    w.proof.push(req.action);
    if(req.action==="seed") return {
      prefs:seeded?{"selecta-setup-v1":"done","selecta-room-name":"Example"}:{},
      tracks:{"selecta.gridReviews.v1":"{}"},
    };
    if(req.action==="installed") return null;
    if(req.action==="list") return book;
    w.requests.push(req);
    if(!w.allow) throw Error("Pause the playing decks before switching profiles.");
    return book;
  };
}
`;
const byId = (id) => '[data-id="' + id + '"]';
const press = (id) => click(byId(id));
const showing = '!!document.querySelector(".profileForm")';
const menu = async () => {
  if (!(await e("!!pick('[data-id=\"menu-Profiles\"]')?.offsetWidth")))
    await click(".menuTrigger");
  await press("menu-Profiles");
  await until("!!pick('[data-id=\"profile-open-default\"]')");
};
const ready = async (run, query = "") => {
  await navigate("library=120&run=" + run + "&" + query);
  await until("window.run==='" + run + "' && !!pick('.mixer')");
};
const change = async (text) => {
  await click(".profileName input");
  await call("Input.insertText", { text });
};
const confirm = "profile-confirm";
const blocked =
  'pick(".profileForm [role=alert]")?.textContent.includes("Pause")';
async function dismiss() {
  await key("Escape");
  await until("!(" + showing + ")");
}
async function testMenu(w, h) {
  await size(w, h);
  await menu();
  assert.equal(
    await e("pick('[data-id=\"profile-open-default\"]').ariaChecked"),
    "true",
  );
  assert.ok(
    await e(`[...document.querySelectorAll(".menuList button")].every(b=>{
    const box=b.getBoundingClientRect();return box.x>=0&&box.right<=innerWidth&&b.scrollWidth<=b.clientWidth+1;
  })`),
    "menu width " + w,
  );
  if (w === 1366) await shot("menu");
  await press("profile-copy");
  await until(showing);
  assert.ok(
    await e(
      'pick(".profileForm").hasAttribute("data-agent-secret") && !pick(".profileForm [type=checkbox]").checked',
    ),
  );
  assert.ok(
    await e(
      'pick(".profileForm").scrollWidth<=pick(".profileForm").clientWidth+1',
    ),
  );
  if (w === 1366) await shot("duplicate");
  await dismiss();
}
try {
  await install(fixture);
  await ready("source");
  for (const [w, h] of [
    [1024, 620],
    [1366, 768],
    [1920, 1080],
    [3840, 2160],
  ])
    await testMenu(w, h);
  await size(1440, 900);
  await menu();
  await press("profile-new");
  await until(showing);
  assert.ok(await e('pick(".profileForm [type=submit]").disabled'));
  await change("  New setup  ");
  await press(confirm);
  await until(blocked);
  const fresh = await e("requests.at(-1)");
  assert.equal(fresh.action, "create");
  assert.equal(fresh.name, "New setup");
  assert.equal(fresh.storage, undefined);
  assert.equal(fresh.tracks["selecta.gridReviews.v1"], "{}");
  await dismiss();
  await menu();
  await press("profile-copy");
  await change("Club lights");
  await press(confirm);
  await until(blocked);
  const copy = await e("requests.at(-1)");
  assert.equal(copy.action, "duplicate");
  assert.equal(copy.storage["selecta-room-name"], "Example");
  assert.equal(copy.storage["selecta-playlist-pins"], undefined);
  assert.equal(copy.storage["private-key"], undefined);
  assert.equal(copy.storage["selecta.gridReviews.v1"], undefined);
  await click(".profileForm input[type=checkbox]");
  await press(confirm);
  await until(blocked);
  const lists = await e("requests.at(-1)");
  assert.equal(lists.playlists, true);
  assert.ok(Object.hasOwn(lists.storage, "selecta-playlist-pins"));
  await dismiss();
  await menu();
  await press("profile-open-studio");
  await until(showing);
  await e("window.allow=true");
  await press(confirm);
  await until('requests.at(-1).id==="studio"');
  await key("Escape");
  assert.ok(await e('pick(".profileForm").closest("dialog").open'));
  await e(
    'window.dispatchEvent(new CustomEvent("profiles-blocked",{detail:"A deck started."}))',
  );
  await until(
    'pick(".profileForm [role=alert]")?.textContent==="A deck started."',
  );
  await dismiss();
  await ready("duplicate", "fresh&seed");
  assert.deepEqual(await e("proof.slice(0,2)"), ["seed", "installed"]);
  assert.equal(
    await e('localStorage.getItem("selecta-drop-offsets-v2")'),
    null,
  );
  assert.equal(await e('localStorage.getItem("selecta-room-name")'), "Example");
  assert.ok(await e('!pick(".welcomeName")'));
  await ready("blank", "fresh&welcome");
  await until('!!pick(".welcomeName")');
  assert.deepEqual(await e("proof.slice(0,2)"), ["seed", "installed"]);
  assert.equal(await e('localStorage.getItem("selecta.gridReviews.v1")'), "{}");
  console.log(
    "Fresh welcome, duplicate, independent playlists, launch handoff, switch guards and menus passed.",
  );
} finally {
  await dispose();
}
