import { send, type Role, type Room } from "./api";
import { VoicePeer } from "./voice-peer";
import {
  acceptableSignal,
  voiceContext,
  voiceRoster,
  type Signal,
} from "./voice-policy";

type Inbox = {
  room: number;
  me: Role;
  peers: Role[];
  signals: [Role, unknown][];
};
const voice = (params: Record<string, unknown>) =>
  send<Inbox>("sharing", { action: "voice", ...params });
const token = () => crypto.randomUUID().replaceAll("-", "");
const timeout = 7000;
export class VoiceCall {
  readonly peers = new Map<Role, VoicePeer>();
  readonly session = token();
  private room?: number;
  private ctx = new AudioContext();
  private output = new Audio();
  private monitor = this.ctx.createGain();
  private bus = this.ctx.createMediaStreamDestination();
  private tick = 0;
  private lastHello = new Map<Role, number>();
  private watchdog = 0;
  private live = true;
  private current: Set<Role>;
  private context: string;
  private me: Role;
  private requesting = false;
  private track?: MediaStreamTrack;
  private meter?: AnalyserNode;
  private inputNode?: MediaStreamAudioSourceNode;
  private samples = new Float32Array(256);
  muted = false;
  open = false;
  talking = false;
  ready = false;
  message = "";
  get micReady() {
    return !!this.track;
  }
  get requestingMic() {
    return this.requesting;
  }
  constructor(
    room: Room,
    private refresh: () => void,
    private finish: (reason: string) => void,
    private iceServers: RTCIceServer[] = [],
  ) {
    this.context = voiceContext(room);
    this.current = new Set(voiceRoster(room)?.map((p) => p.role));
    this.me = room.role;
    this.monitor.gain.value = 0.8;
    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.ratio.value = 16;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.1;
    this.monitor.connect(limiter).connect(this.bus);
  }
  async start(outputId: string) {
    window.addEventListener("blur", this.release);
    window.addEventListener("pagehide", this.lost);
    document.addEventListener("visibilitychange", this.visibility);
    navigator.mediaDevices.addEventListener("devicechange", this.lost);
    this.output.onerror = this.lost;
    try {
      const resume = this.ctx.resume();
      this.output.srcObject = this.bus.stream;
      if (outputId) await this.output.setSinkId(outputId);
      if (!this.live) return;
      if (outputId && this.output.sinkId !== outputId) throw Error();
      await Promise.all([resume, this.output.play()]);
      if (!this.live) return;
      this.ready = true;
      this.refresh();
      this.watchdog = window.setTimeout(this.expired, timeout);
      void this.poll();
    } catch {
      this.stop("Check your headphone output and join again.");
    }
  }
  private visibility = () => {
    if (document.hidden) this.release();
  };
  private lost = () =>
    this.stop("Audio devices changed. Check headphones before rejoining.");
  private expired = () => this.stop("Voice lost the room connection.");
  sync(room?: Room) {
    const people = voiceRoster(room);
    if (!room || !people || voiceContext(room) !== this.context) {
      this.stop("Room changed. Rejoin voice when ready.");
      return;
    }
    this.current = new Set(people.map((p) => p.role));
    for (const id of this.peers.keys())
      if (!this.current.has(id)) this.remove(id);
  }
  private remove(id: Role) {
    this.peers.get(id)?.close();
    this.peers.delete(id);
    this.lastHello.delete(id);
    this.refresh();
  }
  private post(to: Role, signal: Signal) {
    if (!this.room || !this.current.has(to)) return;
    void voice({ room: this.room, to, signal }).catch(() => {
      if (this.live) this.stop("Voice connection changed. Join again.");
    });
  }
  private hello(to: Role, target?: string) {
    this.post(to, { kind: "hello", session: this.session, target });
    if (!target) this.lastHello.set(to, performance.now());
  }
  private async poll() {
    if (!this.live) return;
    try {
      const inbox = await voice({ room: this.room });
      if (!this.live) return;
      if (
        inbox.me !== this.me ||
        (this.room !== undefined && this.room !== inbox.room)
      )
        return this.expired();
      this.room = inbox.room;
      clearTimeout(this.watchdog);
      this.watchdog = window.setTimeout(this.expired, timeout);
      const now = performance.now();
      for (const [id, p] of this.peers)
        if (!inbox.peers.includes(id) || now - p.lastHello > timeout)
          this.remove(id);
      for (const id of inbox.peers)
        if (
          this.current.has(id) &&
          now - (this.lastHello.get(id) ?? -Infinity) > 2000
        )
          this.hello(id);
      for (const [id, s] of inbox.signals) {
        if (
          !this.current.has(id) ||
          !inbox.peers.includes(id) ||
          !acceptableSignal(s, this.session)
        )
          continue;
        const old = this.peers.get(id);
        if (s.kind === "hello") {
          // Ignore old queued presence until the other DJ acknowledges
          // this particular call. Never publish ICE to a stale invitation.
          if (!s.target) {
            this.hello(id, s.session);
            continue;
          }
          if (old?.session === s.session) {
            old.lastHello = now;
            continue;
          }
          if (old) this.remove(id);
          this.hello(id, s.session);
          const peer = new VoicePeer(
            s.session,
            this.me < id,
            this.ctx,
            this.monitor,
            (kind, sdp) => {
              if (this.live && this.peers.get(id) === peer)
                this.post(id, {
                  kind,
                  sdp,
                  session: this.session,
                  target: s.session,
                });
            },
            this.refresh,
            this.iceServers,
          );
          this.peers.set(id, peer);
          if (this.track)
            void peer.input(this.track).catch(() => this.micError());
          void peer.start().catch(() => this.failPeer(id, peer));
          this.refresh();
        } else if (old && old.session === s.session) {
          if (s.kind === "bye") this.remove(id);
          else if (s.sdp)
            void old.accept(s.kind, s.sdp).catch(() => this.failPeer(id, old));
        }
      }
      this.tick = window.setTimeout(() => void this.poll(), 450);
    } catch {
      this.expired();
    }
  }
  private failPeer(id: Role, p: VoicePeer) {
    if (!this.live || this.peers.get(id) !== p) return;
    this.message = "Couldn’t connect to a DJ. Leave voice and try again.";
    this.remove(id);
  }
  mute() {
    this.muted = !this.muted;
    this.monitor.gain.setTargetAtTime(
      this.muted ? 0 : 0.8,
      this.ctx.currentTime,
      0.012,
    );
    this.refresh();
  }
  micLevel() {
    if (!this.meter) return 0;
    this.meter.getFloatTimeDomainData(this.samples);
    let peak = 0;
    for (const x of this.samples) peak = Math.max(peak, Math.abs(x));
    return peak;
  }
  private micError() {
    if (!this.live) return;
    this.disableMic();
    this.message = "Microphone unavailable. You can still listen.";
    this.refresh();
  }
  async enableMic(deviceId: string) {
    if (!this.live || this.requesting || this.track) return;
    this.requesting = true;
    this.message = "";
    this.refresh();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          echoCancellation: true,
          noiseSuppression: true,
          channelCount: 1,
        },
      });
      const track = stream.getAudioTracks()[0];
      track.enabled = false;
      if (!this.live) {
        track.stop();
        return;
      }
      if (/loopback|stereo mix|what u hear|wave out mix/i.test(track.label)) {
        track.stop();
        this.message = "Choose a microphone instead of desktop audio.";
        return;
      }
      this.track = track;
      track.onended = () => this.micError();
      this.inputNode = this.ctx.createMediaStreamSource(stream);
      this.meter = this.ctx.createAnalyser();
      this.meter.fftSize = this.samples.length;
      this.inputNode.connect(this.meter);
      await Promise.all([...this.peers.values()].map((p) => p.input(track)));
    } catch {
      this.micError();
    } finally {
      this.requesting = false;
      this.refresh();
    }
  }
  disableMic() {
    this.release();
    this.track?.stop();
    this.track = undefined;
    this.inputNode?.disconnect();
    this.inputNode = undefined;
    this.meter = undefined;
    for (const p of this.peers.values()) void p.input(null).catch(() => {});
    this.refresh();
  }
  talk(open = false) {
    if (!this.live || !this.track || document.hidden) return;
    this.track.enabled = true;
    this.talking = true;
    this.open = open;
    this.refresh();
  }
  release = () => {
    if (this.track) this.track.enabled = false;
    this.talking = false;
    this.open = false;
    this.refresh();
  };
  stop(reason = "") {
    if (!this.live) return;
    this.live = false;
    clearTimeout(this.tick);
    clearTimeout(this.watchdog);
    window.removeEventListener("blur", this.release);
    window.removeEventListener("pagehide", this.lost);
    document.removeEventListener("visibilitychange", this.visibility);
    navigator.mediaDevices.removeEventListener("devicechange", this.lost);
    for (const [id, p] of this.peers) {
      this.post(id, { kind: "bye", session: this.session, target: p.session });
      p.close();
    }
    this.peers.clear();
    this.disableMic();
    this.output.onerror = null;
    this.output.pause();
    this.output.srcObject = null;
    for (const track of this.bus.stream.getTracks()) track.stop();
    void this.ctx.close().catch(() => {});
    this.finish(reason);
  }
}
