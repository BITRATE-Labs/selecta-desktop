import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { chatControls } from "./assistant-fixture.mjs";

export async function checkControls(desk) {
  const { e, until, call, shot, size } = desk;
  const { q, click, send, done, confirm, boot, open, settings, choose } =
    chatControls(desk);
  const mode = async () => (await settings()).mode;
  const audio = async () => (await settings()).audio;
  const moves = 'writes.filter(r=>r.op==="assistant_moves")';
  const pause = 'tool("control",{action:"pause",deck:"all"}),final("Paused.")';
  const loaded = "snap.view.board.decks";
  await size(1366, 768);
  await boot("stage&member=click-operator");
  await open();
  assert.equal(await mode(), "ask");
  await send(
    "Find one",
    'tool("search",{query:"Calibration"}),final("One result.",["t1"])',
  );
  await done("One result.");
  await until(q(".askTrack") + '.ariaLabel?.includes("Smart Load")');
  const rect = await e('report(".askTrack span")');
  // A complete double-click is still exactly one Smart Load.
  for (const clickCount of [1, 2])
    for (const type of ["mousePressed", "mouseReleased"]) {
      await call("Input.dispatchMouseEvent", {
        type,
        button: "left",
        clickCount,
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
      });
    }
  await until("writes.length>0");
  await delay(180);
  assert.deepEqual(
    await e(
      "writes.map(w=>[w.change?.op,w.change?.side,w.change?.id===songs[0].id])",
    ),
    [["select", 0, true]],
  );
  assert.equal(await e("!!" + q(".trackOptions")), false);
  await e("snap.deck_settings.smart_load=false;snap.token++");
  await until(q(".askTrack") + '.ariaLabel?.includes("Track options")');
  await click(".askTrack strong");
  await until("!!" + q(".trackOptions"));
  assert.equal(await e("writes.length"), 1);

  await boot("member=controls-operator");
  await open();
  await e(`${loaded}[0].playing=true;${loaded}[1].playing=true;snap.token++`);
  await delay(200);
  await send("Stop all", pause);
  await until("!!" + q(confirm));
  assert.ok(
    (await e(q(".askConfirm") + ".innerText")).includes("Pause decks 1, 2"),
  );
  assert.equal(await e("writes.length"), 0);
  await choose("auto");
  await done("Stopped");
  assert.equal(await e("!!" + q(confirm)), false);
  assert.equal(await e("writes.length"), 0);
  await send("Stop all", pause);
  await done("Paused.");
  assert.deepEqual(
    await e(
      moves + ".map(r=>r.actions.map(a=>[a.side,a.op,a.expected_playing]))",
    ),
    [
      [
        [0, "pause", true],
        [1, "pause", true],
      ],
    ],
  );
  await shot("assistant-auto");
  await send(
    "Make a playlist",
    'tool("playlist",{action:"create",name:"New practice"}),final("Created.")',
  );
  await done("Created.");
  assert.equal(await e('writes.filter(r=>r.cmd==="playlist").length'), 1);
  await send(
    "Listen to the first drop",
    'tool("inspect",{track:"t1"}),tool("listen",{track:"t1",starts:[60],duration:10})',
  );
  await until("!!" + q(confirm));
  assert.equal(await e("asked.some(r=>r.clips.length)"), false);
  await click(".askConfirm button");
  await done("Cancelled");
  await send("Wait", '"wait"');
  await until("!!window.respond");
  await choose("off");
  await done("Stopped");
  await e('respond(tool("control",{deck:1,action:"play"}))');
  await delay(150);
  assert.equal(await e(moves + ".length"), 1);
  await send(
    "Search",
    'tool("search",{query:"Calibration"}),tool("control",{deck:1,action:"play"}),final("Read only.",["t1"])',
  );
  await done("Read only.");
  assert.equal(
    await e(
      'asked.at(-1).context.results.at(-1).result.error.includes("control is off")',
    ),
    true,
  );
  assert.equal(await e("!!asked.at(-1).context.tools.control"), false);
  assert.equal(await e("!!" + q(".askTrack")), false);
  assert.equal(await e(moves + ".length"), 1);
  assert.equal(await e("!!" + q(confirm)), false);
  await boot("member=another-operator");
  await open();
  assert.equal(await mode(), "ask");
  await boot("member=controls-operator");
  await open();
  assert.equal(await mode(), "off");
  await choose("auto");
  await boot("member=controls-operator");
  await open();
  assert.equal(await mode(), "auto");
  await choose("ask");
  await e(`${loaded}[0].playing=true;${loaded}[1].playing=true;snap.token++`);
  await delay(180);
  await send("Stop both", pause);
  await until("!!" + q(confirm));
  await e(`${loaded}[1].rev++;snap.token++`);
  await delay(180);
  await click(confirm);
  await done("Paused.");
  assert.equal(await e("writes.length"), 0);
  assert.ok(
    (await e("asked.at(-1).context.results.at(-1).result.error")).includes(
      "changed",
    ),
  );
  // A two-deck correction uses one pause, one seek per deck and one group start.
  await boot("member=drop-operator");
  await open();
  await choose("auto");
  await e(
    `${loaded}[0].playing=true;${loaded}[1].pos=0;${loaded}[1].playing=true;snap.token++`,
  );
  await delay(180);
  const pair = 'tool("drops",{action:"start",decks:[1,2],phrasesBeforeDrop:1})';
  await send(
    "Line up both drops a phrase early and start together",
    pair + "," + pair + ',final("Both started.",["t1","t2"])',
  );
  await done("Both started.");
  assert.equal(
    await e("asked.some(r=>r.context.tools.listen || r.clips.length)"),
    false,
  );
  assert.equal(await e("!!" + q(".askTrack")), false);
  assert.deepEqual(await e("writes.map(w=>w.op||w.cmd)"), [
    "assistant_moves",
    "assistant_moves",
    "play_all",
  ]);
  assert.deepEqual(
    await e("writes.slice(0,2).map(r=>r.actions.map(a=>[a.op,a.side]))"),
    [
      [
        ["pause", 0],
        ["pause", 1],
      ],
      [
        ["seek", 0],
        ["seek", 1],
      ],
    ],
  );
  assert.ok(await e("asked.at(-1).context.results[1].result.skipped"));
  assert.equal(
    await e(
      `${loaded}[0].pos===${loaded}[1].pos && ${loaded}[0].playing && ${loaded}[1].playing`,
    ),
    true,
  );
  await shot("assistant-drops");
  await send(
    "and deck 2",
    'tool("drops",{action:"cue",decks:[2],phrasesBeforeDrop:0}),final("Cued deck 2.")',
  );
  await done("Cued deck 2.");
  assert.deepEqual(await e(`${loaded}.slice(0,2).map(d=>d.playing)`), [
    true,
    false,
  ]);
  assert.equal(await e(`${loaded}[1].pos`), 66 * 48000);
  await choose("off");
  await send(
    "Are they off by one?",
    'tool("drops",{action:"compare",decks:[1,2]}),final("A phrase.")',
  );
  await done("A phrase.");
  assert.equal(
    await e(
      "asked.at(-1).context.results[0].result.timing[1].laterThanFirstBeats",
    ),
    -64,
  );
  await choose("auto");
  await send(
    "Move the drop one phrase earlier, keep both markers",
    'tool("set_drop",{track:"t1",action:"add",by:-1,unit:"phrase"}),final("Kept both.",["t1"])',
  );
  await done("Kept both.");
  const earlier = Math.round((66 - (64 * 60) / 174) * 48000);
  assert.equal(await e("writes.at(-1).primary_drop"), earlier);
  assert.deepEqual(
    await e("writes.at(-1).phrases.map(p=>p.replacement.at).sort((a,b)=>a-b)"),
    [earlier, 66 * 48000],
  );
  assert.equal(await e("!!" + q(".askReviews, .askTrack, .askConfirm")), false);
  await send(
    "Switch off smart deck loading",
    'tool("settings",{query:"Smart"}),tool("setting",{key:"smart_load",value:false}),final("Changed the setting.")',
  );
  await done("Changed the setting.");
  assert.equal(await e("setting"), false);
  await send(
    "Listen to the first drop",
    'tool("listen",{track:"t1",starts:[60]}),tool("listen",{track:"t1",starts:[60]}),tool("listen",{track:"t1",starts:[31]}),final("Heard both.")',
  );
  await until("!!" + q(confirm));
  await click(confirm);
  await done("Heard both.");
  assert.equal(await e("asked.filter(a=>a.clips.length).length"), 2);
  assert.equal(await audio(), true);
  await boot("member=drop-operator");
  await open();
  assert.equal(await audio(), true);
  // A remembered grant must not let a follow-up search send excerpts.
  await send(
    "Review my track list",
    'tool("listen",{track:"t1",starts:[60]}),final("Checked the list.")',
  );
  await done("Checked the list.");
  assert.equal(
    await e("asked.some(a=>a.clips.length || a.context.tools.listen)"),
    false,
  );
  assert.match(
    await e("asked.at(-1).context.results[0].result.error"),
    /No listening/,
  );
  await settings("assistant-audio");
  assert.equal(await audio(), false);
  await boot("member=other-audio");
  await open();
  assert.equal(await audio(), false);
  await checkDefaults(desk);
}

