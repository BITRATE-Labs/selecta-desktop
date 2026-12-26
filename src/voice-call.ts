// One voice call: who is in it, and the direct links to them. The room only
// carries the short messages that set a link up.
import { send, type Role, type Room } from "./api";
import type { VoiceAudio } from "./voice-audio";
import { VoicePeer } from "./voice-peer";
import {
  acceptableSignal,
  CAPS,
  retryIn,
  signalFor,
  voiceGone,
  voiceOver,
  voiceRoster,
  type Signal,
} from "./voice-policy";

export type Inbox = {
  room: number;
  me: Role;
  peers: Role[];
  signals: [Role, unknown][];
};
export const voiceMail = (params: Record<string, unknown>) =>
  send<Inbox>("sharing", { action: "voice", ...params });
const token = () => crypto.randomUUID().replaceAll("-", "");
/** Selecta says hello every 2 s. This long without one is an absence. */
export const absent = 7000;
/** A call survives this much lost room, and no more. */
const patience = 30000;

export type Link = {
  session: string;
  peer?: VoicePeer;
  hello: number;
  caps: number;
  muted: boolean;
  deaf: boolean;
  /** Connected at least once since the last failure. */
  met: boolean;
  tries: number;
  /** Until then this person's hellos are left alone. */
  wait: number;
  down: number;
};
export type LinkState = "in" | "connecting" | "failed";

export class VoiceCall {
  readonly links = new Map<Role, Link>();
  readonly session = token();
  state: "starting" | "in" | "reconnecting" = "starting";
  private room?: number;
  private live = true;
  private current: Set<Role>;
  private me: Role;
  private greeted = new Map<Role, number>();
  private tick = 0;
  private lost = 0;
  private flags = { muted: false, deaf: false };

  constructor(
    room: Room,
    readonly audio: VoiceAudio,
    private on: {
      refresh: () => void;
      finish: (reason: string) => void;
      /** Someone is in the call, or has left it. */
      met: (id: Role, here: boolean) => void;
      level: (id: Role) => { volume: number; muted: boolean };
      reconnecting: () => void;
    },
    private iceServers: RTCIceServer[] = [],
  ) {
    this.me = room.role;
    this.current = new Set(voiceRoster(room)?.map((p) => p.role));
  }
  start() {
    this.state = "in";
    this.on.refresh();
    void this.poll();
  }
  sync(room?: Room) {
    if (!this.live) return;
    if (!room || voiceOver(room)) {
      this.stop(room?.group?.ended ? "The room ended." : "");
      return;
    }
    for (const id of [...this.links.keys()])
      if (voiceGone(room, id)) this.remove(id);
    // While the room is away its list is old. The poll decides then.
    if (room.online)
      this.current = new Set(voiceRoster(room)?.map((p) => p.role));
  }
  stateOf(id: Role): LinkState | undefined {
    const link = this.links.get(id);
    if (!link) return;
    if (link.wait === Infinity) return "failed";
    return link.peer?.state === "connected" ? "in" : "connecting";
  }

  private post(to: Role, signal: Signal) {
    if (!this.room || !this.current.has(to)) return;
    const body = signalFor(this.links.get(to)?.caps ?? 0, signal);
    // The next poll finds out why. A lost offer is dialled again.
    void voiceMail({ room: this.room, to, signal: body }).catch(() => {});
  }
  private hello(to: Role, target?: string, again?: boolean) {
    this.post(to, {
      kind: "hello",
      session: this.session,
      target,
      caps: CAPS,
      ...this.flags,
      again,
    });
  }
  /** Tell friends whose app can show it. */
  setFlags(muted: boolean, deaf: boolean) {
    if (muted === this.flags.muted && deaf === this.flags.deaf) return;
    this.flags = { muted, deaf };
    for (const [id, link] of this.links)
      if (link.caps >= CAPS && link.peer) this.hello(id, link.session);
  }

  private drop(link: Link) {
    link.peer?.close();
    link.peer = undefined;
    link.down = 0;
  }
  private remove(id: Role) {
    const link = this.links.get(id);
    if (!link) return;
    this.drop(link);
    this.links.delete(id);
    this.greeted.delete(id);
    if (link.met) this.on.met(id, false);
    this.on.refresh();
  }
  private fail(id: Role, link: Link, tell = true) {
    if (!this.live || this.links.get(id) !== link || !link.peer) return;
    if (tell)
      this.post(id, {
        kind: "bye",
        session: this.session,
        target: link.session,
        again: true,
      });
    this.drop(link);
    link.tries++;
    const seconds = retryIn(link.tries);
    link.wait =
      seconds === undefined ? Infinity : performance.now() + seconds * 1000;
    this.on.refresh();
  }
  retry(id: Role) {
    const link = this.links.get(id);
    if (!link || link.peer) return;
    link.wait = link.tries = 0;
    this.hello(id, undefined, true);
    this.on.refresh();
  }

