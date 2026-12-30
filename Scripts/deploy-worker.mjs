import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export async function checkRelay(get = fetch) {
  const origin = "https://selecta-rooms.basicbit.net";
  const read = async (path) => {
    const response = await get(origin + path, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok)
      throw Error("Room relay returned HTTP " + response.status);
    return response.json();
  };
  const health = await read("/health");
  if (
    health.service !== "selecta-rooms" ||
    health.relay !== 2 ||
    health.listenerCodes !== true
  )
    throw Error("The live room relay is missing private listener codes.");
  // Check the same routes the clients use. Never print room details.
  const probe = (0).toString(36).padStart(6, "0");
  for (const path of ["/v1/rooms", "/v1/rooms/" + probe]) {
    if (!Array.isArray((await read(path)).rooms))
      throw Error("Unexpected room directory response.");
  }
}

// One fingerprint per service. A website-only change should never restart
// active rooms. Include the bundled modules as well as the runtime config.
export function fingerprint(config, bundle, assets, pin) {
  const hash = createHash("sha256");
  function add(name, bytes) {
    hash.update(JSON.stringify([name, bytes.length]) + "\n");
    hash.update(bytes);
  }
  function tree(root, skipMaps) {
    const files = readdirSync(root, { recursive: true, withFileTypes: true });
    const paths = [];
    for (const file of files) {
      if (file.isSymbolicLink()) throw Error("Unexpected link in deployment.");
      if (
        !file.isFile() ||
        (skipMaps && (file.name.endsWith(".map") || file.name === "README.md"))
      )
        continue;
      paths.push(join(file.parentPath, file.name));
    }
    if (!paths.length) throw Error("No files in deployment.");
    for (const name of paths.sort())
      add(relative(root, name).split(sep).join("/"), readFileSync(name));
  }
  add(
    "config",
    Buffer.from(readFileSync(config, "utf8").replaceAll("\r\n", "\n")),
  );
  tree(bundle, true);
  if (assets) {
    add("vault", Buffer.from(pin || "disabled"));
    tree(assets, false);
  }
  return hash.digest("hex");
}

export async function reconcile({ label, history, current, publish, verify }) {
  if (!current()) return "stale";
  const [live] = history().sort(
    (a, b) => Date.parse(b.created_on) - Date.parse(a.created_on),
  );
  if (!live)
    throw Error(
      "No live deployment. Set up the Worker before enabling automatic updates.",
    );
  if (live.versions.length !== 1 || live.versions[0].percentage !== 100)
    throw Error("The Worker has a staged rollout. Finish it before deploying.");
  const same = live.annotations?.["workers/message"] === label;
  if (!same) {
    if (!current()) return "stale";
    publish();
  }
  await verify();
  return same ? "unchanged" : "deployed";
}

async function deploy(service) {
  const env = process.env;
  if (
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_REPOSITORY !== "BITRATE-Labs/selecta-desktop" ||
    !["push", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME)
  )
    throw Error("Only a main build can publish Selecta.");
  if (!["rooms", "web"].includes(service))
    throw Error("Expected rooms or web.");
  if (!env.CLOUDFLARE_API_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID)
    throw Error("Configure Cloudflare in the selecta-web environment.");
  const web = service === "web";
  const config = (web ? "web" : "Rooms") + "/wrangler.jsonc";
  const label =
    "Selecta " +
    service +
    " " +
    fingerprint(
      config,
      join(env.RUNNER_TEMP, service + "-bundle"),
      web ? "web/dist" : null,
      env.SELECTA_VAULT_SHA256,
    );
  const { GH_TOKEN, CLOUDFLARE_API_TOKEN, ...other } = env;
  const wrangler = join(env.RUNNER_TEMP, "cf/node_modules/.bin/wrangler");
  const run = (args, stdio = "pipe") =>
    execFileSync(wrangler, [...args, "--config", config], {
      encoding: "utf8",
      stdio,
      env: { ...other, CLOUDFLARE_API_TOKEN },
    });
  const status = await reconcile({
    label,
    history: () => JSON.parse(run(["deployments", "list", "--json"])),
    current: () =>
      execFileSync(
        "gh",
        [
          "api",
          "repos/" + env.GITHUB_REPOSITORY + "/commits/main",
          "--jq",
          ".sha",
        ],
        {
          encoding: "utf8",
          env: { ...other, GH_TOKEN },
        },
      ).trim() === env.GITHUB_SHA,
    publish: () =>
      run(
        [
          "deploy",
          "--keep-vars",
          "--message",
          label,
          ...(web
            ? [
                "--var",
                "SELECTA_VAULT_SHA256:" +
                  (env.SELECTA_VAULT_SHA256 || "disabled"),
              ]
            : []),
        ],
        "inherit",
      ),
    verify: async () => {
      if (web) return; // The following step compares live bytes to the tested site.
      for (let n = 0; ; n++) {
        try {
          await checkRelay();
          return;
        } catch (e) {
          if (n >= 7) throw e;
          await wait(4000);
        }
      }
    },
  });
  process.stdout.write(service + " " + status + "\n");
  if (env.GITHUB_OUTPUT)
    appendFileSync(env.GITHUB_OUTPUT, "status=" + status + "\n");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  if (process.argv[2] === "check") await checkRelay();
  else await deploy(process.argv[2]);
}