async function checkDefaults(desk) {
  const { e, until, shot, size } = desk;
  const {
    q,
    click,
    send,
    done,
    confirm,
    boot,
    open,
    settings,
    choose,
    toggle,
  } = chatControls(desk);
  const loaded = "snap.view.board.decks";
  const pause = 'tool("control",{action:"pause",deck:1}),final("Paused.")';
  const saved = (key) =>
    e(`localStorage.getItem("selecta-assistant-${key}-v1:"+member())`);
  // A new member: nothing saved, no controls in the chat, nothing to confirm.
  await boot("defaults&member=new-member");
  await e('window.member=()=>"new-member";0');
  await open();
  assert.equal(
    await e(
      q(
        ".askPanel [data-id=assistant-control], .askPanel [data-id=assistant-audio]",
      ),
    ),
    null,
  );
  assert.equal(await saved("control"), null);
  await e(`${loaded}[0].playing=true;snap.token++`);
  await delay(180);
  await send("Pause deck 1", pause);
  await done("Paused.");
  assert.equal(await e("!!" + q(confirm)), false);
  assert.equal(await e("writes.length"), 1);
  // Only a request to listen sends audio, and now it sends without a prompt.
  await send(
    "What key is this in",
    'tool("listen",{track:"t1",starts:[60]}),final("No audio needed.")',
  );
  await done("No audio needed.");
  assert.equal(await e("asked.some(a=>a.clips.length)"), false);
  await send(
    "Listen to the first drop",
    'tool("listen",{track:"t1",starts:[60]}),final("Heard it.")',
  );
  await done("Heard it.");
  assert.equal(await e("asked.filter(a=>a.clips.length).length"), 1);
  // Deleting still asks. The live and sharing suites cover their own prompts.
  await send(
    "Delete the first playlist",
    'tool("playlists",{limit:1}),tool("playlist",{action:"delete",playlist:"p1"}),final("Deleted.")',
  );
  await until("!!" + q(confirm));
  assert.equal(await e(q(confirm) + ".textContent"), "Confirm removal");
  await click(".askConfirm button");
  await done("Cancelled");
  // The gear opens Settings at Ask. Off there stops a request in the same click.
  await shot("ask-header");
  await send("Wait", '"wait"');
  await until("!!window.respond");
  await click("[data-id=assistant-settings]");
  await until("!!" + q("dialog [data-id=assistant-control]"));
  assert.equal(
    await e(q("dialog [data-id=settings-privacy]") + ".ariaCurrent"),
    "page",
  );
  await delay(400);
  await shot("ask-settings");
  const before = await e("writes.length");
  await e(
    `${q("dialog [data-id=assistant-mode-off]")}.click();respond(tool("control",{deck:1,action:"play"}));0`,
  );
  await delay(200);
  assert.equal(await e("writes.length"), before);
  assert.equal(
    await e(q("dialog [data-id=assistant-audio]") + ".disabled"),
    true,
  );
  await click("dialog [data-id=settings-back]");
  await done("Stopped");
  assert.match(
    await e(q("[data-id=assistant-settings]") + ".innerText"),
    /Off/,
  );
  // Asking again is a choice of its own. It survives a restart.
  await choose("ask");
  await settings("assistant-audio");
  assert.deepEqual(
    [await saved("control"), await saved("audio")],
    ["ask", "ask"],
  );
  await boot("defaults&member=new-member");
  await open();
  assert.deepEqual(await settings(), { mode: "ask", audio: false });
  // A choice made in the old chat header keeps counting.
  await e(
    'localStorage.setItem("selecta-assistant-control-v1:old-member","off");0',
  );
  await boot("defaults&member=old-member");
  await open();
  assert.deepEqual(await settings(), { mode: "off", audio: false });
  await e(
    'localStorage.setItem("selecta-assistant-control-v1:odd-member","???");0',
  );
  await boot("defaults&member=odd-member");
  await open();
  assert.equal((await settings()).mode, "ask");
  // Search finds it by what it does. Without the assistant there is no row.
  const find = (text) =>
    e(
      `(()=>{const f=${q("dialog .settingsFind")};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(f,${JSON.stringify(text)});f.dispatchEvent(new Event("input",{bubbles:true}))})()`,
    );
  await click("[data-id=assistant-settings]");
  await until("!!" + q("dialog .settingsFind"));
  await find("turn off ask");
  await until("!!" + q("dialog [data-id=find-assistant]"));
  await click("dialog [data-id=find-assistant]");
  await until("!!" + q("dialog [data-id=assistant-control]"));
  await click("dialog [data-id=settings-back]");
  for (const [width, height] of [
    [760, 620],
    [420, 300],
  ]) {
    await size(width, height);
    await delay(120);
    assert.ok(
      await e(
        `[...document.querySelectorAll(".askHeader button")].every(b=>{const r=b.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.width>=24&&r.height>=24})`,
      ),
      "header fits " + width,
    );
  }
  await size(1366, 768);
  await boot("ordinary");
  await delay(240);
  assert.equal(await e("!!" + q(toggle)), false);
  const press = async (name) => {
    const found = `[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===${JSON.stringify(name)})`;
    await until("!!" + found);
    await e(found + ".click()");
  };
  await press("File");
  await press("Settings…");
  await until("!!" + q("dialog .settingsFind"));
  await click("dialog [data-id=settings-privacy]");
  await until("!!" + q("dialog [data-id=usage_analytics]"));
  assert.equal(await e("!!" + q("dialog [data-id=assistant-control]")), false);
  await find("turn off ask");
  await delay(100);
  assert.equal(await e("!!" + q("dialog [data-id=find-assistant]")), false);
}
