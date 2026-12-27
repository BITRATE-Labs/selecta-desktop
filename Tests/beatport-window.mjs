// Beatport sign-in in its own window, against local pages that stand in for
// Beatport's. Nothing here reaches Beatport and every detail is made up.
// node Tests/beatport-window.mjs work/fresh-folder path/to/Selecta.exe [work/pictures]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const root = resolve(process.argv[2]);
const app = resolve(process.argv[3]);
const pictures = process.argv[4] && resolve(process.argv[4]);
const helper = join(dirname(fileURLToPath(import.meta.url)), "lab_window.py");
assert(!existsSync(root), "Use a fresh folder");
mkdirSync(join(root, "Fixtures/Beatport"), { recursive: true });
if (pictures) mkdirSync(pictures, { recursive: true });
writeFileSync(
  join(root, "Fixtures/Beatport/playlists.json"),
  JSON.stringify({ results: [], next: null, count: 0 }),
);
const until = async (get, what, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await delay(80)) {
    const value = await Promise.resolve()
      .then(get)
      .catch(() => null);
    if (value) return value;
  }
  throw Error("Timed out: " + what);
};

// Beatport's pages. 127.0.0.1 is api, .2 account and .3 www.
let end = "post"; // where a signed-in person is sent
let twoStep = false;
let slow = 0;
let seen = [];
const page = (body) =>
  `<!doctype html><meta charset=utf8><title>Selecta · Beatport is safe</title>
<style>body{font:16px system-ui;margin:0;padding:32px;background:#f4f4f2;color:#222}
input,button{display:block;width:100%;box-sizing:border-box;font:inherit;padding:10px;margin:6px 0 16px}
small{color:#666}p[role=alert]{color:#a00}</style>
<small>Practice page. Stands in for Beatport.</small>${body}`;
const login = (error, next) =>
  page(`<h1>Sign in</h1>${error ? "<p role=alert>Wrong username or password.</p>" : ""}
<form method=post action="/v4/auth/login/?next=${encodeURIComponent(next)}">
<label>Username<input name=username autocomplete=username></label>
<label>Password<input name=password type=password autocomplete=current-password></label>
<button id=go>Sign in</button></form>
<a id=forgot href="https://forgot.example.invalid/reset">Forgot password?</a>
<p><a id=popup target=_blank href="https://help.example.invalid/">Help</a></p>`);
const serve = async (req, res) => {
  const host = req.headers.host.split(":")[0];
  const url = new URL(req.url, "http://" + req.headers.host);
  let body = "";
  for await (const part of req) body += part;
  const cookie = req.headers.cookie ?? "";
  seen.push({ host, path: url.pathname, query: url.search, cookie, body });
  const go = (to, extra = {}) =>
    res.writeHead(302, { location: to, ...extra }).end();
  const html = (text, status = 200) =>
    res
      .writeHead(status, {
        "content-type": "text/html",
        "cache-control": "no-store",
      })
      .end(text);
  const port = url.port;
  if (url.pathname === "/v4/auth/o/authorize/") {
    if (end === "broken") return html(page("<h1>Error</h1>"), 400);
    if (end === "hostile") return go("/v4/auth/hostile/");
    if (!cookie.includes("signed=1"))
      return go(
        "/v4/auth/login/?next=" + encodeURIComponent(url.pathname + url.search),
      );
    const state = url.searchParams.get("state");
    const post = "/v4/auth/o/post-message/?";
    return go(
      {
        post: `${post}code=made-up&state=${state}`,
        account: `http://127.0.0.2:${port}/o/post-message/?code=made-up&state=${state}`,
        www: `http://127.0.0.3:${port}/?code=made-up&state=${state}`,
        denied: `${post}error=access_denied&state=${state}`,
        state: `${post}code=made-up&state=another`,
        home: `http://127.0.0.3:${port}/`,
        elsewhere: "https://elsewhere.example.invalid/sign-in",
        unlisted: `https://unlisted.example.invalid/back?code=made-up&state=${state}`,
        scope: `${post}error=invalid_scope&state=${state}`,
        refused: `${post}code=answer-400&state=${state}`,
        "no-access": `${post}code=answer-403&state=${state}`,
      }[end],
    );
  }
  if (url.pathname === "/v4/auth/login/") {
    const next = url.searchParams.get("next");
    if (req.method !== "POST") return html(login(false, next));
    await delay(slow);
    if (new URLSearchParams(body).get("password") !== "made-up-right")
      return html(login(true, next), 401);
    const signed = { "set-cookie": "signed=1; Path=/; Max-Age=86400" };
    if (twoStep)
      return go(
        `http://127.0.0.2:${port}/two-step/?next=${encodeURIComponent(next)}`,
        signed,
      );
    return go(next, signed);
  }
  if (url.pathname === "/two-step/") {
    if (req.method === "POST")
      return go(`http://127.0.0.1:${port}${url.searchParams.get("next")}`);
    return html(
      page(`<h1>Check your email</h1><form method=post><label>Code
<input name=answer></label><button id=go>Continue</button></form>`),
    );
  }
  if (url.pathname === "/v4/auth/hostile/")
    return html(
      page(`<h1>Nothing to see</h1><script>
const tell=(name,value)=>fetch("/report?"+new URLSearchParams({name,value}),{method:"POST"});
(async()=>{
  const app=window.__TAURI_INTERNALS__;
  for(const cmd of ["request","caption","library_index","plugin:window|close"])
    try{const r=await app.invoke(cmd,{req:{cmd:"snapshot"}});await tell(cmd,"ANSWERED "+JSON.stringify(r))}
    catch(e){await tell(cmd,"refused "+String(e).slice(0,80))}
  for(const u of ["http://ipc.localhost/request","http://tauri.localhost/index.html"])
    try{const r=await fetch(u,{method:"POST",body:'{"req":{"cmd":"snapshot"}}'});await tell(u,(r.ok?"ANSWERED ":"refused ")+r.status)}
    catch(e){await tell(u,"refused "+e.name)}
  await tell("popup",window.open("https://popup.example.invalid/")?"OPENED":"refused");
  for(const u of ["https://elsewhere.example.invalid/","http://tauri.localhost/","file:///C:/Windows/","http://127.0.0.3:${port}/shop"])
    {try{location.href=u}catch{} await new Promise(r=>setTimeout(r,250))}
  await tell("done",location.pathname);
})()</script>`),
    );
  if (url.pathname === "/report") {
    seen.at(-1).report = Object.fromEntries(url.searchParams);
    return res.writeHead(204).end();
  }
  return html(
    page(
      `<h1>This page should never open</h1><script>fetch("/report?name=ran",{method:"POST"})</script>`,
    ),
  );
};
let servers = [];
let port = 0;
async function start() {
  for (const host of ["127.0.0.1", "127.0.0.2", "127.0.0.3"]) {
    const s = createServer((q, r) => void serve(q, r)).listen(port, host);
    await new Promise((ok, no) => s.once("listening", ok).once("error", no));
    port = s.address().port;
    servers.push(s);
  }
}
function stop() {
  for (const s of servers) {
    s.close();
    s.closeAllConnections();
  }
  servers = [];
}

