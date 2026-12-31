// An invited member allows Ask on the sign-in they have, through the built
// desk. The account, the browser page and the model are stand-ins.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { scene, chatControls } from "./assistant-fixture.mjs";

const account = `
{
  const bridge=window.__TAURI_INTERNALS__,original=bridge.invoke;
  window.reads=0;
  window.opened=[];
  window.approved=false;
  window.info={configured:!ask.has("out"),pending:null,lab:ask.has("lab"),vault:false,member:"test-owner",scopes:[],more:[]};
  bridge.invoke=async(cmd,a)=>{
    const req=a?.req;
    if(cmd!=="request"||req.cmd!=="selecta")return original(cmd,a);
    if(req.op==="session"){audit.push("session");return info}
    if(req.op==="account"){
      reads++;
      if(window.away)throw "Couldn’t reach Selecta.";
      info=approved?{...info,scopes:["agent:chat"],more:[]}:{...info,more:ask.has("invited")?["agent:chat"]:[]};
      return info;
    }
    if(req.op==="allow"){
      if(window.away||approved)throw "Your Selecta account can’t allow this.";
      opened.push(req.scopes);
      return null;
    }
    return original(cmd,a);
  };
}
`;
const desk = await openDesk("assistant-allow");
const { install, e, until, call, shot, dispose, edge } = desk;
const { q, click, send, done, toggle, boot } = chatControls(desk);
const allow = "[data-id=selecta-allow]";
const cancel = "[data-id=selecta-allow-cancel]";
const offer = ".askOffer";
const back = "window.dispatchEvent(new Event('selecta-account-return'))";
/** Nothing asks for the account any more, not even for a returning browser. */
async function quiet() {
  const before = await e("reads");
  await e(back);
  await delay(2300);
  assert.equal(await e("reads"), before);
}
try {
  await install(scene + account);
  for (const [who, reads] of [
    ["ordinary", 1],
    ["out", 0],
    ["lab&invited", 0],
  ]) {
    await boot(who);
    await delay(2300);
    assert.equal(await e("reads"), reads, who);
    assert.equal(await e("!!" + q(toggle)), false, who);
    assert.equal(await e('audit.includes("assistant_access")'), false, who);
  }
  // A development build has Ask in every state, on the way to having it.
  await boot("dev&out");
  await until("!!" + q(toggle));
  await shot("assistant-dev-out");
  await click(toggle);
  await until("!!" + q("[data-id=selecta-connect]"));
  await shot("assistant-dev-sign-in");
  await boot("dev");
  await until("!!" + q(toggle));
  await click(toggle);
  await until("!!" + q(allow));
  await shot("assistant-dev-ordinary");
  await boot("invited");
  await until("!!" + q(toggle));
  await click(toggle);
  await until("!!" + q(allow));
  assert.match(
    await e(q(offer) + ".innerText"),
    /Sends your questions and deck details to OpenAI/,
  );
  assert.ok(await e(q(allow) + '.closest("[data-agent-secret]")!==null'));
  await shot("assistant-offer");
  await quiet();
  await e("window.away=true");
  await click(allow);
  await until(q(offer + " [role=alert]") + '?.innerText.includes("can’t")');
  await shot("assistant-offer-refused");
  await e("window.away=false");
  await click(allow);
  await until("!!" + q(cancel));
  assert.equal(await e("!!" + q(offer + " [role=alert]")), false);
  assert.equal(
    await e(q(offer + " [role=status]") + ".innerText"),
    "Waiting for your browser…",
  );
  assert.deepEqual(await e("opened"), [["agent:chat"]]);
  await shot("assistant-offer-waiting");
  const before = await e("reads");
  await until("reads>" + before);
  await e("window.away=true");
  await until("reads>" + (before + 1));
  await e("window.away=false");
  assert.ok(await e("!!" + q(cancel)));
  await click(cancel);
  await until("!!" + q(allow));
  await quiet();
  await click(allow);
  await until("!!" + q(cancel));
  await call("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await until("!" + q(offer));
  await quiet();
  assert.equal(await e('audit.includes("assistant_access")'), false);
  await click(toggle);
  await click(allow);
  await until("!!" + q(cancel));
  await e("approved=true;" + back);
  // Ask opens where the offer was.
  await until('!!document.querySelector(".askPanel form")');
  assert.equal(await e("!!" + q(offer)), false);
  await quiet();
  await send("Hello", 'final("Ready.")');
  await done("Ready.");
  await shot("assistant-allowed");
  // Allowed, but the service gives no answer: still there, and asks again.
  await boot("dev&invited");
  await until("!!" + q(toggle));
  await e("approved=true;granted=false");
  await click(toggle);
  await click(allow);
  await until("!!" + q(toggle + "[data-off]"));
  await shot("assistant-dev-off");
  await e("granted=true");
  await click(toggle);
  await until('!!document.querySelector(".askPanel form")');
  // Allowed after an earlier Cancel. The next press finds it.
  await boot("invited");
  await until("!!" + q(toggle));
  await click(toggle);
  await until("!!" + q(allow));
  await e("approved=true");
  await click(allow);
  await until('!!document.querySelector(".askPanel form")');
  console.log(
    "An invitation, its browser page, Cancel, leaving and the switch to Ask passed.",
  );
} catch (error) {
  console.log(edge.logs.slice(-4));
  await shot("assistant-allow-failure");
  throw error;
} finally {
  await dispose();
}
