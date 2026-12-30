import assert from "node:assert/strict";
import console from "node:console";
import { openDesk } from "./view-fixture.mjs";
import { scene, chatControls } from "./assistant-fixture.mjs";

const desk = await openDesk("assistant-list");
const { install, e, until, shot, dispose, edge } = desk;
const { q, click, send, done, confirm, boot, open } = chatControls(desk);
const setup =
  scene +
  `
{
 const b=window.__TAURI_INTERNALS__,orig=b.invoke;
 const first=songs[0].id;
 window.currentList=()=>catalog.playlists.find(l=>l.key==="mine-1");
 Object.assign(currentList(), {name:"Session",ids:[first,first,songs[3].id],rows:["first","again","third"],group:"crate",notes:{again:"Hold"}});
 catalog.folders=[{key:"crate",name:"Practice"}];
 let generation=8;
 b.invoke=async(cmd,a)=>{
   if(cmd!=="request")return orig(cmd,a);
   const r=a.req;
   if(r.cmd==="library")return structuredClone({...await orig(cmd,a),generation});
   if(r.cmd!=="playlist"||r.action==="own")return orig(cmd,a);
   writes.push(r);
   const list=catalog.playlists.find(l=>l.key===r.key);
   const old=currentList();
   switch(r.action){
     case "place": {
       const i=r.from, t=r.anchor.index;
       if(old.rows[i]!==r.row || old.ids[i]!==r.id || old.rows[t]!==r.anchor.row || old.ids[t]!==r.anchor.id)throw Error("Row moved");
       for(const array of [old.rows,old.ids])array.splice(t,0,array.splice(i,1)[0]);
       break;
     }
     case "substitute": {
       if(old.rows[r.index]!==r.row || old.ids[r.index]!==r.id)throw Error("Wrong occurrence");
       old.ids[r.index]=r.replacement;
       old.rows[r.index]="replacement-"+generation;
       break;
     }
     case "insert": {
       if(r.key==="mine-queue"&&!list)catalog.playlists.unshift({name:"Play queue",key:r.key,folder:[],ids:r.ids});
       else {
         const at=r.anchor?.index??list.ids.length;
         list.ids.splice(at,0,...r.ids);
         list.rows.splice(at,0,...r.ids.map(id=>"add-"+id));
       }
       break;
     }
     case "remove_rows":for(const [i,id] of r.rows) {
       if(list.ids[i]!==id || r.keys[i]!==list.rows[i])throw Error("Invalid occurrence");
       list.ids.splice(i,1);list.rows.splice(i,1);
     } break;
     case "restore":list.ids=r.before;list.rows=r.keys;break;
     case "folder_new":catalog.folders.push({key:"new",name:r.name});break;
     case "folder_name":catalog.folders.find(f=>f.key===r.key).name=r.name;break;
     case "folder_move":list.group=r.group;break;
     case "folder_delete":catalog.folders=catalog.folders.filter(f=>f.key!==r.key);break;
     case "create":catalog.playlists.unshift({key:"mine-99",name:r.name,folder:[],ids:r.ids??[]});break;
     case "rename":list.name=r.name;break;
     case "delete":catalog.playlists=catalog.playlists.filter(l=>l.key!==r.key);break;
     default:throw Error("Unexpected edit "+r.action);
   }
   snap.token++;generation++;
   return {};
 };
 window.actual=()=>currentList().ids.map(id=>songs.findIndex(s=>s.id===id));
}
`;

const list =
  'tool("playlists",{query:"Session"}),tool("contents",{playlist:"p1"})';
