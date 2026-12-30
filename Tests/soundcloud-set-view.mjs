// A disposable component and a fake desktop bridge. No account or audio access.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { component } from "./component.mjs";

const { outputFiles } = await build({
  entryPoints: ["src/app/styles.ts"],
  outfile: "desk.js",
  bundle: true,
  loader: { ".svg": "dataurl" },
  write: false,
});
await component(
  {
    html: `<style>${outputFiles.find((f) => f.path.endsWith(".css")).text}</style><link rel="stylesheet" href="/test.css"><main></main>`,
    contents: `
      import {createRoot} from "react-dom/client";
      import {SoundCloudSet} from "./src/soundcloud-set";
      const root=createRoot(document.querySelector("main"));
      const recording={name:"take-1234-aaaa",info:{frames:96000,started:1234,wav:true}};
      const tracks=Array.from({length:43},(_,i)=>({
        urn:"soundcloud:tracks:"+(i+1),title:"Fixture "+(i+1),
        sharing:i%2?"private":"public",duration:120000,created:"2025-02-01"
      }));
      window.sent=[];
      window.saved=0;
      window.configured=false;
      window.connected=false;
      window.button=text=>Array.from(document.querySelectorAll(".scSet button")).find(b=>b.textContent.trim()===text);
      window.has=text=>document.body.innerText.includes(text);
      window.click=text=>button(text).click();
      window.callCount=action=>sent.filter(v=>v.action===action).length;
      window.__TAURI_INTERNALS__={invoke:async(cmd,{req})=>{
        if(cmd==="caption")return false;
        if(!req)throw Error("Unknown request");
        sent.push(req);
        if(req.cmd==="soundcloud_connect"){ connected=true;return; }
        if(req.cmd!=="soundcloud_set")throw Error("Unexpected command");
        switch(req.action){
          case "check":return {configured,connected,hasLinks:false,external:false};
          case "browse":return {account:{urn:"soundcloud:users:7",name:"Fixture account"},linked:null,tracks};
          case "link":return tracks.find(t=>t.urn===req.track);
          case "unlink":return null;
          case "open":return null;
          case "upload":return new Promise(resolve=>{window.finishUpload=()=>resolve({track:{...tracks[1],urn:"soundcloud:tracks:99",title:"New set"},saved:true})});
          case "progress":return {sent:50,total:100,cancelled:false};
          case "disconnect":connected=false;return;
          default:throw Error("Unexpected action");
        }
      }};
      window.openSet=(id,take=recording)=>root.render(<SoundCloudSet
        key={id} take={take} title="New set" range={{start:4800,end:92000}}
        onSaved={()=>saved++} close={()=>root.render(null)} />);
      openSet(1);
    `,
  },
  async ({ navigate, read, until, call, logs }) => {
    await navigate();
    await until("window.has?.('local SoundCloud app registration')");
    assert.deepEqual(await read("sent.map(v=>v.action)"), ["check"]);
    await read("window.configured=true;openSet(2)");
    await until("!!button('Connect with SoundCloud')");
    assert.equal(await read("callCount('browse')"), 0);
    await read("click('Connect with SoundCloud')");
    await until("has('Fixture account') && has('1 to 40 of 43')");
    assert.equal(
      await read("document.querySelectorAll('.scUploads button').length"),
      40,
    );
    assert.equal(
      await read("!!document.querySelector('.scSet[data-agent-secret]')"),
      true,
    );
    await call("Emulation.setDeviceMetricsOverride", {
      width: 440,
      height: 610,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const fits =
      "Array.from(document.querySelectorAll('dialog,.popScroll,.scSet,.scUploads')).every(el=>el.scrollWidth<=el.clientWidth+1)";
    assert.ok(await read(fits), "Upload list fits a narrow window");
    await read("click('Next')");
    await until("has('Fixture 43')");
    await read(
      "document.querySelector('.scUploads button:last-child').click()",
    );
    await until("!!button('Link upload')");
    assert.equal(await read("callCount('link')"), 0);
    await read("click('Cancel')");
    await until("has('41 to 43 of 43')");
    await read(
      "document.querySelector('.scUploads button:last-child').click()",
    );
    await until("!!button('Link upload')");
    await read("click('Link upload')");
    await until("has('Linked upload') && saved===1");
    assert.equal(
      await read("sent.find(v=>v.action==='link').track"),
      "soundcloud:tracks:43",
    );
    assert.equal(await read("!!button('Upload this set…')"), false);
    await read("click('Open on SoundCloud')");
    await until("callCount('open')===1 && !!button('Unlink…')");
    assert.equal(
      await read("sent.find(v=>v.action==='open').expected"),
      "soundcloud:tracks:43",
    );
    await read("click('Unlink…')");
    await until("!!button('Unlink')");
    await read("click('Unlink')");
    await until("saved===2 && !!button('Upload this set…')");
    await read("click('Upload this set…')");
    await until("button('Upload privately')?.disabled");
    assert.equal(await read("has('Link removed')"), false);
    assert.ok(await read(fits), "Confirmation fits a narrow window");
    await read("click('Cancel')");
    await until("!!button('Upload this set…')");
    assert.equal(await read("callCount('upload')"), 0);
    await read("click('Upload this set…')");
    await until("button('Upload privately')?.disabled");
    await read("document.querySelector('.scSet input[type=checkbox]').click()");
    await until("!button('Upload privately').disabled");
    await read("click('Upload privately')");
    await until("has('50%') && !!button('Cancel upload')");
    assert.deepEqual(await read("sent.find(v=>v.action==='upload')"), {
      cmd: "soundcloud_set",
      action: "upload",
      account: "soundcloud:users:7",
      expected: null,
      recording: { key: "take-1234-aaaa", frames: 96000, started: 1234 },
      draft: {
        title: "New set",
        start: 4800,
        end: 92000,
        rights: true,
        confirm: true,
      },
    });
    assert.equal(
      await read("document.querySelector('.modalDismiss').disabled"),
      true,
    );
    await read("finishUpload()");
    await until("has('accepted your private upload') && saved===3");
    assert.equal(await read("callCount('upload')"), 1);
    await read("click('Disconnect…')");
    await until("!!button('Disconnect and clear links')");
    assert.equal(await read("callCount('disconnect')"), 0);
    await read("click('Disconnect and clear links')");
    await until("has('Disconnected.') && !!button('Connect with SoundCloud')");
    assert.deepEqual(logs, []);
  },
);
