// The DJ's webcam in Selecta's window. One session feeds every monitor here
// and, while a webcam layer is live, the Stage page in OBS. It opens on the
// DJ's own click, keeps to the camera the DJ chose, and stops the device
// itself when it goes off.
export type CameraStatus =
  | "off"
  | "opening"
  | "on"
  | "missing"
  | "busy"
  | "blocked"
  | "unplugged"
  | "silent"
  | "covered";
/** What the DJ reads. The live picture shows none of it. */
export const words: Record<CameraStatus, string> = {
  off: "Camera off",
  opening: "Opening the camera",
  on: "Camera on",
  missing: "No camera found",
  busy: "Another program is using the camera",
  blocked: "Windows blocks the camera",
  unplugged: "Camera unplugged. It returns when you plug it in",
  silent: "No picture from the camera",
  covered: "Picture is dark. Check the lens cover",
};
type Picked = { id: string; name: string };
export type CameraState = {
  status: CameraStatus;
  /** The DJ wants it on, also while it waits for a camera. */
  wanted: boolean;
  camera: string;
  cameras: Picked[];
  /** Turn on when Selecta starts. */
  start: boolean;
  /** The picture that goes out has a webcam layer. */
  live: boolean;
};
type Track = { id: string; stop(): void };
type Click = { isTrusted: boolean } | undefined;
type Told = Pick<CameraState, "start" | "live">;
/** Everything outside this file, so the rules run without a camera. */
type Host<T extends Track> = {
  now(): number;
  request(action: string, extra?: { on: boolean }): Promise<Told>;
  upload(jpeg: Blob): Promise<unknown>;
  open(id?: string): Promise<T>;
  read(track: T, onPicture: (jpeg: Blob, light: number) => void): () => void;
  list(): Promise<Picked[]>;
  load(): string | undefined;
  save(id: string): void;
};
const RETRY = 3000,
  QUIET = 1000,
  DARK = 2000;

export class CameraSession<T extends Track> {
  state: CameraState = {
    status: "off",
    wanted: false,
    camera: "",
    cameras: [],
    start: false,
    live: false,
  };
  private host: Host<T>;
  private track?: T;
  private quit?: () => void;
  /** Changes with every open and close, so a late answer finds itself late. */
  private turn = 0;
  private last = 0;
  private lit = 0;
  private tried = 0;
  private closed = -Infinity;
  private sending = false;
  private next?: Blob;
  private viewers = new Set<(jpeg: Blob | null) => void>();
  private listeners = new Set<() => void>();

  constructor(host: Host<T>) {
    this.host = host;
    this.state.camera = host.load() ?? "";
  }

  subscribe = (update: () => void) => {
    this.listeners.add(update);
    return () => void this.listeners.delete(update);
  };
  /** Every new picture, and null when there is none. */
  watch(viewer: (jpeg: Blob | null) => void) {
    this.viewers.add(viewer);
    return () => void this.viewers.delete(viewer);
  }
  private set(change: Partial<CameraState>) {
    if (
      Object.entries(change).every(
        ([key, value]) => this.state[key as keyof CameraState] === value,
      )
    )
      return;
    this.state = { ...this.state, ...change };
    for (const update of this.listeners) update();
  }

