// Exercise the production wave controls with a failed room load and a delayed file picker.
import assert from "node:assert/strict";
import console from "node:console";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { navigate, e, shot, until, install, dispose } =
  await openDesk("deck-recovery");
const deck = '.deck[data-point="deck0"]';
const find = (selector) =>
  "document.querySelector(" + JSON.stringify(selector) + ")";
const failure = find(deck + " .deckFailure");
const input = find(deck + " .deckFailure input");
try {
  await install(
    mock +
      `
  {
    joinRoom();
    const d=snap.view.board.decks[0];
    d.length=0;
    d.pos=0;
    const problem=[d.id,d.rev,"File missing. It may have moved or been renamed."];
    const transfer=snap.room.group.decks[0]={...songs[0],waiting:true,failed:true,frames:48000*300,
      focus:0,available:[0,0],source:snap.room.role,pages:0,incomplete:true,prepared:0,waiting_on:[]};
    snap.room.loading_error[0]=problem;
    window.changeDeck=(state)=>{
      if(state==="remote") d.owner="dj-2";
      if(state==="local") d.owner="dj-1";
      if(state==="generic") snap.room.loading_error[0]=null;
      if(state==="retry") { d.rev++; transfer.failed=false; snap.room.loading_error[0]=problem; }
      if(state==="new") { d.id=id(2); d.rev++; d.length=48000*300; }
      snap.token++;
      window.dispatchEvent(new Event("desk-changed"));
    };
    const bridge=window.__TAURI_INTERNALS__, run=bridge.invoke;
    window.loads=[]; window.imports=[];
    bridge.invoke=async(cmd,a)=>{
      if(cmd==="waveform")return new ArrayBuffer(6000);
      if(a?.req?.cmd==="control") { loads.push(a.req.change); return null; }
      return run(cmd,a);
    };
    window.selectaImportFiles=(files)=>new Promise(resolve=>{
      imports.push(files.map(f=>f.name));
      window.finish=()=>resolve({ids:[id(1)],first:songs[1],new:1,skipped:0,errors:[]});
    });
    window.choose=()=>{
      const chooser=document.querySelector(".deckFailure input");
      const transfer=new DataTransfer();
      transfer.items.add(new File(["audio"],"replacement.flac",{type:"audio/flac"}));
      chooser.files=transfer.files;
      chooser.dispatchEvent(new Event("change",{bubbles:true}));
    };
  }`,
  );
  const visit = async () => {
    await navigate("decks=4&library=10");
    await until(
      failure + '?.textContent.includes("File missing") && !!' + input,
    );
  };
  await visit();
  assert.equal(
    await e(find(deck) + '.textContent.includes("Choose a starting beat")'),
    false,
  );
  assert.equal(
    await e('document.querySelectorAll("[data-preparing],.seeking").length'),
    0,
  );
  assert.equal(
    await e(find(deck + " .deckFailure button") + ".textContent"),
    "Choose file…",
  );
  await shot("missing");
  await e('changeDeck("remote")');
  await until("!" + input);
  await e('changeDeck("local")');
  await until("!!" + input);
  await e("choose()");
  assert.deepEqual(await e("imports"), [["replacement.flac"]]);
  await e("finish()");
  await until("loads.some(c=>c.op==='select')");
  assert.deepEqual(await e("loads.map(c=>[c.side,c.id,c.op])"), [
    [0, "2".repeat(64), "select"],
  ]);
  await visit();
  await e('choose();changeDeck("generic")');
  await until(failure + '?.textContent.includes("unavailable")');
  await e('changeDeck("retry")');
  await until("!" + failure + " && !!" + find(deck + " [data-preparing]"));
  await e('changeDeck("new")');
  await until("!" + find(deck + " [data-preparing]"));
  await e("finish()");
  await until('document.body.textContent.includes("Deck 1 unchanged")');
  assert.deepEqual(await e("loads"), []);
  console.log(
    "Failed transfer, local file choice, locked deck, retry and late replacement checks passed.",
  );
} finally {
  await dispose();
}
