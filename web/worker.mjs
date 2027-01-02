import { findPublic, roomPath } from "../src/room-link.ts";
import { roomMetadata } from "./metadata.ts";

// Only look at listed rooms. The direct lookup also includes unlisted rooms.
async function listedRoom(code) {
  try {
    const response = await fetch(
      "https://selecta-rooms.basicbit.net/v1/rooms",
      {
        signal: AbortSignal.timeout(600),
        redirect: "error",
        cache: "no-store",
      },
    );
    if (!response.ok) return;
    const { rooms } = await response.json();
    if (!Array.isArray(rooms)) return;
    return findPublic(rooms, code);
  } catch {
    // Room access still works when the directory or preview times out.
  }
}

// The public logo or picture of a DJ in a room. Everything comes from VRDex
// itself, and the listener's address stays here.
async function djPicture(pathname) {
  const [, slug, id] =
    /^\/dj\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([\w-]{1,128})$/.exec(pathname) ?? [];
  const reply = (body, type, seconds) =>
    new Response(body, {
      status: body ? 200 : 404,
      headers: {
        ...(type && { "Content-Type": type }),
        "Cache-Control": "public, max-age=" + seconds,
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        "X-Content-Type-Options": "nosniff",
      },
    });
  const ask = async (path) => {
    const url = new URL(path, "https://vrdex.net");
    if (url.origin !== "https://vrdex.net") throw Error("Not VRDex");
    const response = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      redirect: "error",
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 3600 } },
    });
    if (!response.ok) throw Error("No answer");
    return response;
  };
  try {
    if (!slug || slug.length < 3 || slug.length > 64)
      return reply(null, "", 300);
    const person = await (await ask("/api/v0/people/" + slug)).json();
    const kit = person.mediaKit;
    const picture =
      kit?.primaryLogo?.imageUrl ??
      kit?.profileImage?.imageUrl ??
      person.avatarImageUrl;
    if (person.id !== id || person.profileType !== "person" || !picture)
      return reply(null, "", 300);
    const image = await ask(picture);
    const type = image.headers.get("content-type")?.split(";")[0];
    const body = await image.arrayBuffer();
    if (
      !/^image\/(png|jpeg|webp|svg\+xml)$/.test(type ?? "") ||
      body.byteLength > 2_000_000
    )
      return reply(null, "", 300);
    return reply(body, type, 3600);
  } catch {
    return reply(null, "", 60);
  }
}

async function roomPage(request, env, path, target) {
  const head = request.method === "HEAD";
  // A browser looks up the room itself. Never hold up a listener for an unfurl.
  const navigate = request.headers.get("sec-fetch-mode") === "navigate";
  const [asset, room] = await Promise.all([
    env.ASSETS.fetch(new Request(new URL("/", request.url))),
    head || navigate ? undefined : listedRoom(target.code),
  ]);
  if (!asset.ok || !asset.headers.get("content-type")?.includes("text/html"))
    return asset;

  const headers = new Headers(asset.headers);
  for (const name of [
    "Content-Length",
    "Content-Encoding",
    "ETag",
    "Last-Modified",
    "Accept-Ranges",
  ])
    headers.delete(name);
  headers.set("Cache-Control", "no-store, no-transform");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  if (head) return new Response(null, { headers });
  const html = await asset.text();
  return new Response(
    html.replace(/<!--selecta-card-->[\s\S]*?<!--\/selecta-card-->/, () =>
      roomMetadata(path, target.view, room),
    ),
    { headers },
  );
}

