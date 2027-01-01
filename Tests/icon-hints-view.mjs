// An icon never stands alone. It has words beside it, or it says on hover what
// it is. Walks every page and mode a DJ sees without opening a track.
import assert from "node:assert/strict";
import console from "node:console";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, call, e, size, shot, until, dispose } =
  await openDesk("icon-hints");
// Marks that repeat what the words or the control around them already say.
const nameless = `(()=>{
  const seen=(el)=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);
    return r.width>3&&r.height>3&&r.right>0&&r.left<innerWidth&&r.bottom>0&&r.top<innerHeight&&s.visibility!=="hidden"&&+s.opacity>.05&&!el.closest("[inert]")};
  const words=(el)=>[...el.childNodes].some(n=>n.nodeType===3?n.data.trim().length>1:n.nodeType===1&&!["svg","CANVAS","STYLE"].includes(n.nodeName)&&seen(n)&&n.innerText?.trim().length>1);
  const bad=new Set();
  for(const svg of document.querySelectorAll("svg")){
    // Larger drawings are pictures. A magnifier's words are in its field.
    if(!seen(svg)||svg.getBoundingClientRect().width>40||svg.closest(".brand")||svg.parentElement.querySelector("input[placeholder]"))continue;
    const control=svg.closest("button,[role=button],label,a,summary,[role=menuitem]");
    // Words beside a mark name it, unless they belong to other controls there.
    const beside=svg.parentElement;
    const ok=svg.closest("[data-hint]")||svg.querySelector("title")||(control?words(control)||control.matches("button[aria-label]"):words(beside)&&!beside.querySelector("button,select,input"));
    if(!ok){const at=svg.closest("[data-id],[class]:not(svg)");
      bad.add((svg.closest("header,footer,.deck,.mixer,.songs,.library,dialog")?.className||svg.closest("header,footer,dialog")?.nodeName||"page")+" > "+(at?.dataset?.id||at?.className||at?.nodeName))}
  }
  return [...bad]})()`;
try {
  await install(mock);
  const found = {};
  for (const query of [
    "library=80",
    "library=80&playing&flx",
    "library=80&visuals&decks=2",
    "empty",
  ]) {
    await navigate(query);
    await until('!!document.querySelector("footer .zoom")');
    for (const [w, h] of [
      [1024, 700],
      [1366, 768],
      [1920, 1080],
      [2560, 1440],
    ]) {
      await size(w, h);
      await e("new Promise(r=>setTimeout(r,350))");
      for (const name of await e(nameless))
        (found[name] ??= []).push(query + " " + w);
    }
  }
  // The name of an icon button really comes up on hover.
  for (const [target, words] of [
    ["footer .zoom > svg", "Waveform zoom"],
    ['[data-id="zoom-in"]', "Zoom in"],
    ['[data-id="centerCross"]', "Center crossfader"],
  ]) {
    await e(
      `(()=>{const r=document.querySelector(${JSON.stringify(target)}).getBoundingClientRect();window.spot=[r.left+r.width/2,r.top+r.height/2]})()`,
    );
    const [x, y] = await e("window.spot");
    await call("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: 5,
      y: 300,
    });
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await until(
      `document.querySelector(".deckHint strong")?.textContent===${JSON.stringify(words)}`,
    );
  }
  if (Object.keys(found).length) await shot("nameless");
  assert.deepEqual(found, {}, "Icons without words or a hint");
  console.log("Every icon has words or a hint");
} finally {
  await dispose();
}