  private async poll() {
    if (!this.live) return;
    try {
      const inbox = await voiceMail({});
      if (!this.live) return;
      // A new number is another room, with other people in it.
      if (this.room !== undefined && this.room !== inbox.room)
        return this.stop("You are in another room now.");
      this.room = inbox.room;
      if (inbox.me !== this.me) {
        this.me = inbox.me;
        for (const id of [...this.links.keys()]) this.remove(id);
      }
      this.lost = 0;
      if (this.state !== "in") {
        this.state = "in";
        this.on.refresh();
      }
      const now = performance.now();
      this.age(now);
      for (const id of inbox.peers) {
        const link = this.links.get(id);
        if (
          this.current.has(id) &&
          !(link && now < link.wait) &&
          now - (this.greeted.get(id) ?? -Infinity) > 2000
        ) {
          this.greeted.set(id, now);
          this.hello(id);
        }
      }
      for (const [id, s] of inbox.signals)
        if (
          this.current.has(id) &&
          inbox.peers.includes(id) &&
          acceptableSignal(s, this.session)
        )
          this.receive(id, s, now);
    } catch {
      const now = performance.now();
      this.lost ||= now;
      if (this.state !== "reconnecting") {
        this.state = "reconnecting";
        this.on.reconnecting();
        this.on.refresh();
      }
      if (now - this.lost > patience)
        return this.stop("Voice chat lost the room. Join again.");
    }
    this.tick = window.setTimeout(() => void this.poll(), 450);
  }
  /** Give up on silence, and dial again where a link never came up. */
  private age(now: number) {
    for (const [id, link] of [...this.links]) {
      // Someone waiting to be tried again is quiet on purpose, and one who
      // could not be reached stays listed with a Retry until they leave.
      const quiet = now - Math.max(link.hello, link.wait);
      if (quiet > (link.peer?.state === "connected" ? patience : absent)) {
        this.remove(id);
        continue;
      }
      const { peer } = link;
      if (!peer) continue;
      // The caller gives up first, so both never hang up on each other.
      if (peer.state === "connected") link.down = 0;
      else if (link.down) {
        if (now - link.down > 5000) this.fail(id, link);
      } else if (now - peer.born > (this.me < id ? 15000 : 25000))
        this.fail(id, link);
    }
  }
  private receive(id: Role, s: Signal, now: number) {
    let link = this.links.get(id);
    if (s.kind !== "hello") {
      const peer = link?.peer;
      if (!link || link.session !== s.session) return;
      if (s.kind === "bye") {
        if (s.again) this.fail(id, link, false);
        else this.remove(id);
      } else if (peer && s.sdp) {
        const target = link;
        void peer.accept(s.kind, s.sdp).catch(() => {
          if (target.peer === peer) this.fail(id, target);
        });
      }
      return;
    }
    if (link && link.session !== s.session) {
      this.remove(id);
      link = undefined;
    }
    if (!link) {
      link = {
        session: s.session,
        hello: now,
        caps: 0,
        muted: false,
        deaf: false,
        met: false,
        tries: 0,
        wait: 0,
        down: 0,
      };
      this.links.set(id, link);
      this.on.refresh();
    }
    link.hello = now;
    if (typeof s.caps === "number") link.caps = s.caps;
    const { muted, deaf } = link;
    if (s.target) {
      link.muted = s.muted === true;
      link.deaf = s.deaf === true;
      if (muted !== link.muted || deaf !== link.deaf) this.on.refresh();
    }
    if (s.again) link.wait = link.tries = 0;
    // Answering now would restart the handshake that just failed.
    if (now < link.wait) return;
    // Ignore old queued presence until the other DJ acknowledges this
    // particular call. Never publish ICE to a stale invitation.
    if (!s.target) return this.hello(id, s.session);
    if (link.peer) return;
    this.hello(id, s.session);
    this.dial(id, link);
  }
  private dial(id: Role, link: Link) {
    const peer: VoicePeer = new VoicePeer(
      link.session,
      this.me < id,
      this.audio.ctx,
      this.audio.monitor,
      (kind, sdp) => {
        if (this.live && link.peer === peer)
          this.post(id, {
            kind,
            sdp,
            session: this.session,
            target: link.session,
          });
      },
      () => {
        if (!this.live || link.peer !== peer) return;
        if (peer.state === "connected") {
          link.tries = link.down = 0;
          if (!link.met) {
            link.met = true;
            this.on.met(id, true);
          }
        } else if (peer.state === "failed") return this.fail(id, link);
        else if (peer.state === "disconnected") link.down = performance.now();
        this.on.refresh();
      },
      this.iceServers,
    );
    link.peer = peer;
    this.setLevel(id);
    const wrong = () => {
      if (link.peer === peer) this.fail(id, link);
    };
    peer.input(this.audio.track).catch(wrong);
    peer.start().catch(wrong);
    this.on.refresh();
  }
  setLevel(id: Role) {
    const { volume, muted } = this.on.level(id);
    this.links.get(id)?.peer?.setLevel(volume, muted);
  }
  /** After a microphone opened or closed. */
  useMic() {
    for (const link of this.links.values())
      void link.peer?.input(this.audio.track).catch(() => {});
  }
  stop(reason = "") {
    if (!this.live) return;
    clearTimeout(this.tick);
    for (const [id, link] of this.links) {
      this.post(id, {
        kind: "bye",
        session: this.session,
        target: link.session,
      });
      this.drop(link);
    }
    this.live = false;
    this.links.clear();
    this.on.finish(reason);
  }
}
