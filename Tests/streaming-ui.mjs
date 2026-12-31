// Only this private test page sees this transport. The key is fictitious.
export function fakeBroadcast(window) {
  const profiles = [];
  let last = 0;
  const policy = (window.streamPolicy = { revision: 0, mode: "ask", id: null });
  const preference = () =>
    window.structuredClone({
      profile: profiles.find((p) => p.id === policy.id) ?? profiles[0] ?? null,
      mode: policy.mode,
      revision: policy.revision,
    });
  function updated(id) {
    policy.id = id;
    policy.revision++;
    if (policy.mode !== "off") policy.mode = "ask";
  }
  function choose(r) {
    if (!profiles.some((p) => p.id === r.id)) throw Error("No such profile");
    if (r.mode === "always" && (!r.confirm || r.revision !== policy.revision))
      throw Error("Review again");
    updated(r.id);
    policy.mode = r.mode;
    return preference();
  }
  const old = window.__TAURI_INTERNALS__.invoke;
  window.output = {
    way: "page",
    plugin: null,
    rate: 30,
    transparent: false,
    always: [],
    note: null,
    senders: [],
  };
  window.streamCalls = [];
  // Exercise the same double-buffer handoff as WebView2. Neither a Stage
  // server nor a camera is needed to check what opens the sender.
  const bridge = new window.EventTarget();
  bridge.releaseBuffer = () => {};
  window.chrome.webview = bridge;
  window.previews = [];
  const sources = {};
  function picture(venue) {
    const bytes = 320 * 180 * 4;
    const buffer = new ArrayBuffer(16 + 2 * bytes);
    const header = new Uint32Array(buffer, 0, 3);
    header.set([0, 320, 180]);
    const event = Object.assign(new window.Event("sharedbufferreceived"), {
      additionalData: venue,
      getBuffer: () => buffer,
    });
    bridge.dispatchEvent(event);
    return () => {
      const next = header[0] + 1;
      const rgba = new Uint32Array(buffer, 16 + (next % 2) * bytes, 320 * 180);
      const colors =
        venue === "orbit" ? [0xff815b3e, 0xffaa9677] : [0xff749534, 0xff94be41];
      rgba.fill(colors[0]);
      for (let y = 0; y < 180; y++) {
        const x = 100 + Math.round(40 * Math.sin(y / 20 + next));
        rgba.fill(colors[1], 320 * y + x, 320 * y + x + 80);
      }
      header[0] = next;
    };
  }
  function askForPreview(r) {
    if (r.dismiss) {
      window.previews.push(["dismiss", r.dismiss]);
      if (window.preview === r.dismiss) window.preview = 0;
      return null;
    }
    const lease = window.previews.push(["preview", r.preview]);
    if (window.previewFailed) throw Error("No renderer");
    if (window.previewEmpty) return { empty: true };
    window.preview = lease;
    if (window.delayPreview)
      return new Promise((resolve) => {
        window.finishPreview = () => resolve({ lease });
      });
    return { lease };
  }
  function monitor(a) {
    if (!sources[a.venue] || a.first) sources[a.venue] = picture(a.venue);
    sources[a.venue]();
    return JSON.stringify({
      picture: window.previewLoading ? "loading" : "scene",
    });
  }

  function save(r) {
    // As the desk does: a key comes in once and never goes back out.
    const before = profiles.find((p) => p.id === r.profile.id)?.outputs ?? [];
    const outputs = r.profile.outputs.map(({ key, ...o }) => {
      const saved = before.some(
        (b) => b.service === o.service && b.server === o.server,
      );
      if (key === undefined ? !saved : key !== "example-input")
        throw Error("Enter just the stream key.");
      return o;
    });
    const profile = { ...r.profile, outputs };
    if (profile.id)
      profiles[profiles.findIndex((p) => p.id === profile.id)] = profile;
    else profiles.push({ ...profile, id: ++last });
    updated(profile.id ?? last);
    return window.structuredClone({ id: profile.id ?? last, profiles });
  }
  function start(r) {
    if (r.confirm !== true) throw Error("Missing confirmation");
    if (r.revision != null && r.revision !== policy.revision)
      throw Error("Profile changed");
    if (r.automatic && (r.id !== policy.id || policy.mode !== "always"))
      throw Error("Not confirmed");
    window.lastStart = r;
    window.previewAtStart = window.preview;
    window.direct = {
      profile: profiles.find((p) => p.id === r.id),
      transport: {
        state: "live",
        sent: 500,
        kbps: 3400,
        audio_kbps: r.id === 1 ? 192 : 320,
        live_ms: 93000,
        video_in: 30,
        video_sent: 30,
        video_dropped: 0,
        audio_dropped: 0,
        silence: 0,
        retries: 0,
        retry_ms: 0,
        queue_ms: 22,
      },
      missed: 3,
      skipped: 7,
      age: 10,
    };
    window.direct.outputs = window.direct.profile.outputs.map(() => ({
      ...window.direct.transport,
    }));
    if (window.loseStart) throw Error("Missing start reply");
  }
  async function broadcast(r) {
    window.streamCalls.push(r.action);
    switch (r.action) {
      case "save":
        return save(r);
      case "performance":
        return preference();
      case "choose":
        return choose(r);
      case "list":
        return window.structuredClone(profiles);
      case "forget":
        if (policy.id === r.id) updated(null);
        profiles.splice(
          profiles.findIndex((p) => p.id === r.id),
          1,
        );
        return window.structuredClone(profiles);
      case "start":
        if (window.holdStart)
          await new Promise((resolve) => {
            window.beginStream = () => {
              window.holdStart = false;
              resolve();
            };
          });
        start(r);
        break;
      case "stop":
        window.direct = null;
        break;
      case "status":
        if (window.loseStatus) throw Error("Missing status reply");
        break;
      default:
        throw Error("Unknown streaming action");
    }
    return window.structuredClone(window.direct ?? null);
  }
  window.__TAURI_INTERNALS__.invoke = async (cmd, a) => {
    const r = a?.req;
    if (cmd === "stage_shown") return monitor(a);
    if (cmd !== "request") return old(cmd, a);
    if (r?.cmd === "stage" && (r.preview || r.dismiss)) return askForPreview(r);
    if (r?.cmd === "broadcast") return broadcast(r);
    if (r?.cmd !== "obs_control") return old(cmd, a);
    if (r.action === "startup") return { stage: false, sound: false };
    if (r.action === "output") {
      window.output.always = r.always ? [r.venue] : [];
      return null;
    }
    return old(cmd, a);
  };
}

