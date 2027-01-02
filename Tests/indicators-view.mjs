// Every two marks that can stand on one place, painted by the real painter
// and read back pixel by pixel. With a folder it also saves them enlarged,
// and the few of them that docs/Indicators.md shows.
// Usage: node Tests/indicators-view.mjs [png folder]
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { component } from "./component.mjs";

const folder = process.argv[2];
const contents = `
import { Painter } from "./src/wave-painter";
import { roles, whole } from "./src/indicators";
const beat=24000, at=beat*64, W=60, H=72, span=beat*4;
const phrase=(phase)=>({sections:[{at,kind:"drop",origin:"manual",phase,diamond:true}]});
const note=(role)=>({notes:[{at,hot:true,role,left:false,art:{ink:"sky",icon:"mark"},width:0,head:0,name:"",note:""}]});
const loop=(a,b)=>({loop_in:at+a*beat,loop_out:at+b*beat});
const call=(back)=>({pos:at+(back?beat:-beat),playhead:back?.75:.25,calls:{stops:{markers:[at],offset:0,length:beat*999},hideBack:!back,hideNext:back}});
const parts={phrase:phrase("rest"),inside:phrase("inside"),drop:phrase("start"),end:phrase("end"),thin:note("thin"),bold:note("bold"),top:note("top"),
 cue:{cue:at},loop:loop(0,8),out:loop(-8,0),back:call(true),next:call(false),guide:{guide:at}};
const wave=(peak)=>{const n=45000,o=new Uint8Array(n*4);for(let i=0;i<n;i++){const v=peak*(1-.4*((i/75)%1));o.set([v,v*.8,v*.6,v*.9],i*4)}return o};
const waves={light:wave(255),dark:wave(60)};
window.paint=(names,music,scale)=>{
 const lane={side:0,id:"a",rev:1,length:48000*300,pos:at+beat*1.5,fixed:true,playhead:.875,w:W,h:H,scale,text:1,beat,span,grid:0,
  color:"#39dce2",cue:-1e9,points:[],sections:[],notes:[],ruler:true,waveColor:"3band",fitQuiet:false,loop_in:0,loop_out:0,overview:false,markers:true};
 for(const name of names)Object.assign(lane,parts[name]);
 const canvas=document.createElement("canvas");
 canvas.getContext("2d",{willReadFrequently:true});
 const painter=new Painter(canvas);
 painter.setup(lane,waves[music]);
 painter.draw(undefined,0);
 return canvas;
};
const role=(name)=>name==="out"?"loop":name;
const ink=(name)=>["thin","bold","top"].includes(name)?"#4bceff":roles[role(name)].ink;
// Through a dash of what was found, clear of the arms and the heads.
const row=(canvas,scale)=>{
 const dash=whole(3,scale);
 const line=canvas.getContext("2d").getImageData(0,canvas.height-12*dash-Math.ceil(dash/2),canvas.width,1).data;
 return Array.from({length:canvas.width},(_,x)=>"#"+[0,1,2].map(i=>line[4*x+i].toString(16).padStart(2,"0")).join(""));
};
// An arrow must leave the line alone and still be seen beside it.
window.arrow=(low,call,music,scale)=>{
 const canvas=paint([low,call],music,scale),line=row(canvas,scale),ctx=canvas.getContext("2d");
 const first=line.indexOf(ink(low)),last=line.lastIndexOf(ink(low));
 const y=Math.round(canvas.height*.66),x=call==="next"?last+Math.round(4*scale):first-Math.round(4*scale);
 const hex="#"+[...ctx.getImageData(x,y,1,1).data].slice(0,3).map(v=>v.toString(16).padStart(2,"0")).join("");
 return {width:last-first+1,want:whole(roles[role(low)].width,scale),arrow:hex===ink(call)};
};
window.read=(low,high,music,scale)=>{
 const canvas=paint([low,high],music,scale),line=row(canvas,scale);
 const first=line.indexOf(ink(high)),last=line.lastIndexOf(ink(high));
 let left=0,right=0;
 while(line[first-1-left]===ink(low))left++;
 while(line[last+1+right]===ink(low))right++;
 return {core:last-first+1,want:whole(roles[role(high)].width,scale),left,right,first};
};
window.sheet=(pairs)=>{
 document.body.replaceChildren();
 for(const pair of pairs){
  const box=document.createElement("figure"),name=document.createElement("figcaption");
  name.textContent=pair.join(" + ");
  for(const music of ["light","dark"]){
   const canvas=paint(pair,music,1);
   canvas.style.cssText="width:"+W*4+"px;height:"+H*4+"px;image-rendering:pixelated";
   box.append(canvas);
  }
  box.append(name);document.body.append(box);
 }
 return document.documentElement.scrollHeight;
};
`;
const order = [
  ["phrase", "inside", "end"],
  ["drop"],
  ["thin", "bold"],
  ["top"],
  ["cue"],
  ["loop", "out"],
  ["guide"],
];
const lines = order.slice(0, 5).flat();
const calls = lines.flatMap((low) => [
  [low, "back"],
  [low, "next"],
]);
// Two phrases, or two saved points, on one place are one mark.
const kinds = [
  ["phrase", "inside", "end", "drop"],
  ["thin", "bold", "top"],
];
const pairs = order.flatMap((lows, i) =>
  lows.flatMap((low) =>
    order
      .slice(i + 1)
      .flat()
      .filter((high) => !kinds.some((k) => k.includes(low) && k.includes(high)))
      .map((high) => [low, high]),
  ),
);
await component(
  {
    html: `<style>body{margin:0;padding:8px;display:grid;grid-template-columns:repeat(3,484px);gap:12px;background:#1a212c;color:#e9f0fc;font:16px Segoe UI}
      figure{margin:0;display:grid;grid-template-columns:auto auto;gap:4px}figcaption{grid-column:1/-1}</style>`,
    contents,
  },
  async ({ call, read, navigate, until, logs }) => {
    await navigate();
    await until("!!window.sheet");
    for (const scale of [1, 1.25, 1.5, 2])
      for (const music of ["light", "dark"]) {
        for (const [low, call] of calls) {
          const seen = await read(
            `arrow(${JSON.stringify([low, call, music, scale]).slice(1, -1)})`,
          );
          const name = `${call} on ${low}, ${music}, ${scale}: ${JSON.stringify(seen)}`;
          assert.ok(seen.arrow && seen.width === seen.want, name);
        }
        for (const [low, high] of pairs) {
          const seen = await read(
            `read(${JSON.stringify([low, high, music, scale]).slice(1, -1)})`,
          );
          const name = `${high} on ${low}, ${music}, ${scale}: ${JSON.stringify(seen)}`;
          assert.ok(seen.first >= 0, name);
          assert.equal(seen.core, seen.want, name);
          assert.ok(seen.left >= 1 && seen.left === seen.right, name);
        }
      }
    console.log(pairs.length + " pairs show both marks with even edges.");
    if (folder) {
      mkdirSync(folder, { recursive: true });
      const few = [
        ["drop", "back"],
        ["drop", "cue"],
        ["drop", "bold"],
        ["phrase", "thin"],
        ["thin", "loop"],
        ["end", "guide"],
      ];
      for (const [name, rows] of [
        ["indicators-few", few],
        ["indicators", [...calls, ...pairs]],
      ]) {
        const height = await read(`sheet(${JSON.stringify(rows)})`);
        const { data } = await call("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: 1492, height, scale: 1 },
        });
        writeFileSync(join(folder, name + ".png"), Buffer.from(data, "base64"));
      }
    }
    assert.deepEqual(logs, []);
  },
);