export default {
  async fetch(request, env) {
    const { origin, pathname, search } = new URL(request.url);
    const read = request.method === "GET" || request.method === "HEAD";
    if (origin === "http://selecta.basicbit.net")
      return read
        ? Response.redirect(
            "https://selecta.basicbit.net" + pathname + search,
            308,
          )
        : new Response(null, { status: 403 });
    if (read && pathname.startsWith("/dj/")) return djPicture(pathname);
    if (!pathname.startsWith("/api/vault/")) {
      const target = read && roomPath(pathname);
      if (target) return roomPage(request, env, pathname, target);
      const asset = await env.ASSETS.fetch(request);
      // Old tabs can request an entry file removed by an atomic deployment.
      // Never send a login page or SPA fallback as a JavaScript module.
      if (
        /^\/assets\/(app|listen)-[\w-]+\.js$/.test(pathname) &&
        (asset.status === 404 ||
          asset.headers.get("content-type")?.includes("text/html"))
      ) {
        return new Response(
          `const url=new URL(location.href);if(!url.searchParams.has("refresh")){url.searchParams.set("refresh","1");location.replace(url.href)}else{document.body.textContent="Selecta could not load. Please reload the page."}`,
          {
            headers: {
              "Content-Type": "text/javascript",
              "Cache-Control": "no-store",
            },
          },
        );
      }
      return asset;
    }
    // Own uploads go straight to storage. Friend playback uses bounded,
    // authorized parts so storage credentials never go to a friend.
    const headers = {
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
      "X-Content-Type-Options": "nosniff",
    };
    const refuse = (status) => new Response("{}", { status, headers });
    const action = pathname.slice("/api/vault/".length);
    const route =
      new Map([
        ["connect", "https://trackselecta.com/api/mcp/connect"],
        ["status", "/api/key/login/status"],
        ["account", "/api/key/context"],
        ["revoke", "/api/key/revoke"],
        ["list", "/api/vault/list"],
        ["private", "/api/vault/private"],
        ["download", "/api/vault/download"],
      ]).get(action) ?? libraryRoutes.get(action)?.path;
    if (!route || search) return refuse(404);
    if (
      request.method !== "POST" ||
      request.headers.get("origin") !== origin ||
      request.headers.get("content-type") !== "application/json"
    )
      return refuse(403);
    const length = Number(request.headers.get("content-length"));
    const limit =
      libraryRoutes.get(action)?.limit ??
      (action === "private" ? 256 * 1024 : 2048);
    if (!Number.isInteger(length) || length <= 0 || length > limit)
      return refuse(413);
    try {
      return await vault(request, env, action, route, headers, refuse, limit);
    } catch {
      return refuse(502);
    }
  },
};

// The browser receives a tab identifier and an encrypted HttpOnly cookie.
// Only this Worker can open the cookie. Neither part works on its own.
const encoder = new TextEncoder();
const hex = (bytes) =>
  [...new Uint8Array(bytes)]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
const unhex = (text) =>
  Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const pendingLifetime = 305;
const activeLifetime = 6 * 60 * 60;

async function sessionCookie(request, secret, tab, headers) {
  const origin = new URL(request.url).origin;
  const binding = encoder.encode(origin + "/api/vault/" + tab);
  const name =
    "__Host-Selecta-" +
    hex(await crypto.subtle.digest("SHA-256", binding)).slice(0, 32);
  const key = await crypto.subtle.importKey(
    "raw",
    unhex(secret),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  const options = (iv) => ({ name: "AES-GCM", iv, additionalData: binding });
  const set = (value, seconds) => {
    headers["Set-Cookie"] =
      name +
      "=" +
      value +
      "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=" +
      seconds;
  };
  return {
    async save(grant, seconds) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plain = encoder.encode(
        JSON.stringify({ ...grant, until: Date.now() + seconds * 1000 }),
      );
      const body = await crypto.subtle.encrypt(options(iv), key, plain);
      set(hex(iv) + hex(body), seconds);
    },
    async read() {
      const raw = (request.headers.get("cookie") ?? "")
        .split(/;\s*/)
        .find((c) => c.startsWith(name + "="))
        ?.slice(name.length + 1);
      if (!raw || !/^(?:[a-f0-9]{2}){28,1024}$/.test(raw)) return;
      try {
        const bytes = unhex(raw);
        const plain = await crypto.subtle.decrypt(
          options(bytes.subarray(0, 12)),
          key,
          bytes.subarray(12),
        );
        const grant = JSON.parse(new TextDecoder().decode(plain));
        if (grant.until > Date.now()) return grant;
      } catch {
        // An expired or superseded cookie gives no access.
      }
    },
    clear() {
      set("", 0);
    },
  };
}

const alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
// No generic account proxy. In particular a playlist grant cannot grant another
// person access, discover members or connect to a group through this tab.
const libraryRoutes = new Map([
  ...["list", "update", "identify", "request"].map((op) => [
    "friend-room-" + op,
    {
      path: "/api/friends/rooms/" + op,
      friend: true,
      write: op === "update" || op === "request",
      limit: 2048,
    },
  ]),
  ...["state", "set", "list", "match", "play"].map((op) => [
    "friend-" + op,
    {
      path: "/api/friends/vault/" + op,
      friend: true,
      write: op === "set",
      limit: op === "match" ? 128 * 1024 : op === "list" ? 8192 : 4096,
    },
  ]),
  ["playlists", { path: "/api/playlists/list", limit: 12 * 1024 }],
  ["playlist", { path: "/api/playlists/get", limit: 2048 }],
  ["create", { path: "/api/playlists/create", limit: 256 * 1024, write: true }],
  ["edit", { path: "/api/playlists/edit", limit: 256 * 1024, write: true }],
  ["trash", { path: "/api/playlists/setDeleted", limit: 2048, write: true }],
  ["preparation", { path: "/api/preparation/read", limit: 8 * 1024 }],
  ["sources", { path: "/api/research/sources", limit: 2048 }],
  [
    "save-preparation",
    { path: "/api/preparation/save", limit: 132 * 1024, write: true },
  ],
]);
const libraryReads = ["playlists:read", "library:read"];
const libraryWrites = ["playlists:write", "library:write"];
const requestedScopes = (upload, sync) => [
  "vault:read",
  ...(upload ? ["vault:write"] : []),
  ...(sync
    ? [
        ...libraryReads,
        ...libraryWrites,
        "friends:read",
        ...(upload ? ["friends:write"] : []),
      ]
    : []),
];
const vaultScopes = (scopes, upload, sync) =>
  Array.isArray(scopes) &&
  scopes.includes("vault:read") &&
  scopes.every((s) => requestedScopes(upload, sync).includes(s));

async function vault(request, env, action, route, headers, refuse, limit) {
  if (
    !/^[a-f0-9]{64}$/.test(env?.SELECTA_VAULT_SHA256 ?? "") ||
    !/^[a-f0-9]{64}$/.test(env?.SELECTA_VAULT_SESSION ?? "")
  )
    return refuse(503);
  const connect = action === "connect";
  if (request.headers.has("authorization")) return refuse(401);
  const tab = request.headers.get("x-selecta-tab");
  if (!tab || !/^[a-f0-9]{32}$/.test(tab)) return refuse(401);
  const cookie = await sessionCookie(
    request,
    env.SELECTA_VAULT_SESSION,
    tab,
    headers,
  );
  const session = await cookie.read();
  const answer = (body) => Response.json(body, { headers });
  const context = { cookie, session, answer, refuse, headers };
  if (connect) return beginApproval(request, route, context);
  if (!session) return refuse(action === "revoke" ? 410 : 401);
  return useGrant(request, route, action, context, limit);
}

async function upstream(url, key, body) {
  return fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(key ? { authorization: "Bearer " + key } : {}),
      "content-type": "application/json",
    },
    body,
    credentials: "omit",
    redirect: "error",
  });
}

async function beginApproval(request, route, context) {
  const { session, refuse } = context;
  if (session) return refuse(409);
  const input = await request.json();
  if (
    !input ||
    typeof input.upload !== "boolean" ||
    (input.sync !== undefined && typeof input.sync !== "boolean") ||
    Object.keys(input).some((k) => k !== "upload" && k !== "sync")
  )
    return refuse(400);
  const upload = input.upload;
  const sync = input.sync === true;
  const key =
    "sk_" +
    [...crypto.getRandomValues(new Uint8Array(40))]
      .map((n) => alphabet[n & 63])
      .join("");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode("selecta/api-key/1 " + key),
  );
  const body = JSON.stringify({
    keyHash: hex(digest),
    prefix: key.slice(0, 11),
    name: "Selecta in this browser",
    client: "desktop",
    scopes: requestedScopes(upload, sync),
  });
  const result = await upstream(route, undefined, body);
  if (!result.ok) return refuse(result.status);
  return showApproval(result, { key, upload, sync }, context);
}