async function compactStream({ e, resize, same, until, shot }, by) {
  const [width, height] = await e("[innerWidth,innerHeight]");
  const restore = () => resize(width, height);
  const visible = (button) => `(()=>{
    const b=${by(button)}, r=b?.getBoundingClientRect();
    if(!r || !r.width || b.disabled)return false;
    return [r.top+2,r.bottom-2].every(y=>b.contains(document.elementFromPoint(r.x+r.width/2,y)));
  })()`;
  async function badge(state) {
    const fit = `(()=>{
      const h=document.querySelector('header');
      const buttons=document.querySelector('.windowTools');
      const edge=buttons.getBoundingClientRect().left;
      return h.scrollWidth<=h.clientWidth && [...h.querySelectorAll('button')].every(b=>
        !b.offsetWidth||buttons.contains(b)||b.getBoundingClientRect().right<=edge);
    })()`;
    await until(by("live") + `?.dataset.state==="${state}"`);
    await until(fit, "header fits at 900px");
    same(
      await e(
        `[...${by("live")}.children].every(c=>c.offsetWidth>0) && ${by("live")}.scrollWidth<=${by("live")}.clientWidth`,
      ),
      true,
      "the service and its state are readable when " + state,
    );
    same(
      await e(visible("live")),
      true,
      "reachable 900px stream control when " + state,
    );
  }
  async function header() {
    await resize(900, 640);
    await badge("live");
    await e("window.direct.transport.state='reconnecting'");
    await badge("reconnecting");
    await shot("direct-reconnecting-900");
    await e("window.direct.transport.state='live'");
    await until(by("live") + ".dataset.state==='live'");
    await restore();
  }
  async function checkStop() {
    await resize(900, 360);
    await e("document.querySelector('.castMeter details').open=true");
    same(
      await e(visible("stop")),
      true,
      "Stop stays visible with stream health expanded",
    );
    await shot("direct-health-compact");
    await e(
      "(()=>{const panel=document.querySelector('.castPanel'); panel.scrollTop=panel.scrollHeight})()",
    );
    same(
      await e(visible("stop")),
      true,
      "Stop also stays reachable after scrolling",
    );
    same(
      await e(visible("spout")),
      true,
      "the sticky button leaves Spout usable",
    );
    await e("document.querySelector('.castMeter details').open=false");
    await restore();
  }
  return { badge, header, checkStop, resize, restore, visible };
}

