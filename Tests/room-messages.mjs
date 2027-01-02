// Run against the built desk in a disposable profile. The room echoes
// messages as snapshots so clicks still pass through real desk controls.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
import { controls } from "../web/cdp.mjs";

const { e, call, key, size, navigate, install, until, shot, edge, dispose } =
  await openDesk("room-messages");
const { click } = controls(edge.page);
const press = async (id) => {
  await until("!!el(" + JSON.stringify(id) + ")?.offsetWidth");
  // Its neighbours may still move it.
  const at = () =>
    e(
      `Object.values(el(${JSON.stringify(id)}).getBoundingClientRect().toJSON()).join()`,
    );
  for (let was, now = await at(); was !== now; now = await at()) {
    was = now;
    await delay(60);
  }
  await click('[data-id="' + id + '"]');
};
const open = async () => {
  await press("reactions-menu");
  await until(
    '!!document.querySelector("#room-reactions:popover-open")?.style.top',
  );
};
const pin = async () => {
  await open();
  await press("annotate");
  await until('!!document.querySelector(".annotationComposer[open]")');
};
const clickAt = async (x, y, modifiers = 0) => {
  for (const type of ["mousePressed", "mouseReleased"]) {
    // Alt and a short click is a ping.
    if (modifiers && type === "mouseReleased") await delay(450);
    await call("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      modifiers,
      button: "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: 1,
    });
  }
};
const drag = async (
  target,
  { alt = true, shift = false, cancel = false, count = 20 } = {},
) => {
  const [x, y] = await e("bounds(" + JSON.stringify(target) + ")");
  const mouse = (type, dx, dy, modifier) =>
    call("Input.dispatchMouseEvent", {
      type,
      x: x + dx,
      y: y + dy,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      modifiers: modifier ? (shift ? 9 : 1) : 0,
      clickCount: 1,
    });
  await mouse("mousePressed", 0, 0, alt);
  await until(
    'document.querySelector(".roomPen")?.hasAttribute("data-drawing")',
  );
  for (let i = 1; i <= count; i++) {
    const a = (2 * Math.PI * i) / count;
    await mouse("mouseMoved", 65 * Math.sin(a), 45 * (1 - Math.cos(a)), false);
  }
  if (cancel) await key("Escape");
  await mouse("mouseReleased", 0, 0, false);
  await until(
    '!document.querySelector(".roomPen[data-drawing],.roomPen[data-armed]")',
  );
};
const enter = async () => {
  for (const type of ["keyDown", "keyUp"])
    await call("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      ...(type === "keyDown" && { text: "\r" }),
    });
};
try {
  await install(
    mock +
      `
    joinRoom();
    window.g=snap.room.group;
    window.el=id=>document.querySelector('[data-id="'+id+'"]');
    window.messages=[];
    window.refresh=()=>{snap.token++;dispatchEvent(new Event("desk-changed"))};
    Object.assign(g.settings,{reactions:true,annotations:true,chat_and_pins:true,clear_pinned_drawings:true,deck_reactions:true,dj_colors:true,cursors:false});
    g.annotations=[];
    window.ink=()=>g.annotations.filter(d=>d.message.kind==="drawing");
    g.chat=[];
    g.visits=[{kind:"created",name:"Me"},{kind:"joined",name:"Friend"},{kind:"joined",name:"",listener:true}].map((v,i)=>({listener:false,at_ms:1.7e12+i,...v}));
    window.loadFriend=(title,masked)=>{
      const d=snap.view.board.decks[3];
      Object.assign(d,{id:String(++d.rev).padStart(64,"d"),length:48000*300,owner:"dj-2"});
      g.decks[3]={id:d.id,title,masked,artist:"",key:"",frames:d.length,cue:0,drop:0,focus:0,waiting:false,incomplete:false,failed:false,waiting_on:[],prepared:1,pages:1,source:"dj-2",available:[0,d.length]};
      refresh();
    };
    window.logged=()=>[...document.querySelectorAll(".djLog > *")].map(x=>x.textContent.trim());
    window.chat=(role,text)=>{g.chat.push({id:g.chat.length+1,role,text,message:g.chat.length+1});refresh()};
    window.colors=[];
    window.note=(message)=>{g.annotations=[{id:messages.length,role:"dj-2",message}];refresh()};
    window.bounds=selector=>{const b=document.querySelector(selector).getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]};
    const inner=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
      const q=a?.req;
      if(q?.cmd==="react"){
        messages.push(q);
        g.reactions.push({id:messages.length,role:"dj-2",kind:q.kind,deck:q.deck});
        refresh();
        return null;
      }
      if(q?.cmd==="annotate"){
        messages.push(q);
        const m=q.message;
        if(m.kind==="chat")chat("dj-1",m.text);
        else if(m.kind==="drawing"){
          g.annotations.push({id:messages.length,role:m.pinned?"dj-1":"dj-2",message:m});
        }else if(m.kind==="dismiss"){
          g.annotations=g.annotations.filter(d=>d.id!==m.id||d.message.pinned);
        }else if(m.kind==="set_pin"){
          const d=g.annotations.find(d=>d.id===m.id);
          if(d && (d.role==="dj-1"||["owner","moderator"].includes(g.people[0].access))) d.message={...d.message,pinned:m.pinned};
        }else if(m.kind==="clear_drawings"){
          g.annotations=g.annotations.filter(d=>d.message.kind!=="drawing"||(d.message.pinned&&!m.include_pinned)||(!m.all&&d.role!=="dj-1"));
        }else note(m);
        refresh();
        return null;
      }
      if(q?.cmd==="manage"&&q.change.action==="dj_color"){colors.push(q.change);g.people[0].color=q.change.color;refresh();return null;}
      if(q?.cmd==="manage"&&q.change.action==="annotations"){g.settings.annotations=q.change.enabled;refresh();return null;}
      return inner(cmd,a);
    };
  `,
  );
  await size(1550, 900);
  await navigate("library=40&playing");
  await until("!!window.el?.('reactions-menu')");
  // Chat starts beside the library. The menu can hold it too.
  await press("chat-menu");
  await until('!document.querySelector(".chatDock")');
  // Right-click a deck's title bar. Tests/deck-menu-view.mjs has the rest.
  const deckMenu = async (selector) => {
    await click(selector, "right");
    await until('!!document.querySelector("dialog.libraryMenu[open]")');
  };
  await deckMenu(".deck.b .trackInfo h2");
  await shot("react-to-deck");
  await press("react-fire");
  await until("!!document.querySelector('.deckCheer')");
  assert.equal(await e('!!document.querySelector("dialog[open]")'), false);
  const target = { side: 1, id: "2".repeat(64), rev: 1 };
  assert.deepEqual(await e("messages.at(-1).deck"), target);
  assert.ok(
    await e(
      'document.querySelector(".deckCheer").textContent.includes("Deck 2")',
    ),
  );
  await shot("cheer");
  await deckMenu(".deck.b .trackInfo h2");
  await e("snap.view.board.decks[1].rev++;refresh()");
  await until(
    '!document.querySelector("dialog.libraryMenu") && !document.querySelector(".deckCheer")',
  );
  assert.equal(await e("messages.length"), 1);
  await open();
  assert.equal(await e('!!el("react-cut")'), false);
  await press("react-heart");
  await until("messages.length===2");
  assert.equal(await e('"deck" in messages.at(-1)'), false);
  const controlsBefore = await e("sent.length");
  await deckMenu(".deck.b .trackInfo h2");
  await press("react-cut");
  await until('!!document.querySelector(".cutPin")');
  assert.deepEqual(await e("messages.at(-1).message"), {
    kind: "cut",
    deck: { ...target, rev: 2 },
  });
  await shot("cut");
  await e("snap.view.board.decks[1].playing=false;refresh()");
  await until('!document.querySelector(".cutPin")');
  await pin();
  await click('[data-midi="a.play"]');
  await until('el("annotation-text")===document.activeElement');
  await call("Input.insertText", { text: "Around the next drop?" });
  await press("chat-emoji");
  await until(
    'document.activeElement.matches(".chatEmoji input") && !!document.querySelector(".emojiGrid button")',
  );
  await call("Input.insertText", { text: "thumbs up" });
  await click('.emojiTones [aria-label="Medium skin tone"]');
  await click('.emojiGrid [aria-label="thumbs up: medium skin tone"]');
  await until(
    'el("annotation-text").value==="Around the next drop?👍🏽" && el("annotation-text")===document.activeElement',
  );
  await press("chat-emoji");
  await until(
    'document.activeElement.matches(".chatEmoji input") && !!document.querySelector(".emojiGrid button")',
  );
  await key("Escape");
  await until(
    'el("annotation-text")===document.activeElement && !document.querySelector(".chatEmoji:popover-open")',
  );
  await key("Escape");
  await until('!el("annotation-text")');
  assert.equal(await e("messages.length"), 3);
  await pin();
  await clickAt(3, 897);
  await until('el("annotation-text")===document.activeElement');
  await call("Input.insertText", { text: " 🎛️".repeat(160) });
  assert.ok(
    await e(
      'Array.from(el("annotation-text").value).length===120 && el("annotation-send").getBoundingClientRect().bottom<=innerHeight',
    ),
  );
  await key("Escape");
  await pin();
  await click('[data-midi="a.fader"]');
  await until('el("annotation-text")===document.activeElement');
  await call("Input.insertText", { text: "<b>Bring this in</b> " });
  await key("f");
  await key("1");
  await shot("write-at-fader");
  assert.ok(
    await e(
      'Math.abs(el("annotation-send").offsetHeight-el("annotation-text").offsetHeight)<=2 && el("annotation-text").offsetWidth>220',
    ),
    "The short message field gets the width of the popover",
  );
  await enter();
  await until('!!document.querySelector(".notePin") && !el("annotation-text")');
  const msg = await e("messages.at(-1).message");
  assert.equal(msg.text, "<b>Bring this in</b> f1");
  assert.ok(msg.places.length > 1 && msg.places.at(-1)[0] === 0);
  assert.equal(await e('!!document.querySelector(".notePin b")'), false);
  assert.equal(
    await e("sent.length"),
    controlsBefore,
    "Messages never move deck controls",
  );
  for (const w of [1550, 1080, 1300]) {
    await size(w, 800);
    await delay(250);
    const [x, y] = await e("bounds('.notePin')");
    const [fx, fy] = await e("bounds('[data-midi=\"a.fader\"]')");
    assert.ok(
      Math.abs(fx - x) < 2 && Math.abs(fy - y) < 2,
      JSON.stringify({ w, x, y, fx, fy }),
    );
    await shot("at-fader-" + w);
  }
  await e(
    'g.annotations.push({...g.annotations[0],role:"dj-1",id:50});refresh()',
  );
  await until('document.querySelectorAll(".notePin").length===2');
  assert.ok(
    await e(
      '(()=>{const [a,b]=Array.from(document.querySelectorAll(".notePin .pinBody"),el=>el.getBoundingClientRect());return a.bottom<=b.top||b.bottom<=a.top})()',
    ),
    "Two people pointing at the same control can both be read",
  );
  await click('[data-mark="50"] [data-id="pin-annotation"]');
  await until(
    '!!document.querySelector(\'[data-mark="50"] [data-id="unpin-annotation"]\')',
  );
  assert.ok(
    await e(
      '!document.querySelector(\'[data-mark="50"] [data-id="dismiss-annotation"]\')',
    ),
  );
  await e('g.people[0].access="member";refresh()');
  await press("dismiss-annotation");
  await until("g.annotations.length===1 && g.annotations[0].id===50");
  await press("unpin-annotation");
  await until('!!el("dismiss-annotation")');
  await press("dismiss-annotation");
  await until("g.annotations.length===0");
  await e('g.people[0].access="owner";refresh()');
  const beforeDraw = await e("messages.length");
  await drag('[data-midi="a.play"]', { cancel: true });
  assert.equal(await e("messages.length"), beforeDraw);
  await drag('[data-midi="a.fader"]', { count: 150 });
  await until('!!document.querySelector(".sharedInk")');
  assert.equal(
    await e("messages.length"),
    beforeDraw + 1,
    "One message for a whole stroke",
  );
  assert.equal(await e("messages.at(-1).message.kind"), "drawing");
  const drawn = await e("messages.at(-1).message.points.length");
  assert.ok(drawn > 10 && drawn <= 384, drawn + " points");
  assert.ok(await e("messages.at(-1).message.places.length>1"));
  const ink = await e(
    '(()=>{const r=document.querySelector(".sharedInk").getBoundingClientRect();return [r.width,r.height]})()',
  );
  assert.ok(
    Math.abs(ink[0] - 130) < 2 && Math.abs(ink[1] - 90) < 2,
    "The fade covers just the stroke",
  );
  await delay(220);
  await shot("draw-at-fader");
  await open();
  await press("draw");
  await until('!!document.querySelector(".roomPen[data-armed]")');
  await drag('[data-midi="a.play"]', { alt: false });
  await until("messages.length===" + (beforeDraw + 2));
  assert.equal(
    await e("sent.length"),
    controlsBefore,
    "An Alt-drag and a menu drawing leave the decks untouched",
  );
  await press("room");
  await click('[data-manage="dj-2"]');
  await press("room-nickname");
  await call("Input.insertText", { text: "Partner" });
  await press("nickname-save");
  await until(
    'document.querySelector("[data-dj=dj-2] .djName b")?.textContent==="Partner"',
  );
  assert.equal(await e("g.people[1].name"), "Friend");
  assert.equal(
    await e(
      'JSON.stringify([...messages,...sent,...colors]).includes("Partner")',
    ),
    false,
  );
  await click('[data-manage="dj-1"]');
  await until('!!document.querySelector(".roomIdentity .swatches")');
  await click('.roomIdentity button[aria-label="Rose"]');
  await until("g.people[0].color?.[0]===255");
  assert.deepEqual(await e("colors[0]"), {
    action: "dj_color",
    color: [255, 115, 141],
  });
  await shot("my-color");
  await click('.roomIdentity button[aria-label="DJ custom color"]');
  await until('!!document.querySelector(".chooseColor")');
  await click(".chooseColor .colorValues input");
  await e("document.activeElement.select()");
  await call("Input.insertText", { text: "#123456" });
  await click(".chooseColor button[type=submit]");
  await until('!document.querySelector(".chooseColor")');
  await until("colors.length===2");
  assert.deepEqual(await e("colors.at(-1).color"), [18, 52, 86]);
  await press("dj-color-reset");
  await until("colors.length===3 && colors.at(-1).color===null");
  await press("all-djs");
  await click('[data-manage="dj-2"]');
  await until('el("room-nickname")?.value==="Partner"');
  await shot("nickname");
  await key("Escape");
  await until("!document.querySelector('dialog[open]')");
  await e(
    'g.people[1].color=[34,240,120];g.settings.cursors=true;g.pointers=[{role:"dj-2",places:messages.at(-1).message.places,seq:1,pulse:0}];refresh()',
  );
  await until(
    'document.querySelector(".friendPointer bdi")?.textContent==="Partner"',
  );
  assert.equal(
    await e(
      'document.querySelector(".friendPointer").style.getPropertyValue("--pointer").trim()',
    ),
    "#22f078",
  );
  assert.equal(
    await e(
      'document.querySelector(".sharedInk path:last-child").getAttribute("stroke")',
    ),
    "#22f078",
  );
  await e(
    'note({kind:"note",places:messages.at(-1).message.places,text:"Here"})',
  );
  await until(
    'document.querySelector(".notePin strong")?.textContent==="Partner"',
  );
  await shot("named-pointer");
  const beforeChat = await e("sent.length");
  await e('loadFriend("Paper Lanterns")');
  await delay(400);
  assert.ok(
    await e(
      '!document.querySelector(".chatNotice") && !el("reactions-menu").hasAttribute("data-unread")',
    ),
    "Activity alone is not a message",
  );
  await e('chat("dj-2","Already here")');
  await until(
    'document.querySelector(".chatNotice")?.textContent.includes("Partner") && el("reactions-menu").hasAttribute("data-unread")',
  );
  await open();
  await press("dj-chat");
  await call("Input.insertText", { text: "A word B" });
  await e('el("dj-chat").setSelectionRange(2,6)');
  await click(".djChat [data-id=chat-emoji]");
  await until(
    'document.activeElement.matches(".chatEmoji input") && document.querySelector(".emojiGrid button")?.textContent==="👍🏽"',
  );
  await click('.emojiGroups [aria-label="Objects"]');
  await shot("emoji-picker");
  await call("Input.insertText", { text: "headphone" });
  await until(
    'document.querySelector(".emojiGrid button")?.textContent==="🎧"',
  );
  await key("ArrowDown");
  await enter();
  await until(
    'document.activeElement===el("dj-chat") && el("dj-chat").value==="A 🎧 B" && el("dj-chat").selectionStart===4',
  );
  await e('el("dj-chat").select()');
  await call("Input.insertText", { text: " <b>Ready</b> " });
  await key("f");
  await key("1");
  await enter();
  await until(
    'document.querySelector(".djLog")?.textContent.includes("<b>Ready</b> f1") && el("dj-chat").value===""',
  );
  assert.deepEqual(await e("messages.at(-1).message"), {
    kind: "chat",
    text: "<b>Ready</b> f1",
  });
  assert.ok(
    await e(
      '!document.querySelector(".djLog b") && el("dj-chat")===document.activeElement',
    ),
  );
  await e('loadFriend("Hidden Demo",true)');
  const log = [
    "You created the room",
    "Partner joined",
    "You became the owner",
    "Partner loaded Paper Lanterns on deck 4",
    "Partner Already here",
    "You <b>Ready</b> f1",
    "Partner loaded a track on deck 4",
  ];
  await until("logged().length===7");
  assert.deepEqual(await e("logged()"), log);
  assert.ok(
    await e(
      '(()=>{const box=document.querySelector(".djLog");return [...box.querySelectorAll(".djActivity")].every(x=>x.ariaLive==="off") && box.scrollTop+box.clientHeight>=box.scrollHeight-5})()',
    ),
  );
  await shot("chat");
  await press("chat-options");
  await press("chat-activity");
  await until('!el("chat-activity").checked');
  assert.deepEqual(await e("logged()"), [log[4], log[5]]);
  await shot("chat-activity-hidden");
  await press("chat-activity");
  await until("logged().length===7");
  await key("Escape");
  await click('[data-id="dj-chat"]');
  await call("Input.insertText", { text: "A draft" });
  const layout = () =>
    e(`Object.fromEntries(["performance","crate","chatDock","workspaceBody","stacked"].map(k=>{
    const r=document.querySelector("."+k)?.getBoundingClientRect();
    return [k, r && [r.x,r.y,r.width,r.height].map(Math.round)]
  }))`);
  const beforeDock = await layout();
  await e(
    "window.firstDeck=document.querySelector('[data-midi=\"a.play\"]'); window.firstSong=document.querySelector('.song'); true",
  );
  for (const mode of ["library-right", "library-left", "left", "right"]) {
    if (!(await e('!!document.querySelector(".chatSettings:popover-open")')))
      await press("chat-options");
    await press("chat-" + mode);
    await until(
      '!!document.querySelector(".chatDock .djChat") && !document.querySelector("#room-reactions:popover-open")',
    );
    await until(
      'el("chat-' + mode + '").getAttribute("aria-pressed")==="true"',
    );
    const pos = await layout();
    const [x, y, w, h] = pos.chatDock;
    assert.equal(x, mode.endsWith("left") ? 0 : 1300 - w, JSON.stringify(pos));
    const library = mode.startsWith("library");
    assert.equal(
      y,
      library ? pos.crate[1] : pos.workspaceBody[1],
      JSON.stringify(pos),
    );
    assert.equal(
      h,
      library ? pos.crate[3] : pos.workspaceBody[3],
      JSON.stringify(pos),
    );
    assert.equal(pos.crate[2], 1300 - w, JSON.stringify(pos));
    if (library) {
      assert.deepEqual(pos.performance, beforeDock.performance);
      assert.deepEqual(pos.stacked, beforeDock.stacked);
    } else assert.equal(pos.performance[2], 1300 - w, JSON.stringify(pos));
    assert.ok(
      await e(
        "firstDeck===document.querySelector('[data-midi=\"a.play\"]') && firstSong===document.querySelector('.song')",
      ),
    );
    assert.equal(await e('el("dj-chat").value'), "A draft");
    await shot("chat-" + mode);
  }
  await press("chat-menu");
  await until('!document.querySelector(".chatDock")');
  await open();
  await until('el("dj-chat")?.value==="A draft"');
  await key("Escape");
  await until('!document.querySelector("#room-reactions:popover-open")');
  const playAt = await e("bounds('[data-midi=\"a.play\"]')");
  await clickAt(...playAt, 1);
  await until(
    'el("annotation-text")===document.activeElement && !!el("annotation-text")',
  );
  await key("Escape");
  await until("!el('annotation-text')");
  const song = '[data-pane="0"] .song[data-position="3"] .title';
  const selected = () =>
    e("document.querySelector('.song[tabindex=\"0\"]')?.dataset.track");
  const original = await selected();
  await clickAt(...(await e("bounds(" + JSON.stringify(song) + ")")), 1);
  await until(
    '!!el("annotation-text") && el("annotation-text")===document.activeElement',
  );
  await key("Escape");
  await until("!el('annotation-text')");
  assert.equal(
    await selected(),
    original,
    "Alt-click kept the track selection",
  );
  const faderAt = await e("bounds('[data-midi=\"a.fader\"]')");
  await clickAt(...faderAt, 1);
  await until(
    'el("annotation-text")===document.activeElement && !!el("annotation-text")',
  );
  await call("Input.insertText", { text: "Over here" });
  await enter();
  await until(
    'document.querySelector(".notePin")?.textContent.includes("Over here")',
  );
  assert.equal(
    await e("messages.at(-1).message.places[0][0]"),
    msg.places[0][0],
  );
  const noteAt = await e("bounds('.notePin')");
  assert.ok(noteAt.every((v, i) => Math.abs(v - faderAt[i]) < 2));
  await drag('[data-midi="a.play"]', { shift: true, cancel: true });
  assert.equal(await e("ink().length"), 0);
  await drag(song, { shift: true });
  await until('!!document.querySelector(".pinnedInk .sharedInk")');
  assert.equal(await selected(), original, "Pinning kept the track selection");
  assert.equal(await e("messages.at(-1).message.pinned"), true);
  assert.equal(
    await e(
      'getComputedStyle(document.querySelector(".pinnedInk")).animationName',
    ),
    "none",
  );
  await open();
  await press("pin-drawing");
  await until('!!document.querySelector(".roomPen[data-armed]")');
  await drag('[data-pane="0"] .song .title', { alt: false });
  await until("ink().length===2");
  await e(
    'g.annotations.push({...ink()[0],role:"dj-2",id:550});g.people[0].access="member";refresh()',
  );
  await open();
  await press("manage-drawings");
  await until('document.querySelectorAll(".inkRow").length===3');
  assert.ok(
    await e(
      'el("clear-drawings").disabled && !el("clear-all-drawings") && !document.querySelector(\'[data-mark="550"] button\')',
    ),
  );
  const releaseInk = async () => {
    await until(
      "!!document.querySelector('.inkRow [data-id=\"unpin-annotation\"]')",
    );
    await click('.inkRow [data-id="unpin-annotation"]');
  };
  await releaseInk();
  await until(
    "!!document.querySelector('.inkRow [data-id=\"dismiss-annotation\"]')",
  );
  await click('.inkRow [data-id="dismiss-annotation"]');
  await until("ink().length===2");
  await releaseInk();
  await until('!el("clear-drawings").disabled');
  await shot("clear");
  await press("clear-drawings");
  await until('ink().length===1 && ink()[0].role==="dj-2"');
  await open();
  await until('!!el("clear-drawings")');
  assert.ok(
    await e('!el("clear-all-drawings") && el("clear-drawings").disabled'),
  );
  await e('g.people[0].access="moderator";refresh()');
  assert.ok(await e("ink().every(d=>d.message.pinned)"));
  await until('!!el("clear-all-drawings")');
  await press("clear-all-drawings");
  await until('!!el("confirm-clear-drawings")?.offsetWidth');
  assert.ok(
    await e(
      'el("confirm-clear-drawings").parentElement.innerText.includes("including pinned")',
    ),
  );
  await shot("confirm-clear");
  await key("Escape");
  assert.equal(await e("ink().length"), 1);
  if (
    !(await e(
      'document.querySelector("#room-reactions").matches(":popover-open")',
    ))
  )
    await open();
  await press("clear-all-drawings");
  await press("confirm-clear-drawings");
  await until('!document.querySelector(".pinnedInk") && !ink().length');
  await e('g.people[0].access="owner";refresh()');
  assert.ok(
    await e('g.chat.length===2 && !!document.querySelector(".notePin")'),
  );
  assert.equal(
    await e("sent.length"),
    beforeChat,
    "No play, fader or library actions while chatting or drawing",
  );
  await e("delete g.settings.chat_and_pins;refresh()");
  await open();
  await until('!!el("draw")');
  assert.ok(
    await e('!el("pin-drawing") && !el("clear-drawings") && !el("dj-chat")'),
  );
  await key("Escape");
  await e("g.settings.chat_and_pins=true;refresh()");
  await press("room");
  await until('!!document.querySelector(".roomHeadingTools")');
  assert.equal(await e('!!el("clear-all-drawings")'), false);
  await click('[data-manage="dj-2"]');
  await press("nickname-reset");
  await until(
    'document.querySelector("[data-dj=dj-2] .djName b")?.textContent==="Friend"',
  );
  await click('[data-id="room-settings"] summary');
  await press("show-annotations");
  await until('!document.querySelector(".notePin")');
  await press("allow-annotations");
  await until('!g.settings.annotations && !el("show-annotations")');
  await key("Escape");
  await until("!document.querySelector('dialog[open]')");
  await e(
    "snap.view.board.decks.forEach((deck)=>Object.assign(deck,{playing:true,length:48000*60}));refresh()",
  );
  await e(
    'g.people[0].access="listener";g.settings.annotations=true;refresh()',
  );
  await deckMenu(".deck.a .trackInfo h2");
  await until('!!el("react-fire")?.offsetWidth');
  assert.ok(
    await e(
      '!el("annotate") && !el("react-cut") && !el("draw") && !el("pin-drawing") && !el("dj-chat") && !document.querySelector(".notePin,.roomPen,.chatNotice,.pinnedInk")',
    ),
  );
  await key("Escape");
  await e(
    "delete g.settings.deck_reactions;delete g.settings.annotations;refresh()",
  );
  await open();
  assert.ok(await e('!!el("react-fire") && !el("annotate")'));
  await key("Escape");
  await e(
    'Object.assign(g.settings,{annotations:true});g.people[0].access="owner";refresh()',
  );
  await until('!!el("voice-join")');
  await open();
  await press("chat-options");
  await press("chat-activity");
  await until('!document.querySelector(".djActivity")');
  await navigate("library=40");
  await until("!!window.el?.('reactions-menu')");
  await open();
  await until('!!el("chat-activity")');
  assert.equal(
    await e('el("chat-activity").checked'),
    false,
    "This computer remembers the choice",
  );
  await press("chat-options");
  await press("chat-activity");
  await until('logged().join()==="You created the room,Friend joined"');
} finally {
  await dispose();
}
