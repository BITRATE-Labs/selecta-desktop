// Private Windows release origin. Two bounded slots allow a full read-back
// before changing the single public-to-members pointer. No bucket listings.
const chunk = 16 * 1024 * 1024;
const maxParts = 26;
const common = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};
const reply = (code, body = null, type = "text/plain") =>
  new Response(body, {
    status: code,
    headers: { ...common, "content-type": type },
  });
const hex = (s) => Uint8Array.from(s.match(/../g), (v) => parseInt(v, 16));
const string = (b) =>
  Array.from(new Uint8Array(b), (n) => n.toString(16).padStart(2, "0")).join(
    "",
  );
const text = new TextEncoder();
const digest = /^[a-f0-9]{64}$/;
const channel = "stable";
const path = (slot, index) => "windows/" + slot + "/" + index;

async function authorized(req, expected) {
  const token = req.headers
    .get("authorization")
    ?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
  return (
    !!token &&
    string(await crypto.subtle.digest("SHA-256", hex(token))) === expected
  );
}
async function signed(req, publicKey) {
  if (!(
    Number(req.headers.get("content-length")) > 0 &&
    Number(req.headers.get("content-length")) <= 16384
  ))
    return null;
  const raw = await req.text();
  try {
    const { signature, payload } = JSON.parse(raw);
    if (!/^[0-9a-f]{128}$/.test(signature) || typeof payload !== "string")
      return null;
    const key = await crypto.subtle.importKey(
      "raw",
      hex(publicKey),
      "Ed25519",
      false,
      ["verify"],
    );
    if (
      !(await crypto.subtle.verify(
        "Ed25519",
        key,
        hex(signature),
        text.encode(payload),
      ))
    )
      return null;
    const p = JSON.parse(payload);
    if (
      p.target !== "windows-x86_64" ||
      p.product !== "net.basicbit.selecta.desktop" ||
      !/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(
        p.release.app,
      ) ||
      !digest.test(p.archive) ||
      !digest.test(p.index) ||
      !Number.isInteger(p.bytes) ||
      p.bytes <= 0 ||
      p.bytes > chunk * maxParts
    )
      return null;
    return { raw, ...p };
  } catch {
    return null;
  }
}
function newer(a, b) {
  const previous = b.split(".").map(Number);
  return (
    a
      .split(".")
      .map((n, i) => Number(n) - previous[i])
      .find((n) => n !== 0) > 0
  );
}
async function streamParts(storage, slot, p, dest) {
  for (let i = 0; i * chunk < p.bytes; i++) {
    const { value, metadata } = await storage.getWithMetadata(
      path(slot, i),
      "stream",
    );
    if (
      !value ||
      metadata?.archive !== p.archive ||
      metadata?.size !== Math.min(chunk, p.bytes - i * chunk)
    ) {
      await value?.cancel();
      throw Error("Release is incomplete");
    }
    if (dest) await value.pipeTo(dest, { preventClose: true });
    else await value.cancel();
  }
  if (dest) await dest.close();
}
function download(storage, slot, p) {
  const { readable, writable } = new FixedLengthStream(p.bytes);
  streamParts(storage, slot, p, writable).catch(() =>
    writable.abort().catch(() => {}),
  );
  return reply(200, readable, "application/octet-stream");
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname !== env.HOST || url.protocol !== "https:" || url.search)
      return reply(404);
    const reading = request.method === "GET";
    const publishing = request.method === "PUT" || request.method === "POST";
    if (!reading && !publishing) return reply(405);
    if (!(await authorized(request, reading ? env.READ_HASH : env.WRITE_HASH)))
      return reply(403);
    const store = env.RELEASES;
    const current = await store.getWithMetadata(channel, "text");
    const slot = current.metadata?.slot;
    const active =
      current.value && JSON.parse(JSON.parse(current.value).payload);
    if (reading) {
      if (url.pathname === "/stable/channel.json") {
        const response = current.value
          ? reply(200, current.value, "application/json")
          : reply(404);
        if (current.value) response.headers.set("x-release-slot", String(slot));
        return response;
      }
      if (
        active &&
        url.pathname ===
          "/stable/" + active.release.app + "/Selecta-win-x64.zip"
      )
        return download(store, slot, active);
      return reply(404);
    }
    const target = url.pathname.match(
      /^\/publish\/([01])\/(verify|activate|part\/(\d{1,2}))$/,
    );
    if (!target) return reply(404);
    const next = Number(target[1]);
    if (next === slot) return reply(409);
    if (request.method === "PUT" && target[3] != null) {
      const n = Number(target[3]);
      const size = Number(request.headers.get("content-length"));
      const archive = request.headers.get("x-archive-sha256");
      if (
        n >= maxParts ||
        !digest.test(archive) ||
        !Number.isInteger(size) ||
        size <= 0 ||
        size > chunk
      )
        return reply(400);
      await store.put(path(next, n), request.body, {
        metadata: { archive, size },
      });
      return reply(204);
    }
    if (request.method !== "POST" || target[3] != null) return reply(405);
    const p = await signed(request, env.SIGN_KEY);
    if (!p) return reply(400);
    if (active && !newer(p.release.app, active.release.app)) return reply(409);
    if (target[2] === "verify") return download(store, next, p);
    try {
      await streamParts(store, next, p, null);
    } catch {
      return reply(409);
    }
    await store.put(channel, p.raw, { metadata: { slot: next } });
    return reply(204);
  },
};
