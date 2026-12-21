// Only Vault metadata travels through this route. Storage receives encrypted files directly.
export default {
  async fetch(request, env) {
    const { origin, pathname, search } = new URL(request.url);
    if (!pathname.startsWith("/api/vault/")) return env.ASSETS.fetch(request);
    const headers = {
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
      "X-Content-Type-Options": "nosniff",
    };
    const refuse = (status) => new Response("{}", { status, headers });
    if (!/^\/api\/vault\/(list|upload|download)$/.test(pathname) || search)
      return refuse(404);
    if (
      request.method !== "POST" ||
      request.headers.get("origin") !== origin ||
      request.headers.get("content-type") !== "application/json"
    )
      return refuse(403);
    const authorization = request.headers.get("authorization");
    if (!/^Bearer [^\s]+$/.test(authorization ?? "")) return refuse(401);
    const length = Number(request.headers.get("content-length"));
    if (!length || length > 524288) return refuse(413);
    try {
      const result = await fetch(
        "https://upbeat-cormorant-912.convex.site" + pathname,
        {
          method: "POST",
          headers: { authorization, "content-type": "application/json" },
          body: request.body,
          redirect: "error",
        },
      );
      if (!result.ok) return refuse(result.status);
      return new Response(result.body, { headers });
    } catch {
      return refuse(502);
    }
  },
};
