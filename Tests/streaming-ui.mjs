// Only this private test page sees this transport. The key is fictitious.
export function fakeBroadcast(window) {
  const profiles = [];
  let last = 0;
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
  function save(r) {
    const { key, ...profile } = r.profile;
    if (profile.id ? key !== undefined : key !== "example-input")
      throw Error("Unexpected key field");
    if (profile.id)
      profiles[profiles.findIndex((p) => p.id === profile.id)] = profile;
    else profiles.push({ ...profile, id: ++last });
    return window.structuredClone({ id: profile.id ?? last, profiles });
  }
  function start(r) {
    if (r.confirm !== true) throw Error("Missing confirmation");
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
    if (window.loseStart) throw Error("Missing start reply");
  }
  async function broadcast(r) {
    window.streamCalls.push(r.action);
    switch (r.action) {
      case "save":
        return save(r);
      case "list":
        return window.structuredClone(profiles);
      case "forget":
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
    if (cmd !== "request") return old(cmd, a);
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
  same(await e("!!" + by("open")), true, "VRCDN in Visuals");
  await press("open");
  await set("name", "Test stream");
  same(
    await e(by("rate") + ".value"),
    "3000",
    "new profiles use 720p at 3000 kbps",
  );
  await shot("direct-profile");
  await set("key", "example-input");
  same(await e(by("key") + ".type"), "password");
  await press("save");
  await press("new");
  await set("name", "Other output");
  await set("key", "example-input");
  await set("venue", "orbit");
  await set("rate", "5000");
  await press("save");
  await until(by("profile") + "?.options.length===2");
  same(await e(by("profile") + ".value"), "2");
  await press("edit");
  same(await e(by("key") + ".value"), "");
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
        "/Rehearsal 2|Test stream|example-input|Go live/.test(JSON.stringify(window.agentSays))",
      ),
      false,
    );
  }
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
  const audio = 'document.querySelector(".castProgram")?.textContent';
  await until(audio + '?.includes("320 kbps")');
  const health = 'document.querySelector(".castMeter details").textContent';
  same(
    await e(health + '.includes("Video frames skipped 7 ")'),
    true,
    "video only",
  );
  same(
    await e(health + '.includes("Audio missed 30 ms")'),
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
  await press("stop");
  await until("!window.direct");
  same(await e("window.output.always"), ["orbit"]);
  // A failed attempt on a different profile must not describe a new start.
  await set("profile", "1");
  await press("review");
  await hands("confirm");
  await until("window.direct?.profile.id===1");
  same(await e("window.direct.profile.kbps"), 3000);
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
  await until("!window.direct");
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
