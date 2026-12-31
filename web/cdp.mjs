// Headless Edge (or Chrome) through the DevTools protocol, for the browser
// checks. The caller stops it with close(); only this process is stopped.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { extname, join, normalize } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Static files on loopback: a secure context for AudioWorklet.
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};
export async function serve(site) {
  const server = createServer((req, res) => {
    const path = normalize(
      join(site, decodeURIComponent(new URL(req.url, "http://x").pathname)),
    );
    const file =
      path === join(site, "app") || path === join(site, "download")
        ? path + ".html"
        : path.startsWith(site) && existsSync(path) && extname(path)
          ? path
          : join(site, "index.html");
    res.writeHead(200, {
      "content-type": types[extname(file)] ?? "application/octet-stream",
    });
    createReadStream(file).pipe(res);
  }).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  return server;
}

export async function browser(profile, shots, extra = [], gpu = false) {
  const exe = [
    `${process.env["ProgramFiles(x86)"]}/Microsoft/Edge/Application/msedge.exe`,
    `${process.env.ProgramFiles}/Microsoft/Edge/Application/msedge.exe`,
    `${process.env.ProgramFiles}/Google/Chrome/Application/chrome.exe`,
  ].find(existsSync);
  if (!exe) throw Error("Install Edge or Chrome for the browser checks");
  const proc = spawn(
    exe,
    [
      "--headless=new",
      // Says so to the page. Selecta's site then never opens the installed app.
      "--enable-blink-features=AutomationControlled",
      // Someone may be playing on this computer.
      "--mute-audio",
      // Edge lists its tabs in Alt+Tab even without a window, and Windows
      // keeps them after Edge is gone.
      "--disable-features=msWindowTabManagerPublic",
      // Only the shader lab needs the graphics card. Edge would otherwise start
      // itself again under another id, out of reach of close().
      ...(gpu ? [] : ["--disable-gpu"]),
      "--edge-skip-compat-layer-relaunch",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--disable-extensions",
      "--disable-sync",
      "--disable-background-networking",
      "--disable-component-update",
      "--autoplay-policy=no-user-gesture-required",
      ...extra,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  // A check that stops early must not leave its browser running.
  process.once("exit", () => proc.kill());
  let port;
  let tab;
  for (let i = 0; i < 200 && !tab; i++) {
    await delay(100);
    try {
      port = parseInt(
        readFileSync(join(profile, "DevToolsActivePort"), "utf8"),
        10,
      );
      const list = await (
        await fetch(`http://127.0.0.1:${port}/json/list`)
      ).json();
      tab = list.find((p) => p.type === "page");
    } catch {
      /* starting */
    }
  }
  if (!tab) throw Error("No headless browser");
  const logs = [];
  const pages = [];
  const attach = async (target) => {
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise(
      (ok, fail) => ((socket.onopen = ok), (socket.onerror = fail)),
    );
    let id = 0;
    const pending = new Map();
    socket.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.method === "Runtime.exceptionThrown")
        logs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 400));
      if (m.method === "Runtime.consoleAPICalled")
        logs.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
      // CSP, CORS and network refusals arrive here, not on the console API.
      if (m.method === "Log.entryAdded")
        logs.push(`${m.params.entry.level}: ${m.params.entry.text}`);
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    };
    const call = (method, params = {}) =>
      new Promise((ok, fail) => {
        const n = ++id;
        pending.set(n, (m) =>
          m.error ? fail(Error(JSON.stringify(m.error))) : ok(m.result),
        );
        socket.send(JSON.stringify({ id: n, method, params }));
      });
    const evaluate = async (expression) => {
      const r = await call("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
      return r.result.value;
    };
    const shot = async (name) => {
      const { data } = await call("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(shots, name + ".png"), Buffer.from(data, "base64"));
    };
    await call("Runtime.enable");
    await call("Log.enable");
    await call("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const page = { id: target.id, socket, call, evaluate, shot };
    pages.push(page);
    return page;
  };
  const first = await attach(tab);
  // A second tab: its own page, its own listener.
  const open = async (url = "about:blank") => {
    const { targetId } = await first.call("Target.createTarget", { url });
    const list = await (
      await fetch(`http://127.0.0.1:${port}/json/list`)
    ).json();
    return attach(list.find((p) => p.id === targetId));
  };
  const closeTab = async (page) => {
    page.socket.close();
    await first.call("Target.closeTarget", { targetId: page.id });
  };
  return {
    page: first,
    open,
    closeTab,
    logs,
    close: () => {
      pages.forEach((p) => p.socket.close());
      proc.kill();
    },
  };
}

// Run in the page before joining: collects the listener's per-second mixer
// digests with the wall time each reached the speakers, and every silent
// stretch of output.
export const collector = `window.collected = []; window.silences = [];
window.selectaCheck = (m, ctx) => {
  const ts = ctx.getOutputTimestamp();
  for (const p of m.proofs) {
    const t = (m.first + p.at) / m.rate;
    collected.push({ ...p, wall: performance.timeOrigin + ts.performanceTime + (t - ts.contextTime) * 1000,
      hidden: document.visibilityState === "hidden" });
  }
};
window.selectaSilence = (from, to) => silences.push({ from, to, ms: (to - from) * 1000, at: Date.now() });
true`;

// Host and page digests of the same mixer seconds: offset, drift, gaps.
export function compare(hostProofs, pageProofs) {
  const byWindow = new Map(hostProofs.map((p) => [p.window, p]));
  const rows = [];
  for (const p of pageProofs) {
    const h = byWindow.get(p.window);
    if (!h) continue;
    let worst = 0;
    let energy = 0;
    p.envelope.forEach((v, i) => {
      energy += h.envelope[i];
      worst = Math.max(
        worst,
        Math.abs(v - h.envelope[i]) / Math.max(1e-6, h.envelope[i]),
      );
    });
    rows.push({
      window: p.window,
      identical: p.sha256 === h.sha256,
      envelope_error: worst,
      silent: energy < 1e-3,
      offset_ms: p.wall - h.at / 1000,
      hidden: p.hidden,
    });
  }
  const first = rows[0]?.window ?? 0;
  const last = rows.at(-1)?.window ?? 0;
  const missing = [];
  for (let w = first; w <= last; w++)
    if (!rows.some((r) => r.window === w)) missing.push(w);
  // A reconnect starts a new playout reserve, so judge drift per connection:
  // split at missing seconds and fit the second half of each run of seconds,
  // after the room clock's rate follower has settled.
  const fit = (rs) => {
    const n = rs.length;
    const mx = rs.reduce((a, r) => a + r.window, 0) / n;
    const my = rs.reduce((a, r) => a + r.offset_ms, 0) / n;
    return (
      (rs.reduce((a, r) => a + (r.window - mx) * (r.offset_ms - my), 0) /
        rs.reduce((a, r) => a + (r.window - mx) ** 2, 0)) *
      60
    );
  };
  const segments = [];
  for (const r of rows)
    if (segments.at(-1)?.at(-1).window === r.window - 1)
      segments.at(-1).push(r);
    else segments.push([r]);
  const connections = segments.map((rs) => {
    const settled = rs.slice(rs.length >> 1);
    const o = settled.map((r) => r.offset_ms);
    return {
      seconds: [rs[0].window, rs.at(-1).window],
      first_offset_ms: rs[0].offset_ms,
      settled_offset_ms: [Math.min(...o), Math.max(...o)],
      settled_drift_ms_per_minute: settled.length >= 10 ? fit(settled) : null,
      // The rate follower lets the reserve wander inside a 1.5 ms deadband.
      bounded: settled.length < 20 || Math.max(...o) - Math.min(...o) < 4,
    };
  });
  const n = rows.length;
  const offsets = rows.map((r) => r.offset_ms).sort((a, b) => a - b);
  return {
    rows,
    compared_seconds: n,
    audible_seconds: rows.filter((r) => !r.silent).length,
    bit_identical_seconds: rows.filter((r) => r.identical).length,
    worst_envelope_error: Math.max(...rows.map((r) => r.envelope_error)),
    hidden_seconds: rows.filter((r) => r.hidden).length,
    missing_seconds: missing,
    offset_ms: {
      median: offsets[n >> 1],
      min: offsets[0],
      max: offsets[n - 1],
    },
    connections,
  };
}

// The practice page's controls, driven as a person would (a real mouse and
// keyboard), and its desk read through the UI's own `invoke`.
export function controls({ call, evaluate }) {
  async function size(width, height) {
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await delay(400);
  }
  async function hover(selector) {
    const box = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    if (!box) throw Error("No " + selector);
    await call("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      ...box,
      button: "none",
      pointerType: "mouse",
    });
    return box;
  }
  // A real mouse click at the middle of the element.
  async function click(selector, button = "left") {
    const box = await hover(selector);
    for (const type of ["mousePressed", "mouseReleased"])
      await call("Input.dispatchMouseEvent", {
        type,
        ...box,
        button,
        buttons: type === "mousePressed" ? (button === "left" ? 1 : 2) : 0,
        clickCount: 1,
        pointerType: "mouse",
      });
    await delay(150);
  }
  // Using character codes for [ and ] sends the Windows and Menu keys.
  // In particular, 93 opens a track's context menu on keyup.
  const codes = {
    Home: 36,
    End: 35,
    Escape: 27,
    ArrowUp: 38,
    ArrowDown: 40,
    BracketLeft: 219,
    BracketRight: 221,
  };
  async function key(k) {
    const character = k.length === 1;
    const code =
      { "[": "BracketLeft", "]": "BracketRight" }[k] ??
      (character ? (/\d/.test(k) ? "Digit" : "Key") + k.toUpperCase() : k);
    const base = {
      key: k,
      code,
      windowsVirtualKeyCode:
        codes[code] ?? (character ? k.toUpperCase().charCodeAt(0) : undefined),
    };
    await call("Input.dispatchKeyEvent", {
      type: "keyDown",
      ...base,
      ...(character ? { text: k } : {}),
    });
    await call("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }
  const read = (cmd, args = {}) =>
    evaluate(
      `selectaRead("request", { req: ${JSON.stringify({ cmd, ...args })} })`,
    );
  const motion = () => evaluate(`selectaRead("transport_view")`);
  async function until(what, test, ms = 20000) {
    const t = Date.now();
    for (;;) {
      const s = await read("snapshot");
      if (test(s)) return s;
      if (Date.now() - t > ms) throw Error("Timed out: " + what);
      await delay(100);
    }
  }
  return { size, hover, click, key, read, motion, until };
}
