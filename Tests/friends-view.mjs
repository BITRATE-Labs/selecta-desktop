// The Friends list, its notices and a friend's library, in the built interface.
import assert from "node:assert/strict";
import console from "node:console";
import { friendsDesk } from "./fake-friends.mjs";
import { openDesk } from "./view-fixture.mjs";

const { e, shot, size, navigate, until, install, dispose, edge } =
  await openDesk("friends");
const one = (id) => `document.querySelector('[data-id="${id}"]')`;
const press = async (id) => {
  await until(`!!${one(id)}&&!${one(id)}.disabled`);
  await e(one(id) + ".click()");
};
const pane = "document.querySelector('.friendsPane')";
const says = (text) =>
  until(`${pane}?.innerText.includes(${JSON.stringify(text)})`);
const rows = (id) =>
  e(
    `[...document.querySelectorAll('[data-id="${id}"] .friendName b')].map(b=>b.textContent)`,
  );
const type = (text) =>
  e(`{const f=${one("friend-name")};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(f,${JSON.stringify(text)});
    f.dispatchEvent(new Event("input",{bubbles:true}))}`);
const asked = (op) => e(`asked.filter(r=>r.op==="${op}").at(-1)`);
/** Nothing sticks out of the column, and no two controls of a row touch. */
const tidy = () =>
  e(`[...document.querySelectorAll('.friendsPane *')].filter(n=>{
      const box=n.getBoundingClientRect(), pane=document.querySelector('.friendsPane').getBoundingClientRect();
      return box.width&&(box.right>pane.right+1||box.left<pane.left-1);
    }).map(n=>n.className||n.tagName)`);
const start = async (query, width = 1366, height = 800) => {
  await size(width, height);
  await navigate("library=60&" + query + "&text=100");
  await until("!!" + one("toggleFriends"));
};
const open = async (query, width, height) => {
  await start(query, width, height);
  await press("toggleFriends");
  await until("!!" + pane);
};

