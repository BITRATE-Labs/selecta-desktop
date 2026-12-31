import assert from "node:assert/strict";
import { chatControls } from "./assistant-fixture.mjs";

export const clearChat = '.askHeader [aria-label="Clear chat"]';

async function checkCompactPrompt({ e, until, size }) {
  const reset = await e(
    "document.documentElement.style.getPropertyValue('--text-scale')",
  );
  try {
    for (const [width, height, scale] of [
      [760, 400, 2.25],
      [420, 300, 2.25],
      [420, 300, 0.8],
    ]) {
      await size(width, height);
      await e(
        "document.documentElement.style.setProperty('--text-scale', '" +
          scale +
          "')",
      );
      await until(`(() => {
        const panel = report('.askPanel'), form = report('.askPanel form');
        const controls = document.querySelectorAll('.askHeader button, .askClear button');
        return controls.length === 6 && (!form.height || form.bottom <= panel.bottom)
          && [...controls].every(b => {
            const r = b.getBoundingClientRect();
            return r.right <= panel.right && r.bottom <= panel.bottom
              && b.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
          });
      })()`);
    }
  } finally {
    await e(
      "document.documentElement.style.setProperty('--text-scale', " +
        JSON.stringify(reset) +
        ")",
    );
    await size(760, 432);
  }
}

export async function checkClear(desk) {
  const { e, until, shot, call, size } = desk;
  const { q, click, boot, open, toggle } = chatControls(desk);
  const prompt = ".askClear";
  const row = ".askExchange";
  const cancel = prompt + " button:first-child";
  const remove = prompt + " button:last-child";
  const has = (selector) => e("!!" + q(selector));
  const point = async (selector) => {
    const rect = await e("report(" + JSON.stringify(selector) + ")");
    for (const type of ["mousePressed", "mouseReleased"]) {
      await call("Input.dispatchMouseEvent", {
        type,
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
        button: "left",
        clickCount: 1,
      });
    }
  };
  await size(760, 432);
  await until("report('.askPanel').bottom <= 432");
  const trash = await e("report(" + JSON.stringify(clearChat) + ")");
  const close = await e("report('.askHeader > button:last-child')");
  const panel = await e("report('.askPanel')");
  assert.ok(trash.width >= 32 && trash.height >= 32);
  assert.equal(trash.y, close.y);
  assert.equal(trash.height, close.height);
  assert.equal(trash.width, close.width);
  assert.ok(trash.right <= close.x);
  assert.ok(panel.right - close.right <= 2 && close.y - panel.y <= 2);

  await point(clearChat);
  await until("document.activeElement === " + q(cancel));
  assert.ok(await e("report('.askPanel').bottom <= report('footer').top"));
  for (const selector of [cancel, remove])
    assert.ok(
      await e(`(() => {
      const b=${q(selector)};
      const r=b.getBoundingClientRect();
      return b.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2))
        && r.bottom <= report(".askClear").bottom;
    })()`),
      selector + " remains clickable with a long transcript",
    );
  await shot("assistant-clear");
  await checkCompactPrompt(desk);
  for (const type of ["keyDown", "keyUp"])
    await call("Input.dispatchKeyEvent", {
      type,
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
  await until("!" + q(prompt));
  assert.ok(await has(row));
  assert.ok(await e("document.activeElement === " + q(clearChat)));
  await click(clearChat);
  await point(cancel);
  assert.ok(await has(row));
  await click(clearChat);
  await click(toggle);
  await open();
  assert.equal(await has(prompt), false);
  assert.ok(await has(row));

  // A failed storage write must leave the old transcript in view.
  await click(clearChat);
  await e(
    "window.originalRemove = Storage.prototype.removeItem; Storage.prototype.removeItem = function(key) { if (key.endsWith('selecta-assistant-v1:test-owner')) throw Error('read-only'); return originalRemove.call(this, key) }; true",
  );
  try {
    await click(remove);
    await until("!!" + q(prompt + ' [role="alert"]'));
    assert.ok(await has(row));
  } finally {
    await e("Storage.prototype.removeItem = originalRemove; true");
  }
  await point(remove);
  await until("!!" + q(".askIntro"));
  assert.equal(await has(prompt), false);
  assert.ok(await e(q(clearChat) + ".disabled"));
  assert.ok(
    await e("document.activeElement === " + q(".askPanel form textarea")),
  );
  await size(1920, 1080);
  await boot("member=test-owner");
  await open();
  assert.equal(await has(row), false);
}
