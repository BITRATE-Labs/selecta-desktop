// Deleting messages in DJ chat, and the menu on a name in it. The room here
// answers as the clock would: it decides, and every desk waits for it.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
import { controls } from "../web/cdp.mjs";

const { e, call, key, size, navigate, install, until, shot, edge, dispose } =
  await openDesk("chat-menus");
const { click } = controls(edge.page);
const mouse = async (selector, button = "left", modifiers = 0) => {
  await until("!!q(" + JSON.stringify(selector) + ")?.offsetWidth");
  const [x, y] = await e(
    "(()=>{const b=q(" +
      JSON.stringify(selector) +
      ").getBoundingClientRect();return [b.x+Math.min(b.width/2,40),b.y+b.height/2]})()",
  );
  await call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  for (const type of ["mousePressed", "mouseReleased"])
    await call("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button,
      modifiers,
      buttons: type === "mousePressed" ? (button === "right" ? 2 : 1) : 0,
      clickCount: 1,
    });
};
const line = (n) => '[data-line="' + n + '"]';
const text = (n) => line(n) + " bdi + bdi";
const name = (n) => line(n) + " bdi";
const menu = ".chatOptions";
const items = () =>
  e(
    '[...document.querySelectorAll(".chatOptions button")].map(b=>b.textContent.trim())',
  );