/** Twitch beside VRCDN, a server of one's own, and one of them in trouble. */
async function services(
  { e, resize, same, until, shot },
  { by, press, set, hands },
) {
  const text = (name) => by(name) + "?.textContent";
  await press("new");
  await set("name", "Club night");
  await set("key", "example-input");
  await press("add");
  same(await e(by("service-2") + ".value"), "twitch");
  same(
    await e(by("service-2") + ".querySelector('[value=vrcdn]').disabled"),
    true,
    "a service is offered once",
  );
  await set("key-2", "example-input");
  same(await e(by("rate") + ".value"), "3500");
  await shot("services-two");
  for (const [width, height] of [
    [900, 640],
    [460, 760],
  ]) {
    await resize(width, height);
    same(
      await e(
        "[...document.querySelectorAll('.castPanel input,.castPanel select,.castPanel button')].every(b=>b.getBoundingClientRect().right<=innerWidth)",
      ),
      true,
      "the form fits " + width,
    );
    await shot("services-two-" + width);
  }
  await resize(1440, 900);
  await press("save");
  await until(by("open") + '.textContent==="VRCDN + Twitch"');
  await shot("services-pick");
  await press("edit");
  await press("drop");
  same(await e(by("rate") + ".value"), "3500");
  await set("service", "youtube");
  same(await e(by("key") + ".required"), true, "a new service needs a key");
  await set("service", "twitch");
  same(await e(by("key") + ".required"), false, "Twitch still has its own");
  await e(
    "[...document.querySelectorAll('.castPanel form button')].find(b=>b.textContent==='Cancel').click()",
  );
  await press("review");
  await until(by("preview") + '?.dataset.state==="ready"');
  same(
    await e(
      "[...document.querySelectorAll('.castOutputs li')].map(l=>l.innerText.replace(/\\s+/g,' '))",
    ),
    ["VRCDN RTMP, unencrypted", "Twitch RTMPS"],
  );
  await shot("services-confirm");
  await hands("confirm");
  await until(text("stop") + '==="Stop VRCDN + Twitch"');
  await shot("services-live");
  await until(text("open") + '==="VRCDN + Twitch · Live"');
  await e(
    "Object.assign(window.direct.outputs[1],{state:'reconnecting',kbps:0,retries:2,error:'Could not send to Twitch. Trying again.'})",
  );
  await until(text("open") + '==="Twitch · Reconnecting"');
  same(await e(by("open") + ".dataset.state"), "reconnecting");
  await shot("services-trouble");
  await e("document.querySelector('.castMeter details').open=true");
  await shot("services-health");
  await resize(900, 640);
  await shot("services-health-900");
  await resize(1440, 900);
  await press("stop");
  const confirm = 'document.querySelector("[data-id=end-confirm]")';
  await until("!!" + confirm);
  await e(confirm + ".click()");
  await until("!window.direct && !!" + by("new"));

  await press("new");
  await set("name", "Festival main stage");
  await set("service", "kick");
  same(
    await e(by("server") + ".value.startsWith('rtmps://')"),
    true,
    "Kick starts from its documented address",
  );
  await shot("services-kick");
  await set("service", "custom");
  same(await e(by("server") + ".value"), "");
  same(await e(by("rate") + ".value"), "3500");
  await set("server", "rtmp://stage.example.org/live");
  await set("key", "example-input");
  await shot("services-custom");
  await press("save");
  await until(text("open") + '==="Festival main stage"');
  await shot("services-custom-pick");
  for (const name of ["Festival main stage", "Club night"]) {
    await press("forget");
    await press("remove");
    await until("!" + by("remove"));
    if (name !== "Club night")
      await set(
        "profile",
        await e(
          "[..." +
            by("profile") +
            ".options].find(o=>o.text==='Club night').value",
        ),
      );
  }
}

