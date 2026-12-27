// Only Vault metadata travels through this route. Storage receives encrypted files directly.
export default {
  async fetch(request, env) {
    const { origin, pathname, search } = new URL(request.url);
    if (!pathname.startsWith("/api/vault/")) {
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
    const headers = {
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
      "X-Content-Type-Options": "nosniff",
    };
    const refuse = (status) => new Response("{}", { status, headers });
    const action = pathname.slice("/api/vault/".length);
    const route = new Map([
      ["connect", "https://trackselecta.com/api/mcp/connect"],
      ["status", "/api/key/login/status"],
      ["account", "/api/key/context"],
      ["revoke", "/api/key/revoke"],
      ["list", "/api/vault/list"],
      ["private", "/api/vault/private"],
      ["download", "/api/vault/download"],
    ]).get(action);
    if (!route || search) return refuse(404);
    if (
      request.method !== "POST" ||
      request.headers.get("origin") !== origin ||
      request.headers.get("content-type") !== "application/json"
    )
      return refuse(403);
    const length = Number(request.headers.get("content-length"));
    const limit = action === "private" ? 256 * 1024 : 2048;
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
const vaultScopes = (scopes, upload) =>
  Array.isArray(scopes) &&
  scopes.includes("vault:read") &&
  scopes.every((s) => s === "vault:read" || (upload && s === "vault:write"));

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
    Object.keys(input).some((k) => k !== "upload")
  )
    return refuse(400);
  const upload = input.upload;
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
    scopes: upload ? ["vault:read", "vault:write"] : ["vault:read"],
  });
  const result = await upstream(route, undefined, body);
  if (!result.ok) return refuse(result.status);
  return showApproval(result, key, upload, context);
}

async function showApproval(result, key, upload, { cookie, answer, refuse }) {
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
    !vaultScopes(scopes, upload)
  )
    return refuse(502);
  await cookie.save({ key, device: deviceCode, upload }, pendingLifetime);
  return answer({ userCode, token });
}

async function acceptGrant(result, { cookie, session, answer, refuse }) {
  const { key } = session;
  const { memberId, displayName, scopes } = await result.json();
  if (
    typeof memberId !== "string" ||
    !memberId ||
    !vaultScopes(scopes, session.upload)
  )
    return refuse(403);
  const write = scopes.includes("vault:write");
  await cookie.save({ key, upload: write }, activeLifetime);
  return answer({
    name:
      typeof displayName === "string" ? displayName.trim().slice(0, 80) : "",
    write,
  });
}

async function useGrant(request, route, action, context, limit) {
  const { session, cookie, refuse } = context;
  const read = action === "status" || action === "account";
  if (action === "revoke") cookie.clear();
  else if (read !== !!session.device) return refuse(401);
  if (action === "private" && !session.upload) return refuse(403);
  const key = action === "status" ? session.device : session.key;
  let body;
  if (!read) {
    body = action === "revoke" ? "{}" : await request.arrayBuffer();
    if (body.byteLength > limit) return refuse(413);
  }
  const result = await upstream(
    "https://upbeat-cormorant-912.convex.site" + route,
    key,
    body,
  );
  return grantReply(result, action, context);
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
  return new Response(result.body, { headers });
}