async function showApproval(result, grant, { cookie, answer, refuse }) {
  const { deviceCode, userCode, token, convexUrl, scopes } =
    await result.json();
  if (
    convexUrl !== "https://upbeat-cormorant-912.convex.cloud" ||
    typeof deviceCode !== "string" ||
    !/^sk_[\w-]{40}$/.test(deviceCode) ||
    typeof userCode !== "string" ||
    !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(userCode) ||
    typeof token !== "string" ||
    token.length > 1024 ||
    !/^[\w-]+\.[\w-]+$/.test(token) ||
    !vaultScopes(scopes, grant.upload, grant.sync)
  )
    return refuse(502);
  await cookie.save({ ...grant, device: deviceCode }, pendingLifetime);
  return answer({ userCode, token });
}

async function acceptGrant(result, { cookie, session, answer, refuse }) {
  const { key } = session;
  const { memberId, displayName, scopes } = await result.json();
  if (
    typeof memberId !== "string" ||
    !memberId ||
    !vaultScopes(scopes, session.upload, session.sync)
  )
    return refuse(403);
  const write = scopes.includes("vault:write");
  const readable = libraryReads.every((s) => scopes.includes(s));
  const sync = readable
    ? libraryWrites.every((s) => scopes.includes(s))
      ? "edit"
      : "read"
    : undefined;
  const friends = scopes.includes("friends:read")
    ? write && scopes.includes("friends:write")
      ? "edit"
      : "read"
    : undefined;
  await cookie.save({ key, upload: write, sync, friends }, activeLifetime);
  return answer({
    name:
      typeof displayName === "string" ? displayName.trim().slice(0, 80) : "",
    write,
    sync,
    friends,
  });
}

async function useGrant(request, route, action, context, limit) {
  const { session, cookie, refuse } = context;
  const read = action === "status" || action === "account";
  if (action === "revoke") cookie.clear();
  else if (read !== !!session.device) return refuse(401);
  if (action === "private" && !session.upload) return refuse(403);
  const library = libraryRoutes.get(action);
  const permitted = library?.friend ? session.friends : session.sync;
  if (library && (!permitted || (library.write && permitted !== "edit")))
    return refuse(403);
  const key = action === "status" ? session.device : session.key;
  let body;
  if (!read) {
    body = action === "revoke" ? "{}" : await request.arrayBuffer();
    if (body.byteLength > limit) return refuse(413);
    if (library && !personalRequest(action, body)) return refuse(400);
  }
  const result = await upstream(
    "https://upbeat-cormorant-912.convex.site" + route,
    key,
    body,
  );
  return grantReply(result, action, context);
}

function personalRequest(action, body) {
  try {
    const args = JSON.parse(new TextDecoder().decode(body));
    if (!args || typeof args !== "object" || Array.isArray(args)) return false;
    if (action === "playlists")
      return args.kind === "owned" || args.kind === "trash";
    return !("groupId" in args);
  } catch {
    return false;
  }
}

async function grantReply(result, action, context) {
  const { cookie, refuse, answer, headers } = context;
  if (!result.ok) {
    if (result.status === 401 && action !== "status") cookie.clear();
    return refuse(result.status);
  }
  if (action === "status") {
    if ((await result.json()).status !== "approved") return refuse(502);
    return answer({ status: "approved" });
  }
  if (action === "account") return acceptGrant(result, context);
  if (action === "revoke") return answer({});
  if (action === "friend-play") {
    const reply = new Headers(headers);
    reply.set("Content-Type", "application/octet-stream");
    for (const name of [
      "X-Selecta-Format",
      "X-Selecta-Size",
      "X-Selecta-Next",
    ]) {
      const value = result.headers.get(name);
      if (!value) return refuse(502);
      reply.set(name, value);
    }
    return new Response(result.body, { headers: reply });
  }
  return new Response(result.body, { headers });
}
