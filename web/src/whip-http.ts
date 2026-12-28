import { whipOrigin } from "./whip-origin.ts";

// Only errors authored here can cross the UI boundary. Browser errors can
// contain the complete URL, SDP or server response.
export class WhipError extends Error {}

export type WhipRequest = (url: string, init: RequestInit) => Promise<Response>;
export type ReleaseSession = () => Promise<void>;

export function destination(value?: string): URL | undefined {
  try {
    if (value && whipOrigin(value)) return new URL(value);
  } catch {
    // Configuration errors must never reveal the configured URL.
  }
}

export function validateToken(token?: string) {
  if (token === undefined || token === "") return;
  if (
    typeof token !== "string" ||
    token.length > 4096 ||
    !/^[A-Za-z0-9._~+/-]+=*$/.test(token)
  )
    throw new WhipError(
      "Enter the access token alone, without a Bearer prefix or spaces.",
    );
}

function sessionUrl(
  endpoint: URL,
  value: string | null,
  token?: string,
): string {
  try {
    if (value && !/[?#\\\s]/.test(value)) {
      const url = new URL(value, endpoint);
      if (
        url.protocol === "https:" &&
        url.origin === endpoint.origin &&
        !url.username &&
        !url.password &&
        url.href !== endpoint.href &&
        (!token || !decodeURIComponent(url.pathname).includes(token))
      )
        return url.href;
    }
  } catch {
    // An unsafe or unreadable Location cannot receive the user's token.
  }
  throw new WhipError(
    "WHIP did not provide a safe session URL. Check the destination and CORS Location header.",
  );
}

const policy: RequestInit = {
  mode: "cors",
  credentials: "omit",
  cache: "no-store",
  redirect: "error",
  referrerPolicy: "no-referrer",
};

async function removeSession(
  request: WhipRequest,
  url: string,
  headers: Record<string, string>,
) {
  const cancel = new AbortController();
  const timeout = setTimeout(() => cancel.abort(), 4000);
  const expired = new Promise<undefined>((resolve) => {
    cancel.signal.addEventListener("abort", () => resolve(undefined), {
      once: true,
    });
  });
  try {
    const pending = request(url, {
      ...policy,
      method: "DELETE",
      headers,
      keepalive: true,
      signal: cancel.signal,
    });
    const response = await Promise.race([pending, expired]);
    if (response?.ok && !response.redirected) return;
  } catch {
    // Local media and the peer have already stopped.
  } finally {
    clearTimeout(timeout);
  }
  throw new WhipError(
    "Stopped sending. The WHIP destination did not confirm the session closed.",
  );
}

// Only one audio and one video section are expected. Bound the decoded
// response even when an intermediary sends no Content-Length.
async function readAnswer(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new WhipError("WHIP did not return an SDP answer.");
  const decoder = new TextDecoder();
  let bytes = 0;
  let answer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 256 * 1024) {
        void reader.cancel().catch(() => {});
        throw new WhipError("The WHIP SDP answer was too large.");
      }
      answer += decoder.decode(value, { stream: true });
    }
    answer += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  if (!/^v=0\r?\n/.test(answer))
    throw new WhipError("WHIP returned an invalid SDP answer.");
  return answer;
}

export async function postOffer(
  request: WhipRequest,
  endpoint: URL,
  token: string | undefined,
  sdp: string,
  signal: AbortSignal,
  remember: (release: ReleaseSession) => void,
): Promise<string> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = "Bearer " + token;
  let response: Response;
  try {
    response = await request(endpoint.href, {
      ...policy,
      method: "POST",
      signal,
      body: sdp,
      headers: {
        ...headers,
        "Content-Type": "application/sdp",
        Accept: "application/sdp",
      },
    });
  } catch {
    throw new WhipError(
      "Could not reach WHIP. Check the direct HTTPS destination and its CORS settings.",
    );
  }
  if (response.redirected || response.status !== 201) {
    if (response.status === 401 || response.status === 403)
      throw new WhipError("WHIP denied access. Check the access token.");
    throw new WhipError(
      "WHIP rejected the stream. Check the destination and supported formats.",
    );
  }

  // A 201 creates a resource even if the answer is unreadable or rejected.
  const url = sessionUrl(endpoint, response.headers.get("Location"), token);
  remember(() => removeSession(request, url, headers));
  signal.throwIfAborted();
  const type = response.headers
    .get("Content-Type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "application/sdp")
    throw new WhipError("WHIP did not return an SDP answer.");
  return readAnswer(response);
}
