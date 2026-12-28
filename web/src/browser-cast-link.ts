// The browser can choose a profile but never receives a publishing URL or key.
export const helperPage = "http://127.0.0.1:39783/";
const publish = "ws://127.0.0.1:39783/publish";
const chunk = 1024 * 1024;
const lost = "Selecta Publisher disconnected. Pair again.";

export type Destination = {
  name: string;
  service: "VRCDN" | "Twitch" | "Custom";
};
export type ServerEvent =
  | { type: "paired"; profiles: Destination[] }
  | { type: "ready" | "live" | "stopped" }
  | { type: "failure"; message: string };

function destinations(value: unknown): Destination[] {
  if (!Array.isArray(value) || !value.length || value.length > 16)
    throw Error();
  const seen = new Set<string>();
  return value.map(({ name, service }) => {
    if (
      typeof name !== "string" ||
      !name ||
      name.trim() !== name ||
      name.length > 64 ||
      /:\/\/|\p{Cc}/u.test(name) ||
      seen.has(name) ||
      !["VRCDN", "Twitch", "Custom"].includes(service)
    )
      throw Error();
    seen.add(name);
    return { name, service };
  });
}

export function pairingCode(input: string) {
  const code = input.replace(/[\s-]/g, "").toUpperCase();
  if (!/^[A-Z0-9]{12}$/.test(code))
    throw Error("Enter the 12-character code from Selecta Publisher.");
  return code;
}

export class CastLink {
  private socket: WebSocket;
  private notify: (event: ServerEvent) => void;
  private heartbeat?: ReturnType<typeof setInterval>;
  private pending = false;
  private closed = false;

  constructor(
    create: (url: string) => WebSocket,
    code: string,
    notify: (event: ServerEvent) => void,
  ) {
    this.notify = notify;
    const socket = (this.socket = create(publish));
    socket.onopen = () => {
      socket.onopen = null;
      this.send({ type: "pair", code });
      code = "";
    };
    socket.onclose = socket.onerror = () =>
      this.fail(
        this.heartbeat === undefined
          ? "Could not connect to Selecta Publisher. Check that it’s running and allow local network access if prompted."
          : lost,
      );
    socket.onmessage = ({ data }) => {
      if (this.closed) return;
      try {
        if (typeof data !== "string" || data.length > 32_768) throw Error();
        const event = JSON.parse(data);
        switch (event.type) {
          case "paired": {
            if (this.heartbeat !== undefined || socket.onopen) throw Error();
            const profiles = destinations(event.profiles);
            this.heartbeat = setInterval(() => {
              if (this.pending) this.fail(lost);
              else {
                this.pending = true;
                this.send({ type: "ping" });
              }
            }, 10_000);
            this.notify({ type: "paired", profiles });
            return;
          }
          case "pong":
            this.pending = false;
            return;
          case "ready":
          case "live":
          case "stopped":
            this.notify({ type: event.type });
            return;
          case "error":
            // The helper owns diagnostics. Never echo server text that might
            // include a destination URL or the pairing code.
            this.fail(
              this.heartbeat === undefined
                ? "Pairing failed. Open Selecta Publisher for a new code."
                : "Check the destination in Selecta Publisher and pair again.",
            );
            return;
        }
      } catch {
        /* invalid reply */
      }
      this.fail("Unexpected reply from Selecta Publisher. Pair again.");
    };
  }

  get queued() {
    return this.socket.bufferedAmount;
  }

  send(
    message:
      | { type: "pair"; code: string }
      | { type: "start"; profile: string }
      | { type: "stop" | "ping" },
  ) {
    if (this.closed) return;
    try {
      if (this.socket.readyState !== 1) throw Error();
      this.socket.send(JSON.stringify(message));
    } catch {
      this.fail(lost);
    }
  }

  write(bytes: Uint8Array) {
    if (this.closed) return;
    // Dropping a partial FLV tag would corrupt every later frame. Stop instead.
    if (this.queued + bytes.byteLength > 2 * chunk) {
      this.fail(
        "Selecta Publisher fell behind. Lower the video bitrate and pair again.",
      );
      return;
    }
    try {
      if (this.socket.readyState !== 1) throw Error();
      for (let offset = 0; offset < bytes.length; offset += chunk)
        this.socket.send(
          bytes.subarray(offset, offset + chunk) as Uint8Array<ArrayBuffer>,
        );
    } catch {
      this.fail(lost);
    }
  }

  private fail(message: string) {
    if (this.closed) return;
    this.close();
    this.notify({ type: "failure", message });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    const socket = this.socket;
    socket.onmessage = socket.onopen = socket.onclose = socket.onerror = null;
    socket.close();
  }
}
