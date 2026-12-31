// Fresh copies of the library arrive as Vault transfers finish.
// Usage: node Tests/library-refresh-view.mjs [png folder] [dist folder]
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const desk = await openDesk(
  "library-refresh",
  process.argv[2],
  () => process.argv[3],
);
try {
  const { e, call, until, install, navigate, shot, edge } = desk;
  await install(
    mock +
      `
    catalog.linked.items.absent={fields:{Name:"Unavailable"},issue:"File not found",cues:[],tempos:[],markers:[]};
    catalog.playlists[0].ids=[id(0),id(1),id(0),"absent"];
    catalog.playlists[1].ids=[];
    window.libraryReads=0;
    const original=__TAURI_INTERNALS__.invoke;
    __TAURI_INTERNALS__.invoke=async(cmd,args)=>{
      if(args?.req?.cmd==="library") libraryReads++;
      const reply=await original(cmd,args);
      return args?.req?.cmd==="library"?structuredClone(reply):reply;
    };
    window.sorts=0;
    window.Worker=class extends Worker {
      constructor(url,options){
        super(url,options);
        if(options?.name==="Track order")sorts++;
      }
    };
    window.refresh=()=>dispatchEvent(new Event("vault-library"));
    window.pane=i=>document.querySelector('[data-pane="'+i+'"]');
    window.find=(i,q)=>pane(i)?.querySelector(q);
    window.reset=i=>find(i,".resetResults button");
    window.geometry=()=>[0,1].map(i=>{
      const list=find(i,".songs"),row=find(i,"[data-track]");
      const title=document.createRange();
      title.selectNodeContents(row.querySelector(".rowTitle"));
      return [list.scrollTop,row.dataset.track,row.getBoundingClientRect().y,title.getBoundingClientRect().y];
    });
  `,
  );
  const type = async (pane, name, text) => {
    await e(`find(${pane}, '[aria-label="${name}"]').select()`);
    await call("Input.insertText", { text });
  };
  const results = async (shown, hidden, action, disabled = false) => {
    await until(
      `find(0,".rowCount")?.textContent==="${shown}" && !pane(0).matches("[aria-busy=true]")`,
    );
    assert.deepEqual(
      await e(
        `[reset(0)?.innerText,reset(0)?.disabled,find(0,".resetResults > span")?.textContent ?? null]`,
      ),
      [
        action,
        disabled,
        await e(`${hidden} ? (${hidden}).toLocaleString()+" hidden" : null`),
      ],
    );
  };
  await navigate("library=12000&playing");
  await until(`[0,1].every(i=>find(i,".rowCount")?.textContent==="12005")`);
  await e('find(1,"[data-source=all]").click()');
  await until(
    'find(1,"[data-id=sort-title]").dataset.sort==="ascending" && pane(1).ariaBusy==="false"',
  );
  await type(0, "Search", "Orchard Wire");
  for (const i of [0, 1]) await type(i, "Target BPM", "174");
  const sizes = await e(`[0,1].map(i=>{
    const field = find(i,".quick .bpmFilter input"), key=find(i,".quick button.keyTrigger");
    return [field.clientWidth,field.scrollWidth,key.clientWidth,key.scrollWidth];
  })`);
  for (const [bpm, needed, key, expanded] of sizes) {
    assert.ok(bpm > 0 && bpm <= 48 && needed <= bpm + 1, JSON.stringify(sizes));
    assert.ok(
      key > 0 && key <= 80 && expanded <= key + 1,
      JSON.stringify(sizes),
    );
  }
  await until(`[0,1].every(i=>reset(i)?.innerText==="Clear filters")`);
  // Keep a single result in the first pane and scroll the second one to
  // where losing the footer would move the list by exactly one pixel.
  await e(`{
    const list=find(1,".songs");
    list.scrollTop=list.scrollHeight-list.clientHeight-find(1,".resetResults").offsetHeight+1;
  }`);
  await until("!!find(1,\"[data-position='12005']\")");
  const before = await e(`{
    window.nodes=[0,1].flatMap(i=>[reset(i), find(i,"[data-track]")]);
    window.busy=[];
    window.observe=new MutationObserver(changes=>busy.push(...changes.map(m=>m.target.dataset.pane)));
    observe.observe(document.querySelector(".crate"),{subtree:true,attributeFilter:["aria-busy"]});
    [sorts,geometry()];
  }`);
  assert.ok(before[0] > 0);
  await e(
    'catalog.selecta_vault=[id(0)]; songs[0].artist="Updated artist"; libraryReads=0; for(let i=0;i<21;i++) refresh()',
  );
  await until(
    `!!find(0,'[aria-label="In your vault"]') && find(0,"[data-track]").ariaLabel.includes("Updated artist")`,
  );
  await e(
    "new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))",
  );
  assert.equal(await e("libraryReads"), 2);
  assert.deepEqual(await e("[sorts,geometry()]"), before);
  assert.deepEqual(await e("observe.disconnect(); busy"), []);
  assert.ok(await e("nodes.every(node=>node.isConnected)"));
  await results(1, 12004, "Clear filters");
  assert.deepEqual(
    await e(`[reset(1).disabled,find(1,".resetResults > span"),
    getComputedStyle(reset(1)).color===getComputedStyle(reset(0)).color]`),
    [false, null, false],
  );
  await e('find(1,".songs").scrollTop=find(1,".songs").scrollHeight');
  await shot("library-refresh");

  // A real title change must sort again, with the same footer and count
  // while the worker is busy. The new title still matches the search.
  await e(`{
    window.pendingCounts=[];
    window.watchCount=new MutationObserver(()=>{
      if(pane(0).ariaBusy==="true")pendingCounts.push(find(0,".resetResults > span")?.innerText);
    });
    watchCount.observe(pane(0),{attributeFilter:["aria-busy"]});
    songs[0].title="A new Orchard Wire";
    refresh();
  }`);
  await until(
    'find(0,".trackCell").innerText==="A new Orchard Wire" && pane(0).ariaBusy==="false"',
  );
  assert.ok((await e("sorts")) > before[0], "a changed title must sort again");
  assert.ok(await e("nodes[0]===reset(0)"));
  assert.deepEqual(await e("watchCount.disconnect(); pendingCounts"), [
    await e('(12004).toLocaleString()+" hidden"'),
  ]);

  // One reset clears both the search and BPM in just the requested pane.
  await e("reset(0).click()");
  await results(12005, 0, "Clear filters", true);
  assert.deepEqual(
    await e(`[find(0,'input[aria-label="Search"]').value,
    find(0,'.quick .bpmFilter input').value, find(1,'.quick .bpmFilter input').value]`),
    ["", "", "174"],
  );
  assert.equal(await e('find(0,".trackCell").innerText'), "A new Orchard Wire");

  // Both buttons start again at the top, wherever the list was and
  // whichever track was selected.
  for (const button of ["reset(0)", 'find(0,"[data-id=clear-filters-0]")']) {
    await type(0, "Search", "Night Drive");
    await until(
      '+find(0,".rowCount").textContent<12005 && pane(0).ariaBusy==="false"',
    );
    await e(
      'find(0,".songs").scrollTop=find(0,"[data-track]").offsetHeight*245',
    );
    await until(`!!find(0,"[data-position='250']")`);
    await e(`find(0,"[data-position='250']").click()`);
    await e(button + ".click()");
    await results(12005, 0, "Clear filters", true);
    await until(
      `find(0,".songs").scrollTop===0 && !!find(0,"[data-position='1']")`,
    );
  }

  // Count playlist occurrences, including repeats. Missing files have a
  // separate control and stay out of the count unless explicitly shown.
  await e('find(0,"[data-source=mine-1]").click()');
  await results(3, 0, "Clear filters", true);
  await type(0, "Search", "Late Signal");
  await results(1, 2, "Clear search");
  await e('find(0,"[data-id=clear-filters-0]").click()');
  await results(3, 0, "Clear filters", true);
  await type(0, "Search", "No such artist");
  await results(0, 3, "Clear search");
  assert.ok(await e('find(0,".songs").innerText.includes("No matches")'));
  assert.ok(
    await e(`(() => {
    const box = q => find(0, q).getBoundingClientRect();
    const label = box(".trackFooter > p");
    const count = box(".resetResults > span");
    const clear = box(".resetResults button");
    const mid = r => r.y + r.height / 2;
    return Math.abs(mid(label) - mid(clear)) < 2 &&
      Math.abs(mid(count) - mid(clear)) < 2 && label.right < count.left &&
      count.right < clear.left && count.left - label.right < 22;
  })()`),
    "the empty result, count and reset action form one compact row",
  );
  await shot("empty-filter-results");
  await e("reset(0).click()");
  await results(3, 0, "Clear filters", true);
  await e('find(0,"[data-id=missing-0]").click()');
  await results(4, 0, "Clear filters");
  await type(0, "Search", "Late Signal");
  await results(1, 3, "Clear filters");
  await e("reset(0).click()");
  await results(3, 0, "Clear filters", true);
  await e('find(0,"[data-source=mine-2]").click()');
  await results(0, 0, "Clear filters", true);
  assert.ok(await e('find(0,".songs").innerText.includes("No tracks")'));
  assert.deepEqual(edge.logs, []);
  console.log("Vault refresh, split list positions and filter counts passed.");
} finally {
  await desk.dispose();
}
