// Exercise the browser's real dialog stack, including native Escape cancellation.
import assert from "node:assert/strict";
import console from "node:console";
import { component } from "./component.mjs";

await component(
  {
    html: '<link rel="stylesheet" href="/test.css"><main></main><style>dialog{width:320px;min-height:160px;}dialog dialog{width:210px}</style>',
    contents: `
      import { createRoot } from "react-dom/client";
      import { useState } from "react";
      import { Pop } from "./src/widgets";
      const root=createRoot(document.querySelector("main"));
      window.closedBy=[];
      function Demo({policy}){
        const [inner,stack]=useState(false);
        return <Pop title="Outer" dismissal={policy}
          close={()=>{closedBy.push("outer");root.render(null)}}>
          <button data-id="nest" onClick={()=>stack(true)}>More</button>
          {inner && <Pop title="Inner" close={()=>{closedBy.push("inner");stack(false)}}>Second</Pop>}
        </Pop>
      }
      window.show=policy=>root.render(<Demo policy={policy} />);
      show();
    `,
  },
  async ({ call, read, until, navigate }) => {
    await navigate();
    const count = (n) =>
      until("document.querySelectorAll('dialog[open]').length===" + n);
    const show = async (policy = "any") => {
      await read("show(" + JSON.stringify(policy) + ")");
      await until(
        "document.querySelector('dialog[open]')?.dataset.dismissal===" +
          JSON.stringify(policy),
      );
    };
    const escape = async () => {
      for (const type of ["rawKeyDown", "keyUp"])
        await call("Input.dispatchKeyEvent", {
          type,
          key: "Escape",
          code: "Escape",
          windowsVirtualKeyCode: 27,
        });
    };
    const press = async (start, end = start) => {
      for (const [type, [x, y]] of [
        ["mousePressed", start],
        ["mouseMoved", end],
        ["mouseReleased", end],
      ])
        await call("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: "left",
          buttons: type === "mouseReleased" ? 0 : 1,
          clickCount: 1,
        });
    };
    const x = "document.querySelector('dialog[open] .popHead .modalDismiss')";
    await count(1);
    const [cx, cy] = await read(
      "(()=>{const r=document.querySelector('dialog').getBoundingClientRect();return [r.x+r.width/2,r.bottom-12]})()",
    );
    const back = [3, 3],
      inside = [cx, cy];
    await press(inside, back);
    await press(back, inside);
    await press(inside);
    await count(1);
    await read("document.querySelector('[data-id=nest]').click()");
    await count(2);
    await escape();
    await count(1);
    assert.deepEqual(await read("closedBy"), ["inner"]);
    await press(back);
    await count(0);
    await show("explicit");
    await press(back);
    await count(1);
    await escape();
    await count(0);
    await show("locked");
    await press(back);
    await escape();
    assert.ok(await read(x + ".disabled"));
    await read(x + ".click()");
    await count(1);
    await show();
    const corner = await read(`(()=>{
      const button=${x}, dialog=button.closest("dialog");
      const r=button.getBoundingClientRect(), d=dialog.getBoundingClientRect();
      const radius=parseFloat(getComputedStyle(button).borderBottomLeftRadius);
      return {
        top:r.top-d.top-dialog.clientTop,
        right:d.left+dialog.clientLeft+dialog.clientWidth-r.right,
        roundedRectangle:r.width>r.height && radius>0 && radius<r.height/2,
        point:[r.right-5,r.top+5],
      };
    })()`);
    assert.equal(corner.top, 0);
    assert.equal(corner.right, 0);
    assert.ok(corner.roundedRectangle);
    await press(corner.point);
    await count(0);
    assert.deepEqual(await read("closedBy"), [
      "inner",
      "outer",
      "outer",
      "outer",
    ]);
    console.log(
      "Dialog stack, backdrop, drag, explicit dismissal, busy lock and corner X passed.",
    );
  },
);