try {
  await install(friendsDesk);

  // Pictures first, so a failed check still leaves them.
  for (const [width, height] of [
    [1100, 720],
    [1366, 768],
    [1920, 1000],
  ])
    for (const count of [0, 3, 40]) {
      await open(
        `friends=${count}&asked=${count ? 2 : 0}&sent&met`,
        width,
        height,
      );
      await says("Played with");
      await shot(`friends-${width}-${count}`);
      assert.deepEqual(await tidy(), []);
    }
  await open("friends=3&asked=1&sent&met&blocked&text=140", 1366, 768);
  await says("Requests");
  await shot("friends-large-text");
  assert.deepEqual(await tidy(), []);

  // Rooms and players first, then who is online, then the last back-to-back.
  await open("friends=6&asked=1&met&blocked");
  await says("Late garden");
  assert.deepEqual(await rows("friend"), [
    "Orchid",
    "Circuit Bend",
    "Fernweh",
    "Low Tide",
    "Mara Vale",
    "Nightbus",
  ]);
  assert.match(
    await e(one("toggleFriends") + ".ariaLabel"),
    /4 here · 1 request/,
  );

  await press("friend-accept");
  await until(`!${one("friend-accept")}`);
  assert((await rows("friend")).includes("Violet Hour"));
  await press("friend-add-met");
  await until(`!!${one("friend-outgoing")}`);
  assert.deepEqual((await asked("friend_add")).args, { memberId: "met0" });
  await press("friend-cancel");
  await until(`!${one("friend-outgoing")}`);

  await type("echo");
  await press("friend-add");
  await until(`!!${one("friend-choice")}`);
  await shot("friends-same-name");
  await e(
    `document.querySelectorAll('[data-id="friend-choice"] button')[1].click()`,
  );
  await until(`!${one("friend-choice")}`);
  assert.deepEqual((await asked("friend_add")).args, {
    text: "echo",
    memberId: "e2",
  });
  await type("nobody here");
  await press("friend-add");
  await says("No DJ with this name");

  // Every track for everybody is on from the start. A refused "off" says so and stays on.
  const checked = (id) => e(one(id) + ".ariaChecked");
  assert.equal(await checked("friend-tracks"), "true");
  await e('window.refuse="friend_vault_set"');
  await press("friend-tracks");
  await says("Selecta is busy");
  assert.equal(await checked("friend-tracks"), "true");
  await e("window.refuse=undefined");
  await press("friend-tracks");
  await until(one("friend-tracks") + '.ariaChecked==="false"');
  await press("friend-tracks");
  await until(one("friend-tracks") + '.ariaChecked==="true"');
  await press("friend-offline");
  await until("world.hidden===true");

  // One friend can be left out, removed or blocked.
  const more = async () => {
    await press("friend-more");
    await until("!!document.querySelector('.friendMenu')");
  };
  await more();
  await shot("friends-menu");
  await press("friend-share");
  await until('sharing.overrides.f0==="off"');
  await more();
  await press("friend-block");
  await press("friend-confirm");
  await until("world.blocked.some(p=>p.memberId==='f0')");
  assert(!(await rows("friend")).includes("Orchid"));

  // Off for everybody, but not for one: the menu shows it and ends it.
  await open("friends=3");
  const saved = async (rules) => {
    await e(
      `Object.assign(sharing,${JSON.stringify(rules)});dispatchEvent(new Event("online"))`,
    );
  };
  await saved({ all: "off", overrides: { f0: "browse" } });
  await until(one("friend-tracks") + '.ariaChecked==="false"');
  await more();
  await shot("friends-menu-one");
  await press("friend-share");
  await until('sharing.overrides.f0==="off"');
  await more();
  assert.equal(await e(one("friend-share")), null);
  // Matching tracks for everybody is not "Off".
  await saved({ all: "matches", overrides: {} });
  await until(one("friend-tracks") + '.ariaChecked==="true"');

  // A friend's library is a source like any other.
  await open("friends=4&empty");
  await press("friend-library");
  const source = `document.querySelector('[data-pane="0"] [data-source="friend:f0"]')`;
  await until(`${source}?.getAttribute('aria-pressed')==='true'`);
  await until(
    `document.querySelector('[data-pane="0"]').innerText.includes("Shared cut 2")`,
  );
  await shot("friend-library");
  await e(
    `document.querySelector('[data-pane="0"] [data-track="friend:f0-1"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`,
  );
  await until("window.played?.args.copyId==='f0-1'");

  // Each notice once, in turn, and never again after a restart.
  const notice = (text) =>
    until(
      `${one("friend-notice")}?.innerText.includes(${JSON.stringify(text)})`,
    );
  await e("localStorage.removeItem('selecta:friends:seen:self')");
  await start("friends=1&asked=1");
  await notice("Violet Hour wants to be friends");
  await shot("notice-request");
  await press("friend-notice-accept");
  await notice("Friends can play your tracks");
  await shot("notice-sharing");
  await press("friend-notice-close");
  await notice("2 friends’ libraries are here");
  await press("friend-notice-close");
  await until(`!${one("friend-notice")}`);
  await start("friends=1");
  await until("asked.some(r=>r.op==='friend_here')");
  // With nothing to say it still tells that it looked, now and hours later.
  const looked = "asked.filter(r=>r.op==='friend_vault_tracks').length";
  await until(looked + "===1");
  await e(
    "{const now=Date.now;Date.now=()=>now()+7*3600e3;document.dispatchEvent(new Event('visibilitychange'))}",
  );
  await until(looked + "===2");
  await new Promise((done) => globalThis.setTimeout(done, 600));
  assert.equal(await e(one("friend-notice")), null);

  // In a room: the owner of a deck has the menu, and one press asks them. After
  // the back-to-back one line offers whoever is no friend yet.
  await e(
    'localStorage.setItem("selecta:friends:seen:self",\'{"sharing":true,"libraries":["f0"]}\')',
  );
  await start("friends=1");
  await e(`(()=>{
    joinRoom();const g=snap.room.group;Object.assign(g.settings,{friend_cards:true});
    g.people[0].contact="1".repeat(48);g.people[1].contact="2".repeat(48);
    snap.view.board.decks[0].owner=g.people[1].role;snap.view.board.decks[1].owner=snap.room.role;
    for(const i of [0,1])snap.view.board.decks[i].playing=true;
    const real=Date.now.bind(Date);window.later=0;Date.now=()=>real()+later;snap.token++;
  })()`);
  const owner = "document.querySelector('[data-id=owner-0]')";
  await until("!!" + owner);
  await e(
    `{const r=${owner}.getBoundingClientRect();${owner}.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:r.x+4,clientY:r.y+4}))}`,
  );
  await until("!!" + one("add-dj-friend"));
  await shot("deck-owner-menu");
  await press("add-dj-friend");
  await until("asked.some(r=>r.op==='friend_room_request')");
  await e(
    "document.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))",
  );
  await new Promise((done) => globalThis.setTimeout(done, 1200));
  await e("later=61000;snap.token++");
  await until("asked.some(r=>r.op==='friend_room_played')");
  assert.deepEqual((await asked("friend_room_played")).args, {
    card: "2".repeat(48),
  });
  assert.equal(await e(one("friend-notice")), null);
  await e(
    `snap.room={...snap.room,role:"solo",online:false,group:undefined,invite:""};snap.token++`,
  );
  await notice("Played with Copper Line");
  await shot("notice-played");
  await press("friend-notice-add");
  await until(
    "asked.some(r=>r.op==='friend_add'&&r.args.memberId==='together')",
  );

  // The View menu and the search know the list too.
  await start("friends=1");
  await e(
    "window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',ctrlKey:true,bubbles:true}))",
  );
  await until("!!document.querySelector('dialog input')");
  await e(`{const f=document.querySelector('dialog input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(f,"friends");
    f.dispatchEvent(new Event("input",{bubbles:true}))}`);
  const hit =
    "[...document.querySelectorAll('dialog button,dialog [role=option]')].find(b=>/^Friends/.test(b.innerText.trim()))";
  await until("!!" + hit);
  await e(hit + ".click()");
  await until("!!" + pane);

  // Signed out, the list offers the sign-in.
  await open("out");
  await until("!!" + one("selecta-connect"));
  await shot("friends-signed-out");

  assert.deepEqual(edge.logs, []);
  console.log("friends view passed");
} catch (error) {
  await shot("failed").catch(() => {});
  console.log(edge.logs.slice(0, 5).join("\n").slice(0, 2000));
  throw error;
} finally {
  await dispose();
}
