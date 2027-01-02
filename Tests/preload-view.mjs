// Selection changes use the live pane's read-ahead path and the real job menu.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { install, navigate, e, until, dispose, shot } =
  await openDesk("preload");
try {
  await install(
    mock +
      `
    {
      window.reads=[];
      window.el=id=>document.querySelector('[data-id="'+id+'"]');
      window.row=i=>document.querySelectorAll('[data-pane="0"] [data-track]')[i];
      const real=window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
        if(a?.req?.cmd==="prepare_local"){
          reads.push(a.req);
          return;
        }
        return real(cmd,a);
      };
    }
  `,
  );
  await navigate("library=120&empty");
  await until("!!window.row?.(3) && !!el('background-work')");
  await e("row(1).click()");
  await until("reads.at(-1)?.keys.includes(row(1).dataset.track)");
  await e("el('background-work').click()");
  await until("!!document.querySelector('.workPanel:popover-open')");
  await e("el('work-preload').click()");
  await until(
    "el('work-preload').innerText==='Resume' && reads.at(-1)?.keys.length===0",
  );
  await shot("preload-paused");
  const last = await e("reads.at(-1).serial");
  await e("row(3).click()");
  await delay(500);
  assert.equal(await e("reads.at(-1).serial"), last);
  await e("el('work-preload').click()");
  await until("reads.at(-1)?.keys.includes(row(3).dataset.track)");
  assert.ok((await e("reads.at(-1).serial")) > last);
  assert.ok(
    await e(
      "reads.every(t=>t.keys.length<=3 && t.keys.length===t.epochs.length)",
    ),
  );
  await e("el('work-preload').click()");
  await until("reads.at(-1)?.keys.length===0");
  await navigate("library=120&empty");
  await until("!!window.row?.(1) && !!el('background-work')");
  await e("row(1).click()");
  await until("reads.at(-1)?.keys.includes(row(1).dataset.track)");
  // Other DJs in the room change nothing: the reads stay on this computer.
  await navigate("library=120&empty&room");
  await until("!!window.row?.(1) && !!el('background-work')");
  await e("row(1).click()");
  await until("reads.at(-1)?.keys.includes(row(1).dataset.track)");
  console.log(
    "Automatic local read-ahead, cancellation, fresh selection and session reset passed",
  );
} finally {
  await dispose();
}
