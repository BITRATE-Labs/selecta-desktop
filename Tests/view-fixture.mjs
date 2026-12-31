// A view may save pictures outside its disposable profile. Only ever remove
// the directory this fixture made, never the caller's output folder.
import console from "node:console";
import process from "node:process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, controls, serve } from "../web/cdp.mjs";

export function viewFixture(name, folder, flags = []) {
  const temp = mkdtempSync(join(tmpdir(), "selecta-" + name + "-"));
  const shots = resolve(folder ?? temp);
  mkdirSync(shots, { recursive: true });
  return {
    temp,
    shots,
    serve: (dist = "dist") => serve(resolve(dist)),
    // browser() defaults to muted software rendering.
    open: (profile = "profile") => browser(join(temp, profile), shots, flags),
    async removeWithRetries(edge, server) {
      await edge?.close();
      server.close();
      rmSync(temp, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 200,
      });
    },
    async disconnectAndDiscard(edge, server) {
      edge?.close();
      server.close();
      server.closeAllConnections();
      await delay(500);
      try {
        rmSync(temp, { recursive: true, force: true });
      } catch {
        // Edge may still be letting go of its profile.
      }
    },
  };
}

// A single window owns its server. More involved fixtures open several
// profiles, or wait for the browser to release files before cleanup.
export async function openWindow(suite, dist) {
  const server = await suite.serve(dist);
  const edge = await suite.open().catch((error) => {
    server.close();
    throw error;
  });
  const { call, evaluate: e, shot } = edge.page;
  return {
    server,
    edge,
    call,
    e,
    shot,
    size: (width, height) => viewport(call, width, height),
    close() {
      edge.close();
      server.close();
    },
  };
}

// An isolated desk with cleanup for checks using the built UI.
export async function openDesk(name, folder = process.argv[2], prepare, flags) {
  const suite = viewFixture(name, folder, flags);
  const session = await openWindow(suite, await prepare?.(suite.temp));
  return {
    ...session,
    key: controls(session.edge.page).key,
    navigate: (query) =>
      session.call("Page.navigate", {
        url:
          "http://127.0.0.1:" +
          session.server.address().port +
          "/index.html?" +
          query,
      }),
    until: waitForDesk(session.edge, { attempts: 100, log: true }),
    install: (source) => installDesk(session.call, source),
    dispose: () => suite.removeWithRetries(session.edge, session.server),
  };
}

export function viewport(call, width, height) {
  return call("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
}

export async function installDesk(call, source, width = 1440, height = 900) {
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", { source });
  await viewport(call, width, height);
}

// Flex items can lose visible space even when computed padding stays unchanged.
export function buttonInsets(selector) {
  return `(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    const box = button.getBoundingClientRect();
    const content = document.createRange();
    content.selectNodeContents(button);
    const label = content.getBoundingClientRect();
    return [label.left - box.left, box.right - label.right];
  })()`;
}

// Library requests settle independently of painting. Keep the screenshot and
// any extra diagnostics attached to the condition that failed.
export function waitForDesk(
  edge,
  { attempts = 250, picture = "timeout", log = false, details } = {},
) {
  const { evaluate, shot } = edge.page;
  return async (test) => {
    for (let n = 0; n < attempts; n++) {
      if (await evaluate(test)) return;
      await delay(40);
    }
    await shot(picture);
    if (log) console.log(edge.logs.slice(0, 5).join("\n").slice(0, 2000));
    throw Error("Timed out: " + test + (details ? await details() : ""));
  };
}

// These views also wait for a transition after the condition succeeds.
export function waitForPaint(evaluate, attempts, settle) {
  return async (test) => {
    for (let n = 0; n < attempts; n++) {
      if (await evaluate(test)) return delay(settle);
      await delay(100);
    }
    throw Error("Timed out: " + test);
  };
}
