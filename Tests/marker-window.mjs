// Real arrow buttons and note input in muted, headless Edge. No user library.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as pause } from "node:timers/promises";
import { component } from "./component.mjs";

await component(
  {
    html: '<main></main><button id="outside">Outside</button>',
    contents: `
      import { createRoot } from "react-dom/client";
      import { MarkJumps } from "./src/mark-call";
      import { NoteCard } from "./src/note-card";
      window.sent=[];
      window.saved=[];
      window.played=0;
      window.__TAURI_INTERNALS__={ invoke:async(_, {req})=>{ sent.push(req) } };
      const root=createRoot(document.querySelector("main"));
      const deck={length:1000, pos:400, marks:{bpm:120}, loop_in:0, loop_out:0};
      window.show=(settings={},note)=>
        root.render(<div onKeyDown={()=>window.played++}>
          <MarkJumps i={0} songs={[]} disabled={false} s={{
            deck_settings:settings,view:{board:{decks:[deck]}}
          }}/>
          {note!=null && <NoteCard text={note} close={()=>show()} save={async value=>{
            if(window.fail)throw Error("Save failed");
            saved.push(value);
          }}/>}
        </div>);
      show();
    `,
  },
  async ({ call, read, until, navigate, logs }) => {
    await navigate();
    const prev = 'document.querySelector("[data-id=memory-prev0]")';
    const next = 'document.querySelector("[data-id=memory-next0]")';
    await until(`!!${prev}`);
    assert.equal(
      await read(`${prev}.getAttribute("aria-description")`),
      "Memory cues · Hot cues · Loops · Section starts · Phrases and bass hits · Notes",
    );
    await read(`${prev}.click();${next}.click()`);
    await until("sent.length===2");
    assert.deepEqual(
      await read("sent"),
      [false, true].map((forward) => ({
        cmd: "cues",
        action: "adjacent",
        side: 0,
        forward,
      })),
    );
    await read(
      "show({stop_memory:false, stop_hot:true, stop_loops:false, stop_sections:true, stop_phrases:false, stop_notes:true})",
    );
    await until(
      `${next}.getAttribute("aria-description")==="Hot cues · Section starts · Notes"`,
    );
    await read(
      "show({stop_memory:false,stop_loops:false,stop_sections:false,stop_phrases:false,stop_notes:false,stop_hot:false})",
    );
    await until(`${prev}.disabled&&${next}.disabled`);

    const input = 'document.querySelector("textarea")';
    const edit = async () => {
      await read('show({}, "Start")');
      await until(`${input}&&document.activeElement===${input}`);
      await read(`${input}.select()`);
      await call("Input.insertText", { text: "Two\nlines" });
    };
    await edit();
    for (const key of ["p", "Escape"])
      await call("Input.dispatchKeyEvent", { type: "keyDown", key });
    await until(`!${input}`);
    assert.deepEqual(await read("[saved,played]"), [[], 0]);
    await edit();
    await read('show({}, "Updated elsewhere");window.fail=true');
    await pause(100);
    await read('document.querySelector("#outside").focus()');
    await until('!!document.querySelector("[role=alert]")');
    assert.equal(await read(`${input}.value`), "Two\nlines");
    await read(
      'window.fail=false;document.querySelector("[data-id=note-done]").click()',
    );
    await until(`!${input}`);
    assert.deepEqual(await read("saved"), [
      { was: "Start", text: "Two\nlines" },
    ]);
    assert.deepEqual(logs, []);
    console.log("Marker buttons and note editing passed.");
  },
);
