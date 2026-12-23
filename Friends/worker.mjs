// Dedicated origin. OAuth tokens stay on the worker. Only the hashed Selecta
// session is durable. This service cannot approve a DJ or grant audio access.
const origins = new Set([
  "https://selecta.basicbit.net",
  "http://tauri.localhost",
  "https://tauri.localhost",
]);
function requireThat(ok, status, message) {
  if (!ok) throw { status, message };
}
const random = () => crypto.randomUUID();
async function digest(value) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  ]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}
const pair = "((sender=? AND recipient=?) OR (recipient=? AND sender=?))";
function cleanHandle(h) {
  requireThat(
    typeof h === "string" && /^[a-z0-9_]{3,24}$/i.test(h),
    400,
    "Use 3 to 24 letters, numbers or underscores.",
  );
  return h.toLowerCase();
}
async function api(req, env, action, body) {
  const now = Math.floor(Date.now() / 1000);
  const sql = (q, ...params) => env.FRIENDS.prepare(q).bind(...params);
  const clerk = env.CLERK_ORIGIN;
  const client_id = env.CLERK_CLIENT_ID;
  requireThat(
    env.FRIENDS && clerk && client_id && env.LIMIT,
    503,
    "Friends is not configured.",
  );
  const limit = async (key) =>
    requireThat(
      (await env.LIMIT.limit({ key })).success,
      429,
      "Please wait a minute and try again.",
    );
  const oauth = async (path, fields) =>
    fetch(clerk + "/oauth/" + path, {
      method: "POST",
      body: new URLSearchParams({ client_id, ...fields }),
      redirect: "error",
    });
  if (action === "start" || action === "poll") {
    await limit(action + ":" + req.headers.get("CF-Connecting-IP"));
    if (action === "start") {
      const r = await oauth("device_authorization", { scope: "openid" });
      requireThat(r.ok, 502, "Could not start sign-in.");
      const { device_code, user_code, verification_uri, interval, expires_in } =
        await r.json();
      requireThat(
        new URL(verification_uri).protocol === "https:" &&
          verification_uri === env.VERIFICATION_URI &&
          user_code &&
          device_code,
        502,
        "Sign-in unavailable.",
      );
      return {
        device_code,
        user_code,
        verification_uri,
        interval: interval || 5,
        expires_in,
      };
    }
    requireThat(
      typeof body.device_code === "string" && body.device_code.length < 1024,
      400,
      "Invalid sign-in.",
    );
    const response = await oauth("token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: body.device_code,
    });
    const auth = await response.json();
    if (
      !response.ok &&
      ["authorization_pending", "slow_down"].includes(auth.error)
    )
      return { pending: auth.error };
    requireThat(
      response.ok && auth.access_token,
      400,
      "Sign-in expired or was declined.",
    );
    const info = await fetch(clerk + "/oauth/userinfo", {
      headers: { Authorization: "Bearer " + auth.access_token },
      redirect: "error",
    });
    requireThat(info.ok, 502, "Could not verify your account.");
    const { sub } = await info.json();
    requireThat(
      typeof sub === "string" && sub.length > 0,
      502,
      "Missing account identity.",
    );
    const subject = clerk + "|" + sub;
    await sql(
      "INSERT INTO users(id,subject,analytics) VALUES(?,?,?) ON CONFLICT(subject) DO NOTHING",
      random(),
      subject,
      random(),
    ).run();
    const token = random() + random();
    await sql("DELETE FROM sessions WHERE expires<=?", now).run();
    await sql("DELETE FROM invites WHERE expires<=?", now).run();
    await sql(
      "INSERT INTO sessions(hash,user,expires) SELECT ?,id,? FROM users WHERE subject=?",
      await digest(token),
      now + 43200,
      subject,
    ).run();
    return { token };
  }
  const hash = await digest(
    (req.headers.get("Authorization") || "").replace(/^Bearer /, ""),
  );
  const me = await sql(
    "SELECT u.id,u.handle,u.name,u.analytics AS analyticsId FROM sessions s JOIN users u ON u.id=s.user WHERE s.hash=? AND s.expires>?",
    hash,
    now,
  ).first();
  requireThat(me, 401, "Sign in again.");
  if (action === "logout") {
    await sql("DELETE FROM sessions WHERE hash=?", hash).run();
    return {};
  }
  const id = me.id;
  await limit((action === "state" ? "read:" : "write:") + id);
  if (action === "profile") {
    const handle = cleanHandle(body.handle);
    const name = body.name;
    requireThat(
      typeof name === "string" &&
        name.trim() &&
        Array.from(name).length <= 28 &&
        !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name),
      400,
      "Choose a display name up to 28 characters.",
    );
    requireThat(
      !me.handle || me.handle === handle,
      409,
      "Your handle is already set.",
    );
    const row = await sql(
      "UPDATE OR IGNORE users SET handle=?,name=? WHERE id=? AND (handle IS NULL OR handle=?) RETURNING handle,name",
      handle,
      name.trim(),
      id,
      handle,
    ).first();
    requireThat(row, 409, "That handle is taken.");
    Object.assign(me, row);
  } else if (action === "state") {
    if (typeof body.available === "boolean")
      await sql(
        "UPDATE sessions SET available=? WHERE hash=?",
        body.available ? now + 70 : 0,
        hash,
      ).run();
  } else if (
    action === "redeem" ||
    action === "dismiss" ||
    action === "cancel"
  ) {
    const field = action === "cancel" ? "sender" : "recipient";
    const row = await sql(
      "DELETE FROM invites WHERE id=? AND " +
        field +
        "=? AND expires>? RETURNING code",
      body.id || "",
      id,
      now,
    ).first();
    requireThat(row, 409, "This invite has expired.");
    return action === "redeem" ? row : {};
  } else {
    requireThat(me.handle, 409, "Choose your handle first.");
    const other = await sql(
      "SELECT id FROM users WHERE handle=? AND id<>?",
      cleanHandle(body.handle),
      id,
    ).first();
    const conflict = "This request is unavailable.";
    requireThat(other, 409, conflict);
    const to = other.id;
    let result;
    switch (action) {
      case "request":
        result = await sql(
          "INSERT OR IGNORE INTO contacts VALUES(?,?,'pending') RETURNING status",
          id,
          to,
        ).first();
        break;
      case "accept":
        result = await sql(
          "UPDATE contacts SET status='friend' WHERE sender=? AND recipient=? AND status='pending' RETURNING status",
          to,
          id,
        ).first();
        break;
      case "remove":
        result = await sql(
          "DELETE FROM contacts WHERE " +
            pair +
            " AND status!='blocked' RETURNING status",
          id,
          to,
          id,
          to,
        ).first();
        break;
      case "block":
        result = await sql(
          "INSERT INTO contacts VALUES(?,?,'blocked') ON CONFLICT DO UPDATE SET sender=excluded.sender,recipient=excluded.recipient,status='blocked' WHERE status!='blocked' RETURNING status",
          id,
          to,
        ).first();
        break;
      case "unblock":
        result = await sql(
          "DELETE FROM contacts WHERE sender=? AND recipient=? AND status='blocked' RETURNING status",
          id,
          to,
        ).first();
        break;
      case "invite":
        requireThat(
          typeof body.code === "string" && /^[A-Z0-9]{6}$/.test(body.code),
          400,
          "Choose an active listener code.",
        );
        result = await sql(
          "INSERT OR REPLACE INTO invites SELECT ?,?,?,?,? FROM contacts WHERE " +
            pair +
            " AND status='friend' RETURNING id",
          random(),
          id,
          to,
          body.code,
          now + 600,
          id,
          to,
          id,
          to,
        ).first();
        break;
      default:
        requireThat(false, 404, "Unknown operation.");
    }
    requireThat(result, 409, conflict);
  }
  const contacts = (
    await sql(
      `SELECT u.handle,u.name,
 CASE WHEN c.status='pending' THEN CASE WHEN c.sender=? THEN 'outgoing' ELSE 'incoming' END ELSE c.status END AS status,
 (c.status='friend' AND EXISTS(SELECT 1 FROM sessions s WHERE s.user=u.id AND s.available>? AND s.expires>?)) AS available
 FROM contacts c JOIN users u ON u.id=CASE WHEN c.sender=? THEN c.recipient ELSE c.sender END
 WHERE c.sender=? OR (c.recipient=? AND c.status!='blocked') ORDER BY u.handle`,
      id,
      now,
      now,
      id,
      id,
      id,
    ).all()
  ).results.map((r) => ({ ...r, available: !!r.available }));
  const invites = (
    await sql(
      `SELECT i.id,u.handle,u.name,(i.sender=?) AS sent FROM invites i JOIN users u ON u.id=CASE WHEN i.sender=? THEN i.recipient ELSE i.sender END WHERE (i.recipient=? OR i.sender=?) AND i.expires>?`,
      id,
      id,
      id,
      id,
      now,
    ).all()
  ).results;
  return { me, contacts, invites };
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (
      req.method === "GET" &&
      url.pathname === "/verify" &&
      env.VERIFICATION_URI
    )
      return Response.redirect(env.VERIFICATION_URI, 302);
    const origin = req.headers.get("origin");
    const headers = {
      "Cache-Control": "no-store",
      Vary: "Origin",
      "Referrer-Policy": "no-referrer",
    };
    const reply = (data, status = 200) =>
      Response.json(data, { headers, status });
    if (!origins.has(origin)) return reply({}, 403);
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
    if (req.method === "OPTIONS")
      return new Response(null, { status: 204, headers });
    if (
      req.method !== "POST" ||
      req.headers.get("content-type") !== "application/json"
    )
      return reply({}, 405);
    if (Number(req.headers.get("content-length")) > 2048) return reply({}, 413);
    try {
      const data = await req.text();
      requireThat(data.length <= 2048, 413, "Request too large.");
      const body = JSON.parse(data);
      return reply(await api(req, env, url.pathname.slice(1), body));
    } catch (e) {
      if (Number.isInteger(e?.status) && e.status >= 400 && e.status <= 599)
        return reply({ error: e.message }, e.status);
      return reply({ error: "Friends is unavailable. Try again later." }, 503);
    }
  },
};