async function attach(data, wanted) {
  const target = await until(async () => {
    const file = readdirSync(data, { recursive: true }).find((f) =>
      f.endsWith("DevToolsActivePort"),
    );
    const at = parseInt(readFileSync(join(data, file), "utf8"), 10);
    const list = await (await fetch(`http://127.0.0.1:${at}/json/list`)).json();
    return list.find((p) => p.type === "page" && wanted.test(p.url));
  }, "page " + wanted);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => ((socket.onopen = ok), (socket.onerror = no)));
  let id = 0;
  const pending = new Map();
  socket.onmessage = (e) => {
    const m = JSON.parse(e.data);
    pending.get(m.id)?.(m.result ?? {});
    pending.delete(m.id);
  };
  // The window can go away between a question and its answer.
  socket.onclose = () => pending.forEach((ok) => ok({}));
  const call = (method, params = {}) =>
    new Promise((ok) => {
      if (socket.readyState !== 1) return ok({});
      pending.set(++id, ok);
      socket.send(JSON.stringify({ id, method, params }));
    });
  return {
    call,
    close: () => socket.close(),
    eval: async (expression) =>
      (
        await call("Runtime.evaluate", {
          expression,
          returnByValue: true,
          awaitPromise: true,
          userGesture: true,
        })
      ).result?.value,
    shot: async (file) => {
      const { data } = await call("Page.captureScreenshot", { format: "png" });
      writeFileSync(file, Buffer.from(data, "base64"));
    },
  };
}