export async function streamingUI(suite) {
  const { e, call, same, until, shot } = suite;
  const by = (name) =>
    "document.querySelector('[data-id=\"cast-" + name + "\"]')";
  const press = async (name) => {
    await until(by(name) + " && !" + by(name) + ".disabled", "enabled " + name);
    await e(by(name) + ".click()");
  };
  const set = async (name, value) => {
    await until("!!" + by(name));
    await e(
      `(()=>{const i=${by(name)}; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(i),"value").set.call(i,${JSON.stringify(value)}); i.dispatchEvent(new Event(i.tagName==="SELECT"?"change":"input",{bubbles:true}))})()`,
    );
  };
  const close = () =>
    e('document.querySelector("dialog[open] [aria-label=Close]").click()');
  const hands = async (name) => {
    const at = await e(
      `(()=>{const i=${by(name)}; i.scrollIntoView({block:"nearest"});const r=i.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
    );
    for (const type of ["mousePressed", "mouseReleased"])
      await call("Input.dispatchMouseEvent", {
        ...at,
        type,
        button: "left",
        clickCount: 1,
      });
  };
  const compact = await compactStream(suite, by);
  same(await e(by("open") + ".textContent"), "Stream", "nothing chosen yet");
  await press("open");
  await set("name", "Test stream");
  same(
    await e(by("rate") + ".value"),
    "3500",
    "new profiles use 720p at 3500 kbps",
  );
  same(await e(by("fps") + ".value"), "30", "new streams default to 30 fps");
  await shot("direct-profile");
  await set("key", "example-input");
  same(await e(by("key") + ".type"), "password");
  same(await e(by("service") + ".value"), "vrcdn", "VRCDN stays the default");
  await press("save");
  await until(by("open") + '.textContent==="VRCDN"');
  await press("new");
  await set("name", "Other output");
  await set("key", "example-input");
  await set("venue", "orbit");
  await set("rate", "5000");
  await set("fps", "24");
  await press("save");
  await until(by("profile") + "?.options.length===2");
  same(await e(by("profile") + ".value"), "2");
  await press("edit");
  same(await e(by("key") + ".value"), "");
  same(await e("/^•+$/.test(" + by("key") + ".placeholder)"), true, "masked");
  same(await e(by("fps") + ".value"), "24");
  await set("name", "Rehearsal 2");
  await press("save");
  await until(
    by("profile") + '?.selectedOptions[0].textContent==="Rehearsal 2"',
  );
  for (const [index, route] of ["ui", "dialog"].entries()) {
    await e(
      `(()=>{window.agentSays=undefined;window.agentAsks={route:"${route}",input:{level:"full"}};snap.agent_request=${index + 1};snap.token++})()`,
    );
    await until("!!window.agentSays");
    same(await e("!!window.agentSays.result"), true);
    same(
      await e(
        "/Rehearsal 2|Test stream|example-input|Go live|Twitch|rtmp/.test(JSON.stringify(window.agentSays))",
      ),
      false,
    );
  }
  await services(suite, { by, press, set, hands });
  await e("window.streamCalls.length=0");
  await set("profile", "2");
  await until("streamPolicy.id===2");
  await press("spout");
  await until('window.output.always.includes("orbit")');
  same(
    await e(`(()=>{const i=${by("spout")},t=i.nextElementSibling;
      const box=i.getBoundingClientRect(), text=t.getBoundingClientRect();
      return box.right < text.left && box.bottom > text.top && box.top < text.bottom;})()`),
    true,
    "Spout label sits next to the checkbox",
  );
  await press("review");
  same(await e('window.streamCalls.includes("start")'), false);
  await until(by("preview") + '?.dataset.state==="ready"');
  same(
    await e(
      'document.querySelector(".castProgram").textContent.includes("24 fps")',
    ),
    true,
  );
  same(
    await e(by("preview") + ".dataset.venue"),
    "orbit",
    "Confirm shows the chosen Program",
  );
  await shot("direct-confirm");
  await e(
    '(()=>{window.agentSays=undefined;window.agentAsks={route:"dialog",input:{level:"full",button:"Go live",confirm:true}};snap.agent_request=3;snap.token++})()',
  );
  await until("!!window.agentSays");
  same(await e('window.agentSays.error.includes("No button")'), true);
  await press("confirm");
  same(
    await e('window.streamCalls.includes("start")'),
    false,
    "script cannot publish",
  );
  await hands("confirm");
  await until("!!" + by("stop"));
  await close();
  await e(`document.querySelector('[data-agent="visuals.close"]').click()`);
  await until("!!" + by("live"));
  await compact.header();
  await press("live");
  await until("!!" + by("stop"));
  same(await e("window.direct.profile.kbps"), 5000);
  same(await e("window.direct.profile.fps"), 24);
  const audio = 'document.querySelector(".castProgram")?.textContent';
  await until(audio + '?.includes("24 fps")');
  await until(audio + '?.includes("320 kbps")');
  const health =
    '[...document.querySelectorAll(".castMeter tr")].map(r=>[...r.cells].map(c=>c.textContent).join(" ")).join("|")';
  same(
    await e(health + '.includes("Video frames skipped 7|")'),
    true,
    "video only",
  );
  same(
    await e(health + '.includes("Audio missed 30 ms|")'),
    true,
    "three 10 ms master blocks",
  );
  await shot("direct-both");
  await compact.checkStop();
  await press("spout");
  await until("!window.output.always.length");
  same(await e("window.direct.transport.state"), "live");
  await press("spout");
  await until("window.output.always.length===1");
  const confirmStop = async () => {
    const confirm = 'document.querySelector("[data-id=end-confirm]")';
    await until("!!" + confirm);
    same(await e("!!window.direct"), true);
    await e(confirm + ".click()");
    await until("!window.direct");
  };
  await press("stop");
  await confirmStop();
  same(await e("window.output.always"), ["orbit"]);
  // A failed attempt on a different profile must not describe a new start.
  await set("profile", "1");
  await press("review");
  await hands("confirm");
  await until("window.direct?.profile.id===1");
  same(await e("window.direct.profile.kbps"), 3500);
  same(await e("window.direct.profile.fps"), 30);
  await until(audio + '?.includes("30 fps")');
  await until(
    audio + '?.includes("192 kbps")',
    "show the negotiated audio rate",
  );
  await e("window.direct.transport.state='failed'");
  await until("!!" + by("review"));
  await set("profile", "2");
  // A lost reply can leave the native sender live. Stop must stay reachable.
  await press("review");
  await e("window.holdStart=window.loseStart=window.loseStatus=true");
  await hands("confirm");
  await until("!!window.beginStream");
  same(
    await e(by("live") + ".dataset.state"),
    "starting",
    "discard the previous terminal report when starting again",
  );
  await e("window.beginStream()");
  await until("window.direct?.profile.id===2");
  await until(
    "!!" + by("stop") + " && !" + by("stop") + ".disabled",
    "stop when status is uncertain",
  );
  await close();
  await compact.resize(900, 640);
  await compact.badge("unknown");
  const before = await e("window.streamCalls.length");
  await hands("live");
  await until("!!" + by("stop") + " && !" + by("stop") + ".disabled");
  await until(`window.streamCalls.slice(${before}).includes("list")`);
  same(
    await e("!!document.querySelector('.castProgram')"),
    false,
    "a missing reply cannot identify the live profile",
  );
  same(
    await e("!!" + by("spout")),
    false,
    "do not route the wrong profile to Spout",
  );
  same(
    await e(compact.visible("stop")),
    true,
    "reopening a lost start still offers Stop",
  );
  await hands("stop");
  await confirmStop();
  await e("window.loseStart=window.loseStatus=false");
  await compact.restore();
  await set("profile", "2");
  same(await e(by("profile") + ".value"), "2");
  await press("spout");
  await press("forget");
  await press("remove");
  await until(by("profile") + "?.options.length===1");
  same(await e(by("profile") + ".value"), "1");
  await close();
  await until("!document.querySelector('dialog:modal')");
  await e(`document.querySelector('[data-id="visuals"]').click()`);
  await until('!!document.querySelector(".vjDesk:not(.vjHidden)")');
}
