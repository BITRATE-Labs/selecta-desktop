// A successful clear must not cover the private-share explanation on the next press.
import assert from "node:assert/strict";
import { component } from "./component.mjs";

await component(
  {
    html: "<main></main>",
    contents: `
      import {createRoot} from "react-dom/client";
      import {SampleEditor} from "./src/sample-editor";
      const source = {
        id:"fixture",title:"Northbound Lights (Extended Version)",artist:"",private:true,has_grid:true,
        frames:48000*24,limit:48000*16,marks:{bpm:120,grid:0,cue:0},
        overview:[[0,0,0,0]],
      };
      const cut={source:source.id,start:12000,end:36000};
      const pad={index:0,cut,name:"Earlier",ready:true,key:13};
      const initial={id:source.id,pad:0,range:cut};
      const role="dj-1";
      const scene={
        audio:{choice:{},local:{},running:true,separate:true},
        view:{board:{decks:Array.from({length:8},()=>({})),sampler:{}},phones:{}},
        pads:{pages:[0]},
      };
      const root=createRoot(document.querySelector("main"));
      window.edits=[];
      window.switched=0;
      window.__TAURI_INTERNALS__={invoke:async(_,{req})=>{
        if(req?.cmd==="sample_open") return source;
        if(req?.cmd==="sample_wave") return source.overview;
        if(req?.cmd==="sample_edit") edits.push(req);
        if(req?.cmd==="bank") switched++;
      }};
      window.show=(samples,minor=24)=>{
        const group={
          people:[{role,access:"owner",live:true,connected:true}],
          timing:{leader:role},settings:{},samples,network:{major:2,minor},
        };
        const s={...scene,room:{role,online:true,group}};
        root.render(<SampleEditor key={minor} s={s} lib={{songs:[source]}} initial={initial} close={()=>{}}/>);
      };
      window.echo=(offset)=>show([{
        ...pad,key:14,name:source.title,cut:{...cut,end:cut.end+offset}
      }]);
      window.notice=()=>document.querySelector(".cutNotice")?.textContent;
      window.press=id=>document.querySelector('[data-id="sample-'+id+'"]').click();
      show([pad]);
    `,
  },
  async ({ read, navigate, until }) => {
    await navigate();
    await until('!!document.querySelector("[data-id=cut-title]")');
    const field = 'document.querySelector("[data-id=cut-name]").value';
    const title = "Northbound Lights (Extended Version)";
    assert.equal(await read(field), title);
    await read('press("reset")');
    await until("edits.length === 1");
    assert.equal(await read("edits[0].clear"), true);
    await read("show([])");
    await until('notice() === "Pad cleared"');

    await read('press("save")');
    await until(
      'document.querySelector("[data-id=sample-save]").textContent.startsWith("Share private cut")',
    );
    assert.equal(await read("edits.length"), 1);
    assert.equal(
      await read("notice()"),
      "Private track. The room gets only this cut and its name.",
    );

    await read('press("save")');
    await until("edits.length === 2");
    assert.equal(await read("edits[1].confirm"), true);
    assert.equal(await read("edits[1].name"), title);
    await read("echo(1)");
    await read("new Promise(resolve => setTimeout(resolve, 150))");
    assert.equal(await read("switched"), 1);
    await read("echo(0)");
    await until('switched === 2 && notice() === "Shared on pad 1"');
    await read("show([],23)");
    await until(
      'document.querySelector("[data-id=cut-name]")?.value === "Northbound Lights…"',
    );
  },
);
