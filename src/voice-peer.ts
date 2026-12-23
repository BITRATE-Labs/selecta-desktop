// Calls use only an audio transceiver. No master, cue, recording or desktop
// capture node is connected to a sender. Send complete descriptions once,
// keeping ICE chatter off the ordered room socket.
export class VoicePeer {
  private pc: RTCPeerConnection;
  private sender?: RTCRtpSender;
  private source?: MediaStreamAudioSourceNode;
  // Chromium starts pulling remote WebRTC packets only when a media element
  // consumes the stream. Keep that element silent. Only the monitor is audible.
  private playout = new Audio();
  private channel: GainNode;
  private analyser: AnalyserNode;
  private samples = new Float32Array(256);
  private mic: MediaStreamTrack | null = null;
  private closed = false;
  private negotiated = false;
  private transceiver?: RTCRtpTransceiver;
  lastHello = performance.now();
  volume = 0.8;
  muted = false;
  get state() {
    return this.pc.connectionState;
  }
  constructor(
    readonly session: string,
    private caller: boolean,
    ctx: AudioContext,
    monitor: AudioNode,
    private signal: (kind: "offer" | "answer", sdp: string) => void,
    refresh: () => void,
    iceServers: RTCIceServer[],
  ) {
    this.pc = new RTCPeerConnection({ iceServers });
    this.channel = ctx.createGain();
    this.channel.gain.value = this.volume;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = this.samples.length;
    this.channel.connect(this.analyser).connect(monitor);
    this.pc.ontrack = (e) => {
      if (this.closed || e.track.kind !== "audio") return;
      this.source?.disconnect();
      const stream = new MediaStream([e.track]);
      this.playout.muted = true;
      this.playout.srcObject = stream;
      void this.playout.play().catch(() => {});
      this.source = ctx.createMediaStreamSource(stream);
      this.source.connect(this.channel);
    };
    this.pc.onconnectionstatechange = refresh;
    this.pc.onicegatheringstatechange = () => {
      if (this.pc.iceGatheringState === "complete") this.publish();
    };
  }
  private publish() {
    const desc = this.pc.localDescription;
    if (!desc || this.closed || this.negotiated) return;
    this.negotiated = true;
    this.signal(this.caller ? "offer" : "answer", desc.sdp);
  }
  private async describe() {
    if (!this.transceiver || this.closed) return;
    this.transceiver.direction = "sendrecv";
    this.sender = this.transceiver.sender;
    await this.sender.replaceTrack(this.mic);
    if (this.closed) return;
    await this.pc.setLocalDescription();
    if (this.pc.iceGatheringState === "complete") this.publish();
  }
  async start() {
    if (!this.caller || this.closed || this.transceiver) return;
    this.transceiver = this.pc.addTransceiver("audio");
    await this.describe();
  }
  async accept(kind: "offer" | "answer", sdp: string) {
    if (
      this.closed ||
      this.pc.remoteDescription ||
      this.caller !== (kind === "answer")
    )
      return;
    await this.pc.setRemoteDescription({ type: kind, sdp });
    if (!this.caller && !this.closed) {
      this.transceiver = this.pc.getTransceivers()[0];
      await this.describe();
    }
  }
  async input(mic: MediaStreamTrack | null) {
    this.mic = mic;
    await this.sender?.replaceTrack(mic);
  }
  setLevel(volume: number, muted: boolean) {
    this.volume = volume;
    this.muted = muted;
    this.channel.gain.setTargetAtTime(
      muted ? 0 : volume,
      this.channel.context.currentTime,
      0.012,
    );
  }
  level() {
    this.analyser.getFloatTimeDomainData(this.samples);
    let peak = 0;
    for (const x of this.samples) peak = Math.max(peak, Math.abs(x));
    return peak;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.pc.onconnectionstatechange = null;
    this.pc.onicegatheringstatechange = null;
    this.pc.ontrack = null;
    this.pc.close();
    this.playout.pause();
    this.playout.srcObject = null;
    this.source?.disconnect();
    this.channel.disconnect();
    this.analyser.disconnect();
  }
}