const closed = () => until("!q('.chatOptions')");
const open = () => until("!!q('.chatOptions button')");
try {
  await install(
    mock +
      `
    window.q=s=>document.querySelector(s);
    joinRoom();
    window.g=snap.room.group;
    window.refresh=()=>{snap.token++;dispatchEvent(new Event("desk-changed"))};
    window.changes=[];
    const friend=g.people[1];
    g.people.push({...friend,role:"dj-3",name:"Friend"},{...friend,role:"dj-4",name:"Mira",contact:"card-4"});
    g.visits=[{kind:"created",name:"Me",listener:false,at_ms:1.7e12}];
    Object.assign(g.settings,{reactions:true,annotations:true,chat_and_pins:true});
    g.annotations=[];
    g.chat=[];
    window.chat=(role,text)=>{const id=(g.chat.at(-1)?.id??0)+1;g.chat.push({id,role,text,message:id*1000});refresh()};
    window.remove=(id,by)=>{const l=g.chat.find(l=>l.message===id);l.text="";l.deleted=by;refresh()};
    const inner=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
      const r=a?.req;
      if(r?.cmd==="annotate"){
        if(r.message.kind==="delete_chat")remove(r.message.id,"dj-1");
        else chat("dj-1",r.message.text);
        return null;
      }
      if(r?.cmd==="manage"&&r.change.target){changes.push(r.change);return null}
      return inner(cmd,a);
    };
  `,
  );
  await size(1300, 800);
  await navigate("library=40");
  await until("!!q('.chatDock [data-id=chat-menu]')");
  // The rest starts with the chat in the smiley menu.
  await click('[data-id="chat-menu"]');
  await until("!q('.chatDock')");
  const dot = "q('[data-id=reactions-menu]').hasAttribute('data-unread')";

  // A deleted message takes its popup and its dot along.
  await e('chat("dj-2","Take it back")');
  await until(dot + " && q('.chatNotice')?.textContent.includes('back')");
  await e('remove(1000,"dj-2")');
  await until("!" + dot + " && !q('.chatNotice')");
  for (const [role, words] of [
    ["dj-1", "My first idea"],
    ["dj-2", "Bass out at the drop"],
    ["dj-3", "Same name, someone else"],
    ["dj-1", "My second idea"],
    ["dj-4", "Four more bars"],
  ])
    await e(`chat("${role}",${JSON.stringify(words)})`);
  await click('[data-id="reactions-menu"]');
  await until("!!q('.djLog')");
  assert.equal(
    await e(`q('${line(1)}').innerText.trim()`),
    "Friend · DJ 2 Message deleted",
  );

  // My own goes at once, from the menu or the button.
  await mouse(text(2), "right");
  await open();
  assert.deepEqual(await items(), ["Delete"]);
  await shot("message-menu");
  await key("Escape");
  await closed();
  assert.ok(await e("q('#room-reactions').matches(':popover-open')"));
  await mouse(text(2), "right");
  await click('[data-id="delete-chat"]');
  await until("g.chat[1].deleted==='dj-1'");
  await closed();
  await mouse(line(5) + " [data-id=delete-message]");
  await until(
    `q('${line(5)}').innerText.trim()==="You Message deleted" && !q('${line(5)} button')`,
  );
  // Someone else's asks once. Shift skips that.
  await mouse(line(3) + " [data-id=delete-message]");
  await until("!!q('[data-id=confirm-delete-message]')");
  assert.equal(await e("g.chat[2].deleted"), undefined);
  await shot("confirm-delete");
  await click('[data-id="confirm-delete-message"]');
  await until(
    `q('${line(3)}').innerText.trim()==="Friend · DJ 2 Message deleted by you"`,
  );
  await mouse(text(6), "right");
  await click('[data-id="delete-chat"]');
  await until("!!q('[data-id=confirm-delete-message]')");
  await click(menu + " .roomButtons button");
  await closed();
  await mouse(line(6) + " [data-id=delete-message]", "left", 8);
  await until("g.chat[5].deleted==='dj-1'");
  await e('remove(4000,"dj-4")');
  await until(`q('${line(4)}').innerText.includes("deleted by Mira")`);
  assert.ok(!(await e("q('.djLog').innerText.includes('idea')")));
  await shot("deleted");

  // The menu acts on the person who wrote it, not on the name.
  await e('chat("dj-2","Two of us");chat("dj-3","are called that")');
  await until(`!!q('${name(8)}')`);
  await mouse(name(8), "right");
  await open();
  assert.deepEqual(await items(), [
    "Nickname",
    "Make moderator",
    "Remove from room…",
  ]);
  await shot("name-menu");
  await click('[data-command="grant"]');
  await click('[data-id="confirm-grant"]');
  await until("changes.length===1 && !q('dialog[open]')");
  assert.deepEqual(await e("changes[0]"), {
    action: "grant",
    target: "dj-3",
    expected: "member",
  });
  const show = async () => {
    if (!(await e("q('#room-reactions').matches(':popover-open')")))
      await click('[data-id="reactions-menu"]');
    await until(`!!q('${name(8)}')?.offsetWidth`);
  };
  await e('g.people[2].access="moderator";refresh()');
  await show();
  await mouse(name(8), "right");
  await open();
  assert.deepEqual(await items(), [
    "Nickname",
    "Remove moderator role",
    "Remove from room…",
  ]);
  await click('[data-command="remove"]');
  await until("!!q('dialog:modal [data-id=confirm-remove]')");
  await shot("remove-dj");
  await click('[data-id="confirm-remove"]');
  await until("changes.length===2 && !q('dialog[open]')");
  assert.deepEqual(await e("changes[1]"), {
    action: "remove",
    target: "dj-3",
    expected: "moderator",
  });
  // Someone who left keeps their name, and only a nickname makes sense.
  await e("g.people.splice(2,1);refresh()");
  await show();
  await mouse(name(8), "right");
  await open();
  assert.deepEqual(await items(), ["Nickname"]);
  await click('[data-id="chat-nickname"]');
  await until("q('[data-id=room-nickname]')===document.activeElement");
  await call("Input.insertText", { text: "Night shift" });
  await shot("nickname");
  await click('[data-id="nickname-save"]');
  await until(`q('${name(8)}').textContent==="Night shift"`);
  assert.equal(
    await e(`q('${name(7)}').textContent`),
    "Friend",
    "The other one keeps theirs",
  );
  // A member can't touch other people's messages or roles.
  await e('g.people[0].access="member";refresh()');
  await until(`!q('${line(8)} button')`);
  await mouse(text(8), "right");
  await delay(200);
  assert.equal(await e("!!q('.chatOptions')"), false);
  await mouse(name(7), "right");
  await open();
  assert.deepEqual(await items(), ["Nickname"]);
  await key("Escape");
  await closed();
  await mouse(name(6), "right");
  await open();
  assert.deepEqual(await items(), ["Sign in to add a friend", "Nickname"]);
  await key("Escape");
  await closed();
  // A listener can become a DJ, where the owner allows it.
  await e(
    'g.people[0].access="owner";Object.assign(g.people[1],{access:"listener",live:true});refresh()',
  );
  await mouse(name(7), "right");
  await until("!!q('[data-id=deck-access-dj-2]')");
  assert.deepEqual(await items(), [
    "Nickname",
    "Make DJ",
    "Never let ask to DJ…",
    "Remove from room…",
  ]);
  await shot("listener-menu");
  await click('[data-id="deck-access-dj-2"]');
  await until("changes.length===3");
  assert.deepEqual(await e("changes[2]"), {
    action: "deck_access",
    target: "dj-2",
    enabled: true,
  });
  await closed();
  // From the keyboard: into the log, up to a name, open.
  await e('g.people[1].access="member";refresh()');
  await until("q('.djLog').innerText.includes('Friend became a DJ')");
  await e('chat("dj-1","Mine")');
  await until(`!!q('${line(9)} button')`);
  await e("q('.djLog').focus();true");
  await key("ArrowUp");
  assert.ok(await e(`document.activeElement===q('${line(9)} button')`));
  // The name in "became a DJ", then back down and up again.
  for (const [press, at] of [
    ["ArrowUp", "dj-2"],
    ["ArrowDown", undefined],
    ["ArrowUp", "dj-2"],
  ]) {
    await key(press);
    assert.equal(await e("document.activeElement.dataset.person"), at);
  }
  await key("Enter");
  await open();
  assert.ok(await e("q('.chatOptions').contains(document.activeElement)"));
  await key("Escape");
  await closed();
  assert.equal(await e("document.activeElement.dataset.person"), "dj-2");
  // The sidebar has the same menus.
  await click('[data-id="chat-options"]');
  await shot("chat-options");
  await click('[data-id="chat-right"]');
  await until("!!q('.chatDock .djLog')");
  await mouse(name(8), "right");
  await open();
  await shot("docked-menu");
  await key("Escape");
  await closed();
} finally {
  await dispose();
}
