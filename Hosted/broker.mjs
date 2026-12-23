import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { isAbsolute } from "node:path";

// Only a trusted gateway runs in front of this loopback service. It authenticates
// the pilot account, verifies Origin and replaces both identity headers.
export function listenBroker({
  binary,
  secret,
  localRelay,
  publicRelay = false,
  port = 0,
  capacity = 4,
}) {
  if (!secret || !/^[a-zA-Z0-9_-]{32,128}$/.test(secret))
    throw Error("Set a gateway key of at least 32 base64url characters");
  if (!isAbsolute(binary)) throw Error("Supply an absolute clock binary path");
  if (!localRelay && !publicRelay) throw Error("No relay configured");
  const auth = Buffer.from("Bearer " + secret);
  const workers = new Map();
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    const fail = (status) => res.writeHead(status).end("{}");
    if (req.method !== "POST" || req.url !== "/api/hosted/rooms")
      return fail(404);
    const token = Buffer.from(req.headers.authorization || "");
    const account = req.headers["x-selecta-account"];
    if (
      token.length !== auth.length ||
      !timingSafeEqual(token, auth) ||
      req.headers["x-selecta-host"] !== "1" ||
      typeof account !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(account)
    )
      return fail(403);
    if (
      req.headers["transfer-encoding"] ||
      Number(req.headers["content-length"] || 0) !== 0
    )
      return fail(400);
    if (workers.has(account)) return fail(409);
    if (workers.size >= capacity) return fail(503);
    const child = spawn(binary, [], {
      env: {
        SystemRoot: process.env.SystemRoot,
        SELECTA_HOSTED_PILOT: "1",
        ...(localRelay
          ? { SELECTA_ROOMS_LOCAL: localRelay }
          : { SELECTA_HOSTED_PUBLIC_RELAY: "1" }),
      },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    workers.set(account, child);
    let buffer = "";
    const timeout = setTimeout(stop, 15000);
    function stop() {
      clearTimeout(timeout);
      if (!res.writableEnded && !res.destroyed) fail(502);
      child.kill();
    }
    res.once("close", () => {
      if (!res.writableFinished) stop();
    });
    child.once("error", stop);
    child.once("close", () => {
      clearTimeout(timeout);
      workers.delete(account);
      if (!res.writableEnded && !res.destroyed) fail(502);
    });
    child.stdout.on("data", (chunk) => {
      if (res.writableEnded || res.destroyed) return;
      buffer += chunk.toString("utf8");
      if (buffer.length > 256) return stop();
      if (!buffer.includes("\n")) return;
      let ticket;
      try {
        ticket = JSON.parse(buffer);
      } catch {
        return stop();
      }
      buffer = "";
      if (
        typeof ticket?.invite !== "string" ||
        !/^promoted\/{3}[a-f0-9]{32}\/[a-f0-9]{32}\/$/.test(ticket.invite)
      )
        return stop();
      clearTimeout(timeout);
      res.writeHead(201).end(JSON.stringify({ invite: ticket.invite }));
    });
  });
  server.on("close", () => {
    for (const child of workers.values()) child.kill();
  });
  return server.listen(port, "127.0.0.1");
}

if (import.meta.main) {
  const broker = listenBroker({
    binary: process.env.SELECTA_HOSTED_CLOCK,
    secret: process.env.SELECTA_HOSTED_GATEWAY_KEY,
    localRelay: process.env.SELECTA_ROOMS_LOCAL,
    publicRelay: process.env.SELECTA_HOSTED_PUBLIC_RELAY === "1",
    port: Number(process.env.PORT || 8831),
  });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      broker.close();
      broker.closeAllConnections();
    });
}