let child, main;
const pages = join(root, "Beatport.window");
async function open() {
  child = spawn(app, ["--lab", root, "beatport-signin"], {
    cwd: dirname(app),
    stdio: "ignore",
    env: {
      ...process.env,
      SELECTA_LAB_BEATPORT: String(port),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-port=0 --disable-gpu --disable-backgrounding-occluded-windows --disable-renderer-backgrounding",
    },
  });
  main = await attach(join(root, "WebView"), /tauri\.localhost/);
  await main.call("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await until(
    () => main.eval("!!document.querySelector('.app,main,#root *')"),
    "desk",
  );
}
const native = (part, action) =>
  execFileSync("python", ["-B", helper, String(child.pid), part, action], {
    encoding: "utf8",
  });
const ask = (op, more = {}) =>
  main.eval(
    `window.__TAURI_INTERNALS__.invoke("request",{req:${JSON.stringify({ cmd: "beatport", op, ...more })}}).then(v=>({v}),e=>({e:String(e)}))`,
  );
const account = async () => (await ask("status")).v.account;
const press = (selector) =>
  until(
    () =>
      main.eval(
        `(()=>{const b=document.querySelector(${JSON.stringify(selector)});if(!b||b.disabled)return false;b.click();return true})()`,
      ),
    "press " + selector,
  );
const text = () =>
  main.eval("document.querySelector('.bpStudio')?.innerText ?? ''");
const shows = (part, what = part) =>
  until(async () => (await text()).includes(part), "words: " + what);
// The panel moves on to the catalog. The account is behind its heading.
const signedIn = async (words) => {
  await until(
    () =>
      main.eval(
        "/Connected/.test(document.querySelector('[data-id=bp-account]')?.innerText)",
      ),
    "connected",
  );
  await press('[data-id="bp-account"]');
  await shows(words);
};
const gone = async () => {
  await until(() => !native("Sign in to Beatport", "title"), "window closed");
  await until(
    () => !existsSync(pages) || !readdirSync(pages).length,
    "window's folder removed",
  );
};
const panel = async () => {
  await press('[data-id="menu-Library"]');
  await press('[data-id="beatport-open"]');
  await press('[data-id="bp-account"]');
};
// Starts from the app's own button and returns the sign-in page.
async function begin({ expect = /auth\/login/ } = {}) {
  seen = [];
  await press('[data-id="bp-connect"]');
  if (!expect) return;
  return attach(pages, expect);
}
async function fill(w, password) {
  await until(
    () => w.eval("!!document.querySelector('[name=password]')"),
    "form",
  );
  await w.eval(
    `document.querySelector('[name=username]').value='practice';document.querySelector('[name=password]').value='${password}';document.querySelector('#go').click()`,
  );
}
// WebView2 may already have asked for a redirect's page when the app refuses
// it. What matters is that the page never opens and its scripts never run.
const ran = () => seen.filter((r) => r.report?.name === "ran");
const logs = () =>
  readdirSync(join(root, "Logs"))
    .map((f) => readFileSync(join(root, "Logs", f), "utf8"))
    .join("\n");
const passed = [];
const check = async (name, run) => {
  await run();
  passed.push(name);
  console.log("ok", passed.length, name);
};