  /** Once, when the window starts. */
  async begin() {
    const { start, live } = await this.host.request("status");
    this.set({ start, live });
    if (start && live) await this.start();
  }
  async turnOn(click: Click) {
    // A scripted click, also one an agent sends, opens nothing. Neither does
    // the second half of a double click on Turn off.
    if (!click?.isTrusted || this.track) return;
    if (this.host.now() - this.closed < 1000) return;
    await this.start();
  }
  /** A new layer is for Preview. With one in Program too, the camera would
   * go out at once, so it waits for the button that says so. */
  async added(click: Click) {
    if (!this.state.live) await this.turnOn(click);
  }
  async pick(id: string, click: Click) {
    if (!click?.isTrusted) return;
    this.release();
    this.set({ camera: id });
    this.host.save(id);
    if (this.state.wanted || !this.state.live) await this.start();
  }
  async turnOff() {
    this.release();
    this.closed = this.host.now();
    this.set({ wanted: false, status: "off" });
    await this.host.request("close");
  }
  async startsItself(on: boolean, click: Click) {
    if (!click?.isTrusted) return;
    const { start } = await this.host.request("start", { on });
    this.set({ start });
  }
  settings(click: Click) {
    if (click?.isTrusted) void this.host.request("settings");
  }
  /** False once neither Preview nor Program has a webcam layer. */
  needed(on: boolean) {
    if (!on && this.state.wanted) void this.turnOff();
  }
  live(live: boolean) {
    this.set({ live });
  }

  private async start() {
    const turn = ++this.turn;
    this.set({ wanted: true, status: "opening" });
    await this.host.request("open");
    if (turn === this.turn) await this.open(turn);
  }
  private async open(turn: number) {
    this.tried = this.host.now();
    const asked = this.state.camera || undefined;
    let track: T;
    try {
      track = await this.host.open(asked);
    } catch (e) {
      if (turn === this.turn) this.set({ status: this.why(e, asked) });
      return;
    }
    if (turn !== this.turn) return track.stop();
    this.track = track;
    this.last = this.lit = this.host.now();
    this.quit = this.host.read(track, (jpeg, light) => {
      if (this.track === track) this.picture(jpeg, light);
    });
    this.host.save(track.id);
    this.set({ camera: track.id, status: "on" });
    await this.look();
  }
  private why(e: unknown, asked?: string): CameraStatus {
    const name = e instanceof Error ? e.name : "";
    if (name === "NotAllowedError" || name === "SecurityError")
      return "blocked";
    // The DJ's own camera is away. Never fall back to another one.
    if (name === "NotFoundError" || name === "OverconstrainedError")
      return asked ? "unplugged" : "missing";
    return "busy";
  }
  private picture(jpeg: Blob, light: number) {
    const t = this.host.now();
    if (t - this.last > QUIET) this.lit = t;
    this.last = t;
    // ponytail: mean light below 3%. A very dark booth could read as covered.
    if (light > 8) this.lit = t;
    for (const viewer of this.viewers) viewer(jpeg);
    if (this.state.live) this.send(jpeg);
  }
  private send(jpeg: Blob) {
    this.next = jpeg;
    if (this.sending) return;
    this.sending = true;
    this.next = undefined;
    void this.host
      .upload(jpeg)
      .catch(() => {
        /* Off, or a busy moment. The next picture follows at once. */
      })
      .finally(() => {
        this.sending = false;
        if (this.next && this.track) this.send(this.next);
      });
  }
  /** Stops the device, which is what turns its light off. */
  private release() {
    this.turn++;
    this.quit?.();
    this.track?.stop();
    this.next = this.quit = undefined;
    if (!this.track) return;
    this.track = undefined;
    for (const viewer of this.viewers) viewer(null);
  }

  /** The device went away by itself. */
  lost(track: T) {
    if (track !== this.track) return;
    this.release();
    this.set({ status: "unplugged" });
    this.tried = this.host.now();
    void this.look();
  }
  /** A device came or went. */
  changed() {
    void this.look();
    this.again();
  }
  /** A few times a second while it is wanted. */
  tick() {
    const t = this.host.now();
    if (this.track)
      this.set({
        status:
          t - this.last > QUIET
            ? "silent"
            : t - this.lit > DARK
              ? "covered"
              : "on",
      });
    else if (t - this.tried >= RETRY) this.again();
  }
  private again() {
    if (["busy", "missing", "unplugged"].includes(this.state.status))
      void this.open(++this.turn);
  }
  async look() {
    const cameras = await this.host.list();
    if (JSON.stringify(cameras) !== JSON.stringify(this.state.cameras))
      this.set({ cameras });
  }
}
