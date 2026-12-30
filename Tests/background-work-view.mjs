// The real panel and its job hooks, with a local in-memory desk.
import assert from "node:assert/strict";
import console from "node:console";
import { build } from "esbuild";
import { component } from "./component.mjs";

const { outputFiles } = await build({
  entryPoints: ["src/app/styles.ts"],
  outfile: "desk.js",
  bundle: true,
  loader: { ".svg": "dataurl" },
  write: false,
});
await component(
  {
    html: `<style>${outputFiles.find((f) => f.path.endsWith(".css")).text}</style><link rel="stylesheet" href="/test.css">
      <div id="desk" style="position:fixed;inset:auto 0 0"></div>`,
    contents: `
      import { createRoot } from "react-dom/client";
      import { BackgroundWork } from "./src/background-work";
      import { vaultAccount, checkVault } from "./src/vault-state";

      const root = createRoot(document.querySelector("#desk"));
      const plan = Object.freeze({whole:true,paused:false,uploads:[],downloads:[],playlists:[]});
      const deck = Object.freeze({playing:true,id:"selected",rev:1});
      const s = {view:{board:{decks:[deck]}}, importing:{active:false},
        library_paused:false, stems:{available:true,decks:[],paused:false}};
      const render = () => root.render(<footer className={window.inline ? "" : "browsing"}
        data-inline-health={window.inline || undefined}>
        <button className="bare" data-id="left">Library</button>
        <BackgroundWork s={{...s}} />
        <span className="healthNote" />
        <button className="bare" data-id="right">Shortcuts</button>
      </footer>);
      window.activity = on => {
        s.grids = on ? {done:2,total:9,now:"next",paused:false} : undefined;
        s.stems.activity = on ? {cpu:15} : null;
        render();
      };
      window.start = (member="fixture") => vaultAccount({configured:true,vault:true,member});
      window.checkVault = checkVault;
      window.addEventListener("desk-changed", render);
      window.calls = [];
      window.unexpected = [];
      window.__TAURI_INTERNALS__ = {invoke:async (kind,{req}) => {
        if (kind==="request" && req.cmd==="selecta_vault") {
          if (req.op==="plan" && !req.edit)
            return req.member==="saved" ? {...plan,paused:true} : plan;
          if (req.op==="plan" && req.member==="saved" &&
              JSON.stringify(req.edit)==='{"paused":false}') {
            calls.push("saved:false");
            return plan;
          }
          // Leave the simulated listing in flight until the browser closes.
          if (req.op==="list") return new Promise(()=>{});
          if (req.op==="hold_sync") return void calls.push("vault:"+req.paused);
        }
        if (kind==="request" && req.action==="pause_work" &&
            (req.cmd==="analysis" || req.cmd==="stems")) {
          calls.push(req.cmd+":"+req.paused);
          if (window.fail===req.cmd) {
            window.fail = "";
            throw Error("Worker busy");
          }
          if (req.cmd==="analysis") s.library_paused = req.paused;
          else s.stems.paused = req.paused;
          return;
        }
        unexpected.push({kind,req});
        throw Error("Unexpected desk request");
      }};
      window.byId = id => document.querySelector("[data-id="+id+"]");
      window.panel = () => document.querySelector(".workPanel:popover-open");
      window.actions = () => ["vault","library","stems"].map(id =>
        byId("work-"+id)?.textContent || "Fixed").join(" ");
      window.rect = el => {
        const {x,y,width,height}=el.getBoundingClientRect();
        return [x,y,width,height];
      };
      window.layout = () => [byId("left"),byId("right"),
        byId("background-work")].map(rect);
      window.unchanged = () => s.view.board.decks[0]===deck && deck.playing && !plan.paused &&
        !localStorage.length && !sessionStorage.length;
      render();
    `,
  },
  async ({ call, read, until, navigate, logs }) => {
    const click = async (id) => {
      const [x, y, w, h] = await read(`rect(byId("${id}"))`);
      assert.ok(w && h, id + " is visible");
      for (const type of ["mousePressed", "mouseReleased"])
        await call("Input.dispatchMouseEvent", {
          type,
          x: x + w / 2,
          y: y + h / 2,
          button: "left",
          clickCount: 1,
        });
    };
    const open = async (id) => {
      await click(id);
      await until("panel() && document.activeElement===panel()");
      assert.ok(
        await read(`[panel(), ...panel().querySelectorAll("button")].every(el=>{
        const r=el.getBoundingClientRect();
        return r.width && r.height && r.top>=0 && r.left>=0 &&
          r.bottom<=innerHeight && r.right<=innerWidth;
      })`),
      );
    };
    const escape = async () => {
      for (const type of ["rawKeyDown", "keyUp"])
        await call("Input.dispatchKeyEvent", {
          type,
          code: "Escape",
          key: "Escape",
          windowsVirtualKeyCode: 27,
        });
      await until("!panel()");
    };
    const change = async (id, labels, ...commands) => {
      if (id === "all")
        assert.equal(
          await read('byId("work-all").textContent'),
          commands[0].endsWith(":true") ? "Pause all" : "Resume",
        );
      await click("work-" + id);
      await until(`actions()==="${labels}" && !byId("work-all").disabled`);
      assert.deepEqual(await read("calls.splice(0).sort()"), commands.sort());
    };

    for (const [width, inline] of [
      [760, true],
      [760, false],
      [1440, true],
      [1440, false],
    ]) {
      await call("Emulation.setDeviceMetricsOverride", {
        width,
        height: 540,
        mobile: false,
        deviceScaleFactor: 1,
      });
      await navigate();
      await until('!!window.byId?.("background-work")');
      await read(`window.inline=${inline};activity(false)`);
      await until(
        `!!document.querySelector("footer[data-inline-health]")===${inline}`,
      );
      const idle = await read("layout()");
      await open("background-work");
      await click("background-work");
      await until("!panel()");
      await open("background-work");
      await read('start("saved")');
      await until('panel().innerText.includes("Paused in Vault")');
      // A single manual hold survives Pause all and the matching Resume.
      await change("preload", "Resume Pause Pause");
      await until('byId("work-preload").textContent==="Resume"');
      await change(
        "all",
        "Resume Resume Resume",
        "analysis:true",
        "stems:true",
      );
      await change(
        "all",
        "Resume Pause Pause",
        "analysis:false",
        "stems:false",
      );
      assert.equal(await read('byId("work-preload").textContent'), "Resume");
      await change("preload", "Resume Pause Pause");
      await until('byId("work-preload").textContent==="Pause"');
      await change("vault", "Pause Pause Pause", "saved:false");
      await change("vault", "Resume Pause Pause", "vault:true");
      await change("vault", "Pause Pause Pause", "vault:false");
      await escape();
      await read("activity(true)");
      await until('!!byId("background-work").dataset.stems');
      assert.deepEqual(await read("layout()"), idle);
      await read("start()");
      await until('!!byId("work-vault")');
      await read("checkVault()");
      await until(
        'byId("background-work").matches("[data-vault][data-stems]")',
      );
      assert.deepEqual(await read("layout()"), idle);
      await open("background-work");
      assert.match(await read("panel().innerText"), /2\/9/);
      assert.match(await read("panel().innerText"), /15% CPU/);
      await escape();
      await open("background-work");
      await change("vault", "Resume Pause Pause", "vault:true");
      await change("vault", "Pause Pause Pause", "vault:false");
      const jobs = ["analysis", "stems", "vault"];
      await change(
        "all",
        "Resume Resume Resume",
        ...jobs.map((id) => id + ":true"),
      );
      assert.equal(await read('byId("work-preload").textContent'), "Resume");
      await change(
        "all",
        "Pause Pause Pause",
        ...jobs.map((id) => id + ":false"),
      );
      assert.equal(await read('byId("work-preload").textContent'), "Pause");
      await change("library", "Pause Resume Pause", "analysis:true");
      await change("all", "Resume Resume Resume", "vault:true", "stems:true");
      assert.match(await read("panel().innerText"), /Finishing current track/);
      assert.match(
        await read("panel().innerText"),
        /Finishing current section/,
      );
      await read("activity(false)");
      await until(
        'panel().innerText.includes("Sync paused") && byId("background-work").dataset.paused',
      );
      assert.deepEqual(await read("layout()"), idle);

      // A failed release stays in the group. Retry only that job.
      await read('window.fail="stems"');
      await change("all", "Pause Resume Resume", "vault:false", "stems:false");
      assert.match(
        await read('panel().querySelector("[role=alert]").textContent'),
        /Studio stems/,
      );
      await change("all", "Pause Resume Pause", "stems:false");
      assert.ok(await read('!panel().querySelector("[role=alert]")'));

      // Releasing and pausing one job individually gives it its own hold.
      await change("all", "Resume Resume Resume", "vault:true", "stems:true");
      await change("stems", "Resume Resume Pause", "stems:false");
      await change("stems", "Resume Resume Resume", "stems:true");
      await change("all", "Pause Resume Resume", "vault:false");
      await change("stems", "Pause Resume Pause", "stems:false");
      await change("library", "Pause Pause Pause", "analysis:false");
      await escape();
      assert.deepEqual(await read("unexpected"), []);
      assert.ok(await read("unchanged()"));
      assert.deepEqual(await read("layout()"), idle);
    }
    assert.deepEqual(logs, []);
    console.log(
      "Background controls, group holds, retry and footer layout passed.",
    );
  },
);