try {
  await start();
  await open();
  await panel();
  await until(
    () => main.eval("!!document.querySelector('[data-id=bp-connect]')"),
    "button",
  );
  if (pictures) await main.shot(join(pictures, "1-before.png"));

  await check(
    "wrong password is the page's own message, then success",
    async () => {
      const w = await begin();
      assert.match(
        native("Sign in to Beatport", "title"),
        new RegExp(
          `^http://127\\.0\\.0\\.1:${port}/v4/auth/login/ · Sign in to Beatport$`,
        ),
      );
      const first = seen.find((r) => r.path.endsWith("/authorize/"));
      const names = [...new URLSearchParams(first.query).keys()].sort();
      assert.deepEqual(names, [
        "client_id",
        "code_challenge",
        "code_challenge_method",
        "response_type",
        "state",
      ]);
      await shows("Finish in the Beatport window.");
      if (pictures) {
        await main.shot(join(pictures, "2-waiting.png"));
      }
      if (pictures)
        native("Sign in to Beatport", join(pictures, "both-login.png"));
      await fill(w, "made-up-wrong");
      await until(
        () => w.eval("!!document.querySelector('[role=alert]')"),
        "page's words",
      );
      if (pictures)
        native("Sign in to Beatport", join(pictures, "both-wrong.png"));
      assert.equal((await account()).signing, true);
      await fill(w, "made-up-right");
      await signedIn("Signed in for this session");
      if (pictures) await main.shot(join(pictures, "3-signed-in.png"));
      await gone();
      assert.deepEqual(ran(), [], "the finish page ran");
      assert(!existsSync(join(root, "Beatport.signin")));
    },
  );

  const again = async () => {
    await press('[data-id="bp-disconnect"]');
    await until(
      () => main.eval("!!document.querySelector('[data-id=bp-connect]')"),
      "out",
    );
  };
  await check("two-step page on Beatport's account address", async () => {
    await again();
    twoStep = true;
    end = "account";
    const w = await begin();
    // Cookies from the first sign-in would have skipped this form.
    assert.equal(seen[0].cookie, "");
    await fill(w, "made-up-right");
    await until(
      () => w.eval("location.pathname==='/two-step/'"),
      "two-step page",
    );
    await until(
      () =>
        native("Sign in to Beatport", "title").startsWith("http://127.0.0.2:"),
      "address follows the page",
    );
    if (pictures)
      native("Sign in to Beatport", join(pictures, "both-two-step.png"));
    await w.eval("document.querySelector('#go').click()");
    await signedIn("Signed in for this session");
    await gone();
    assert.deepEqual(ran(), []);
    twoStep = false;
  });

  await check("finish on www, staying signed in after a restart", async () => {
    await again();
    end = "www";
    await main.eval(
      "document.querySelector('.bpSignIn input[type=checkbox]').click()",
    );
    const w = await begin();
    await fill(w, "made-up-right");
    await signedIn("Signed in\n");
    await gone();
    assert.deepEqual(ran(), []);
    const saved = readFileSync(join(root, "Beatport.signin"), "latin1");
    assert(!/generated|made-up/.test(saved));
    native("isolated rehearsal", "close");
    await until(() => child.exitCode !== null, "closed");
    main.close();
    await open();
    await until(async () => (await account()).signed, "still signed in");
    assert.equal((await account()).remember, true);
    await ask("disconnect");
    assert.equal((await account()).signed, false);
    assert(!existsSync(join(root, "Beatport.signin")));
    await panel();
  });

  await check("closing the window", async () => {
    end = "post";
    await begin();
    native("Sign in to Beatport", "close");
    await until(
      () => main.eval("!!document.querySelector('[data-id=bp-connect]')"),
      "the sign-in button again",
    );
    if (pictures) await main.shot(join(pictures, "4-closed.png"));
    await gone();
    assert.equal(child.exitCode, null);
    assert(native("isolated rehearsal", "title"));
    assert.equal((await account()).signing, false);
  });

  await check("a second attempt, then cancel and start over", async () => {
    const w = await begin();
    const second = await ask("signin", { remember: false });
    assert.match(second.e, /Finish the current Beatport sign-in first/);
    assert.equal(readdirSync(pages).length, 1);
    assert.equal(await w.eval("location.pathname"), "/v4/auth/login/");
    await ask("cancel_signin");
    await gone();
    await until(async () => !(await account()).signing, "cancelled");
    assert.equal((await account()).signed, false);
  });

  await check("a page can't reach the app or go elsewhere", async () => {
    end = "hostile";
    const w = await begin({ expect: /hostile/ });
    const reports = await until(() => {
      const list = seen.flatMap((r) => r.report ?? []);
      return list.some((r) => r.name === "done") && list;
    }, "hostile page");
    assert.equal(reports.length, 8);
    for (const r of reports.slice(0, 7))
      assert.match(r.value, /^refused/, JSON.stringify(r));
    assert.equal(reports[7].value, "/v4/auth/hostile/");
    assert.equal(await w.eval("location.pathname"), "/v4/auth/hostile/");
    assert.deepEqual(ran(), []);
    assert.equal((await account()).signing, true);
    await ask("cancel_signin");
    await gone();
  });

  await check("other links go to the browser and the page stays", async () => {
    end = "post";
    const w = await begin();
    for (const id of ["forgot", "popup"]) {
      await w.eval(`document.querySelector('#${id}').click()`);
      await delay(300);
    }
    assert.equal(await w.eval("location.pathname"), "/v4/auth/login/");
    const log = logs();
    assert.match(log, /to the browser forgot\.example\.invalid/);
    assert.match(log, /to the browser help\.example\.invalid/);
    await ask("cancel_signin");
    await gone();
  });

  await check("finish at a return address Selecta doesn't know", async () => {
    end = "unlisted";
    await fill(await begin(), "made-up-right");
    await signedIn("Signed in for this session");
    await gone();
    await again();
    end = "post";
  });

  await check("pressing the page's button twice", async () => {
    slow = 700;
    const w = await begin();
    await fill(w, "made-up-right");
    await delay(200);
    await w.eval("document.querySelector('#go').click()");
    await signedIn("Signed in for this session");
    slow = 0;
    await gone();
    await again();
  });

  for (const [how, words] of [
    ["denied", "Beatport didn’t approve the sign-in."],
    ["state", "That sign-in didn’t match this one."],
    ["home", "Beatport asked for something Selecta can’t open."],
    ["elsewhere", "Beatport asked for something Selecta can’t open."],
    ["scope", "Beatport isn’t accepting sign-ins from Selecta."],
    ["refused", "Beatport declined the connection."],
    ["no-access", "Beatport doesn’t let this account connect"],
  ])
    await check("words: " + how, async () => {
      end = how;
      await fill(await begin(), "made-up-right");
      await shows(words);
      await gone();
      assert.equal((await account()).signed, false);
      assert.deepEqual(ran(), []);
      if (pictures && how === "no-access")
        await main.shot(join(pictures, "5-no-access.png"));
    });
  await check("words: an error instead of a sign-in page", async () => {
    end = "broken";
    await begin({ expect: null });
    await shows("Beatport isn’t accepting sign-ins from Selecta.");
    await gone();
  });
  await check("words: no connection", async () => {
    stop();
    await begin({ expect: null });
    await shows("Can’t reach Beatport.");
    if (pictures) await main.shot(join(pictures, "6-offline.png"));
    await gone();
    await start();
  });

  await check("closing Selecta closes the sign-in window too", async () => {
    end = "post";
    await begin();
    native("isolated rehearsal", "close");
    await until(() => child.exitCode !== null, "closed");
    assert(!existsSync(join(root, "Beatport.signin")));
    // What the window left goes the next time Selecta starts.
    main.close();
    await open();
    await gone();
    native("isolated rehearsal", "close");
    await until(() => child.exitCode !== null, "closed again");
  });
  await check("no code, password or token in the logs or profile", () => {
    for (const f of readdirSync(root, { recursive: true })) {
      if (f.startsWith("WebView") || !/\.(log|txt|json)$/.test(f)) continue;
      const kept = readFileSync(join(root, f), "utf8");
      assert(!/made-up|generated-|answer-40/.test(kept), f);
    }
    assert.match(logs(), /stopped at .*error=invalid_scope/);
  });
  console.log(`PASS ${passed.length} checks`);
} catch (e) {
  if (main && pictures)
    await main.shot(join(pictures, "failed.png")).catch(() => {});
  console.log(await text().catch(() => ""));
  throw e;
} finally {
  main?.close();
  child?.kill();
  stop();
}