const songs = 'tool("search",{query:"Calibration"})';
async function edit(text, tools, accept = true) {
  const n = await e("writes.length");
  await send(text, tools + ',final("Finished changes.")');
  await until("!!" + q(confirm));
  assert.equal(await e("writes.length"), n);
  await click(accept ? confirm : ".askConfirm button");
  await done(accept ? "Finished changes." : "Cancelled");
  assert.equal(await e("writes.length"), n + Number(accept));
}
async function undo(expected) {
  const n = await e("writes.length");
  await until('!!document.querySelector("[data-id=undo]")');
  await click("[data-id=undo]");
  await until("writes.length>" + n);
  assert.deepEqual(await e("actual()"), expected);
}
try {
  await install(setup);
  await boot("member=list-operator");
  await open();
  const sub =
    list +
    "," +
    songs +
    ',tool("playlist",{action:"substitute",playlist:"p1",position:2,track:"t2"})';
  await edit("Substitute track two", sub, false);
  assert.deepEqual(await e("actual()"), [0, 0, 3]);
  await edit("Change only the second occurrence", sub);
  assert.equal(await e("writes.at(-1).row"), "again");
  assert.deepEqual(await e("actual()"), [0, 1, 3]);
  await undo([0, 0, 3]);
  await edit(
    "Move the first occurrence to third",
    list + ',tool("playlist",{action:"reorder",playlist:"p1",from:1,to:3})',
  );
  assert.deepEqual(await e("actual()"), [0, 3, 0]);
  await undo([0, 0, 3]);
  await edit(
    "Insert the second track at the front",
    list +
      "," +
      songs +
      ',tool("playlist",{action:"add",playlist:"p1",tracks:["t2"],position:1})',
  );
  assert.deepEqual(await e("actual()"), [1, 0, 0, 3]);
  const remove =
    list + ',tool("playlist",{action:"remove",playlist:"p1",positions:[3]})';
  await edit("Remove row 3", remove, false);
  await edit("Remove row 3", remove);
  assert.deepEqual(await e("actual()"), [1, 0, 3]);
  await undo([1, 0, 0, 3]);
  await edit(
    "Create a folder",
    'tool("playlist",{action:"create_folder",name:"Drafts"})',
  );
  await edit(
    "File this set",
    list +
      ',tool("playlists",{foldersOnly:true,query:"Drafts"}),tool("playlist",{action:"move",playlist:"p1",folder:"f1"})',
  );
  assert.equal(await e("currentList().group"), "new");
  const folder = 'tool("playlists",{foldersOnly:true,query:"Drafts"})';
  await edit(
    "Rename its folder",
    folder +
      ',tool("playlist",{action:"rename_folder",folder:"f1",name:"Early sets"})',
  );
  assert.equal(await e("catalog.folders[1].name"), "Early sets");
  await edit(
    "Remove the folder",
    'tool("playlists",{foldersOnly:true,query:"Early sets"}),tool("playlist",{action:"delete_folder",folder:"f1"})',
  );
  assert.equal(await e("catalog.folders.length"), 1);
  assert.deepEqual(await e("actual()"), [1, 0, 0, 3]);
  await edit(
    "Create a two-track set",
    songs +
      ',tool("playlist",{action:"create",name:"Two test tracks",tracks:["t2","t1"]})',
  );
  assert.deepEqual(
    await e("catalog.playlists[0].ids.map(id=>songs.findIndex(t=>t.id===id))"),
    [1, 0],
  );
  await edit("Queue both", songs + ',tool("queue",{tracks:["t2","t1"]})');
  assert.equal(await e("catalog.playlists[0].key"), "mine-queue");
  assert.deepEqual(
    await e("catalog.playlists[0].ids.map(id=>songs.findIndex(t=>t.id===id))"),
    [1, 0],
  );
  console.log(
    "Playlist positions, duplicates, approvals, Undo, folders and queue passed.",
  );
} catch (err) {
  console.log(
    await e(
      '[window.writes?.at(-1)?.action,window.asked?.at(-1)?.context?.results?.at(-1)?.result?.error,document.querySelector(".askPanel")?.innerText.slice(-450)]',
    ),
  );
  console.log(edge.logs.slice(-5));
  await shot("assistant-list-failure");
  throw err;
} finally {
  await dispose();
}
