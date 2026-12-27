// The two Windows relay rehearsals launch their own copies of the app.
// Only inspect the WebView in the profile created by the caller.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function waitForRelay(port) {
  for (let i = 0; ; i++) {
    assert.ok(i < 600, "The local relay did not start");
    try {
      if ((await globalThis.fetch(`http://127.0.0.1:${port}/health`)).ok) break;
    } catch {
      await delay(500);
    }
  }
}

async function findPage({ root, child, name, attempts, interval }) {
  const data = join(root, "WebView");
  let page;
  for (let i = 0; i < attempts && !page; i++) {
    await delay(interval);
    assert.equal(child.exitCode, null, name + " closed");
    try {
      const file = readdirSync(data, { recursive: true }).find((f) =>
        f.endsWith("DevToolsActivePort"),
      );
      const devtools = parseInt(readFileSync(join(data, file), "utf8"), 10);
      page = (
        await (
          await globalThis.fetch(`http://127.0.0.1:${devtools}/json/list`)
        ).json()
      ).find((p) => p.type === "page" && /tauri\.localhost/.test(p.url));
    } catch {
      // Still starting.
    }
  }
  assert.ok(page, name + " has no window");
  return page;
}

export async function labPage(options) {
  const { name, onEvent } = options;
  const page = await findPage(options);
  const socket = new globalThis.WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    socket.onopen = ok;
    socket.onerror = fail;
  });
  let id = 0;
  const waiting = new Map();
  socket.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.method) onEvent?.(m);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  };
  const call = async (method, params = {}) => {
    const n = ++id;
    const reply = new Promise((ok) => waiting.set(n, ok));
    socket.send(JSON.stringify({ id: n, method, params }));
    const { result, error } = await reply;
    if (error) throw Error(method + " " + error.message);
    return result;
  };
  const evaluate = async (expression) => {
    const r = await call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails)
      throw Error(
        name +
          ": " +
          (r.exceptionDetails.exception?.description ??
            r.exceptionDetails.exception?.value ??
            r.exceptionDetails.text),
      );
    return r.result.value;
  };
  return { call, evaluate };
}
