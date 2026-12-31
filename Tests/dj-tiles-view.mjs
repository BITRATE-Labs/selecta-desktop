// The DJ tiles on the listener page, with invented DJs and logos.
// node Tests/dj-tiles-view.mjs [folder for pictures]
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { component } from "./component.mjs";
import { casts } from "./dj-logos.mjs";

const pictures = process.argv[2];
if (pictures) mkdirSync(pictures, { recursive: true });
await component(
  {
    html: '<link rel="stylesheet" href="/test.css"><meta name="viewport" content="width=device-width"><div id="root"></div>',
    contents: `
    import "./web/src/web.css";
    import {createRoot} from "react-dom/client";
    import {useState} from "react";
    import {DjTiles} from "./src/dj-tiles";
    import {roomDjs} from "./src/stage-djs";
    import {setLogoSource} from "./src/dj-logo";
    import {ListenWaves} from "./src/listen-waves";
    import {fakeBins} from "./src/stage-demo";
    import {logos,casts} from "./Tests/dj-logos.mjs";
    window.asked=[];
    setLogoSource(ref=>{asked.push(ref);return logos[ref]});
    const songs=[["Paper Lanterns","Orla Finch"],["Night Bus","Tern"]];
    const picture=(id,show)=>{show(fakeBins(id));return()=>{}};
    const read=()=>({master:.8,decks:songs.map((_,i)=>({id:"d-"+i,playing:true,level:.7-i*.3,length:48000*240,pos:48000*(70+i*20)}))});
    function Page(){
      const [djs,set]=useState([]);
      window.show=set;
      return <main className="room">
        <header><div className="brand">Selecta <span>Radio</span></div><button className="leave">Leave</button></header>
        <div className="player">
          <div className="hero"><p className="state listening"><i/>Live</p><h1>Night Shift</h1>
            <div className="who">{djs.length} DJs<b>·</b><span>12 listening</span></div></div>
          <DjTiles djs={djs}/>
          <ListenWaves read={read} song={id=>({title:songs[+id.slice(2)][0],artist:songs[+id.slice(2)][1]})} watch={picture}/>
        </div>
      </main>;
    }
    createRoot(document.getElementById("root")).render(<Page/>);
    window.djs=(cast,count)=>casts[cast].slice(0,count);
    window.roster=()=>roomDjs([
      {role:"dj-1",name:"Altan",access:"owner",live:true,profile:{slug:"altan",id:"p1"},color:null},
      {role:"dj-2",name:"Quiet Guest",access:"listener",live:true},
      {role:"dj-3",name:"Gone",access:"member",live:false},
      {role:"dj-4",name:" ",access:"member",live:true},
      {role:"dj-5",name:"Mossfall",access:"member",live:true,color:[255,0,0],profile:null}],
      true);
  `,
  },
  async ({ call, read, navigate, until, logs }) => {
    await navigate();
    await until("!!window.show");
    for (const [device, width, height] of [
      ["wide", 1920, 1080],
      ["phone", 390, 844],
    ]) {
      await call("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: device === "phone" ? 2 : 1,
        mobile: device === "phone",
      });
      for (const cast of ["logos", "names", "extremes"])
        for (const count of [1, 2, 3, 4, 8]) {
          await read("show([]);true");
          await until('!document.querySelector(".djTiles")');
          await read(`show(djs("${cast}",${count}));true`);
          await until(
            `document.querySelectorAll(".djTiles canvas").length===${count}`,
          );
          await delay(700);
          assert.deepEqual(
            await read(
              '[...document.querySelectorAll(".djTiles canvas")].map(c=>c.ariaLabel)',
            ),
            casts[cast].slice(0, count).map((dj) => dj.name),
          );
          assert.ok(
            await read(
              "document.documentElement.scrollWidth<=innerWidth && [...document.querySelectorAll('.djTiles canvas')].every(c=>c.width>150)",
            ),
          );
          if (pictures) {
            const { data } = await call("Page.captureScreenshot", {
              format: "png",
            });
            writeFileSync(
              join(
                pictures,
                ["listen", device, cast, count].join("-") + ".png",
              ),
              Buffer.from(data, "base64"),
            );
          }
        }
    }
    const asked = await read("asked");
    assert.equal(new Set(asked).size, asked.length, "each logo is read once");
    // A DJ whose connection drops keeps the tile for a moment.
    await read('show(djs("names",2));true');
    await delay(5000);
    await read('show(djs("names",1));true');
    await delay(500);
    const tiles = 'document.querySelectorAll(".djTiles canvas").length';
    assert.equal(await read(tiles), 2);
    await until(tiles + "===2");
    await delay(4200);
    assert.equal(await read(tiles), 1);
    assert.deepEqual(await read("roster()"), [
      { name: "Altan", color: "#86e9cb", logo: "altan/p1" },
      { name: "Mossfall", color: "#ff0000" },
    ]);
    assert.deepEqual(logs, []);
    console.log("DJ tiles passed on the listener page and a phone.");
  },
);
