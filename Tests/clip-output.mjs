// Exercise both editors with an isolated recording and a changing output.
import assert from "node:assert/strict";
import console from "node:console";
import { component } from "./component.mjs";

await component(
  {
    html: "<main></main>",
    contents: `
      import {createRoot} from "react-dom/client";
      import {ClipEditor} from "./src/clip-editor";
      import {SetEditor} from "./src/set-editor";
      const frames=48_000*60, overview=[[0,0,0,0]];
      window.sent=[];
      window.__TAURI_INTERNALS__={invoke:async(_,{req})=>{
        if(req.cmd==="clip_open")return {id:req.set?"2":"1",title:"Test",frames,focus:frames,limit:frames,
          beatgrid:false,marks:{grid:0,bpm:120,cue:0},overview};
        if(req.cmd==="clip_wave")return overview;
        if(req.cmd==="clip_at"){
          if(window.lost)throw "Preview stopped because the mix or audio output changed.";
          return 64;
        }
        if(req.cmd==="clip_preview"||req.cmd==="clip_stop")sent.push(req);
      }};
      const root=createRoot(document.querySelector("main"));
      window.show=(set,separate,output_id,clip_blocked)=>{
        const audio={running:true,separate,output_id,clip_blocked};
        const meta={name:"Test",info:{frames},passages:[]};
        root.render(set
          ? <SetEditor audio={audio} meta={meta} songs={new Map()}
                initial={{start:0,end:frames,frames,mode:"Review",gap:60,edge:30,minimum:5,accepted:[]}}
                saved={()=>{}} close={()=>{}} />
          : <ClipEditor name="Test" s={{audio,review:meta}} close={()=>{}} />);
      };
      window.button=text=>Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()===text);
      window.label=()=>document.querySelector("[data-id=clip-output]")?.textContent;
      show(false,false,7);
    `,
  },
  async ({ read, until, navigate, logs }) => {
    await navigate();
    const play = 'document.querySelector("[data-id=clip-play]")';
    await until(play + "?.disabled");
    await read("show(false,false,7,null)");
    await until("label()==='Preview on main output'");
    await read(play + ".click()");
    await until("sent.length===1");
    assert.deepEqual(
      await read("[sent[0].cmd,sent[0].separate,sent[0].output_id]"),
      ["clip_preview", false, 7],
    );
    await read(play + ".click()");
    await until("sent[1]?.cmd==='clip_stop'");
    await read("show(false,false,7,'Use separate headphones in a room')");
    await until(play + ".disabled && label().includes('room')");
    await read(
      play +
        '.click();document.querySelector("dialog").dispatchEvent(new KeyboardEvent("keydown",{code:"Space",key:" ",bubbles:true}))',
    );
    assert.equal(
      await read('document.querySelector("[data-id=clip-save]").disabled'),
      false,
    );
    await read("show(false,true,8,null)");
    await until("label()==='Preview on headphones'");
    await read(play + ".click()");
    await until("sent.length===3");
    assert.deepEqual(await read("[sent[2].separate,sent[2].output_id]"), [
      true,
      8,
    ]);
    await read("show(true,true,8,null)");
    await until("button('Play end') && label()==='Preview on headphones'");
    await read("button('Play end').click()");
    await until("sent.length===4");
    assert.deepEqual(
      await read("[sent[3].set,sent[3].separate,sent[3].output_id,sent[3].at]"),
      [true, true, 8, 48_000 * 48],
    );
    await read(
      "show(true,false,9,'Pause the replay or use separate headphones')",
    );
    await until("button('Play end').disabled && button('Play start').disabled");
    assert.equal(
      await read('document.querySelector("[data-id=set-export]").disabled'),
      false,
    );
    await read("show(true,false,9,null)");
    await until("label()==='Preview on main output'");
    await read("button('Play start').click()");
    await until("sent.length===5");
    assert.deepEqual(
      await read("[sent[4].set,sent[4].separate,sent[4].output_id,sent[4].at]"),
      [true, false, 9, 0],
    );
    await read("window.lost=true");
    await until(
      `document.querySelector("[role=alert]")?.textContent.includes("audio output changed")`,
    );
    await read("window.lost=false;button('Play end').click()");
    await until(`sent.length===6 && !document.querySelector("[role=alert]")`);
    assert.deepEqual(logs, []);
    console.log(
      "Clip and set editor output announcements, blocks and routing passed.",
    );
  },
);
