// The sound side of voice chat: one microphone through the gate, everyone
// else to one headphone output. Nothing here reaches the decks. Selecta's mix,
// recordings and OBS feed are made outside this page and never hear it.
import gateUrl from "./voice-gate-worklet.ts?worker&url";
import type { GateMessage } from "./voice-gate-worklet";
import type { Allow, GateReport, GateSettings } from "./voice-gate";
import { findDevice, type Device } from "./voice-settings";

export const canPickOutput = () => "setSinkId" in HTMLMediaElement.prototype;
export async function voiceDevices(kind: MediaDeviceKind): Promise<Device[]> {
  const list = await navigator.mediaDevices.enumerateDevices();
  // "Default" and "Communications" move by themselves when a plug is pulled.
  return list
    .filter(
      (d) =>
        d.kind === kind &&
        d.deviceId &&
        d.deviceId !== "default" &&
        d.deviceId !== "communications",
    )
    .map((d) => ({ id: d.deviceId, label: d.label }));
}
/** Which microphone this is. "Default" is another name for one of them. */
async function named(raw: MediaStreamTrack, asked?: Device): Promise<Device> {
  const { deviceId = asked?.id ?? "", groupId } = raw.getSettings();
  const list = (await navigator.mediaDevices.enumerateDevices()).filter(
    (d) =>
      d.kind === "audioinput" && !/^(default|communications)$/.test(d.deviceId),
  );
  const real =
    list.find((d) => d.deviceId === deviceId) ??
    list.find((d) => d.groupId === groupId) ??
    list.find((d) => d.label && raw.label.endsWith(d.label));
  return real
    ? { id: real.deviceId, label: real.label }
    : { id: deviceId, label: raw.label };
}
const silent: GateReport = {
  level: -100,
  threshold: -50,
  open: false,
  loud: false,
};

export class VoiceAudio {
  readonly ctx = new AudioContext();
  /** Everyone's voice, after their own volume. */
  readonly monitor = this.ctx.createGain();
  report = silent;
  /** Headphones that went away. Silent until they return. */
  outputLost = false;
  /** The crowd hears the chosen output, so no voice plays there. */
  barred = false;
  mic?: Device;
  micMessage = "";
  opening = false;
  private bus = this.ctx.createMediaStreamDestination();
  private send = this.ctx.createMediaStreamDestination();
  private element?: HTMLAudioElement;
  private pinned?: Device;
  private swaps = 0;
  private raw?: MediaStreamTrack;
  private source?: MediaStreamAudioSourceNode;
  private gate?: AudioWorkletNode;
  private worklet?: Promise<void>;
  private echo?: DelayNode;
  private volume = 0.8;
  private deaf = false;
  private muted = false;
  private closed = false;
  /** Answers every report from the gate. No answer means silence. */
  allow: () => Allow = () => "off";
  changed = () => {};
  /** A device came or went. `lost` when it was one in use. */
  moved: (lost: boolean) => void = () => {};

  constructor(private settings: GateSettings) {
    // Several loud friends must not hurt.
    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.ratio.value = 16;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.1;
    this.monitor.gain.value = this.volume;
    this.monitor.connect(limiter).connect(this.bus);
    navigator.mediaDevices.addEventListener("devicechange", this.devices);
  }
  /** What friends receive, or null with no microphone. */
  get track() {
    return this.raw ? this.send.stream.getAudioTracks()[0] : null;
  }
  get testing() {
    return !!this.echo;
  }

  async setOutput(device?: Device) {
    const turn = ++this.swaps;
    if (this.barred) {
      this.pinned = device;
      this.outputLost = false;
      return this.changed();
    }
    const next = new Audio();
    next.srcObject = this.bus.stream;
    if (device && canPickOutput()) {
      await next.setSinkId(device.id);
      if (next.sinkId !== device.id) throw Error("Wrong output");
    }
    await Promise.all([this.ctx.resume(), next.play()]);
    if (turn !== this.swaps || this.closed) {
      next.pause();
      next.srcObject = null;
      return;
    }
    this.dropOutput();
    this.element = next;
    next.onerror = () => this.loseOutput();
    this.pinned = device;
    this.outputLost = false;
    this.changed();
  }
  /** Silent at once. After `false`, `setOutput` plays again. */
  bar(on: boolean) {
    if (on === this.barred) return;
    this.barred = on;
    if (on) {
      this.swaps++;
      this.dropOutput();
    }
    this.changed();
  }
  private dropOutput() {
    if (!this.element) return;
    this.element.onerror = null;
    this.element.pause();
    this.element.srcObject = null;
    this.element = undefined;
  }
  private loseOutput() {
    this.dropOutput();
    this.outputLost = true;
    this.moved(true);
    this.changed();
  }
  private devices = async () => {
    // Silence first: the browser may already have moved the sound to the
    // speakers the crowd hears.
    if (this.element && this.pinned) this.element.muted = true;
    this.moved(false);
    try {
      if (!this.pinned) return;
      const back = findDevice(await voiceDevices("audiooutput"), this.pinned);
      if (this.closed) return;
      if (!back) this.loseOutput();
      else await this.setOutput(back);
    } catch {
      this.loseOutput();
    }
  };

  setLevels(volume: number, deaf: boolean) {
    this.volume = volume;
    this.deaf = deaf;
    this.monitor.gain.setTargetAtTime(
      deaf ? 0 : volume,
      this.ctx.currentTime,
      0.012,
    );
  }
  private post(message: GateMessage) {
    this.gate?.port.postMessage(message);
  }
  setGate(settings: GateSettings) {
    this.settings = settings;
    this.post({ settings });
  }
  /** Ask `allow` again now, without waiting for the next report. */
  renew() {
    this.post({ allow: this.allow() });
  }
  /** Muted: the gate shuts and the microphone itself is switched off. */
  mute(muted: boolean) {
    this.muted = muted;
    if (muted) {
      this.report = { ...this.report, level: -100, open: false };
      this.post({ cut: true });
    }
    if (this.raw) this.raw.enabled = !muted;
  }

  /** Only ever from a press. True when it opened. */
  async openMic(device: Device | undefined, noise: boolean) {
    if (this.closed || this.opening) return false;
    this.opening = true;
    this.micMessage = "";
    this.changed();
    let raw: MediaStreamTrack | undefined;
    try {
      const want = device && {
        deviceId: {
          exact: (
            findDevice(await voiceDevices("audioinput"), device) ?? device
          ).id,
        },
      };
      const stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: {
          ...want,
          echoCancellation: true,
          noiseSuppression: noise,
          autoGainControl: false,
          channelCount: 1,
        },
      });
      raw = stream.getAudioTracks()[0];
      raw.enabled = false;
      if (/loopback|stereo mix|what u hear|wave out mix/i.test(raw.label))
        throw Error("Choose a microphone. That one is this computer's sound.");
      this.worklet ??= this.ctx.audioWorklet
        .addModule(gateUrl)
        .catch((e: unknown) => {
          this.worklet = undefined;
          throw e;
        });
      await this.worklet;
      if (this.closed) throw Error();
      this.closeMic();
      const gate = new AudioWorkletNode(this.ctx, "selecta-voice-gate", {
        channelCount: 1,
        channelCountMode: "explicit",
        outputChannelCount: [1],
      });
      gate.port.onmessage = ({ data }: MessageEvent<GateReport>) => {
        if (this.gate !== gate) return;
        this.report =
          this.muted && !this.testing
            ? { ...data, level: -100, open: false }
            : data;
        this.renew();
      };
      gate.onprocessorerror = () => {
        if (this.gate === gate)
          this.loseMic("Your mic stopped. Turn it on again.");
      };
      this.gate = gate;
      this.raw = raw;
      raw.onended = () => {
        if (this.raw === raw)
          this.loseMic("Mic unplugged. You can still listen.");
      };
      this.source = this.ctx.createMediaStreamSource(stream);
      this.source.connect(gate);
      gate.connect(this.send);
      this.mic = await named(raw, device);
      if (this.raw !== raw) return false;
      this.post({ settings: this.settings });
      this.mute(this.muted);
      void this.ctx.resume();
      return true;
    } catch (e) {
      raw?.stop();
      const { name, message } = e as Error;
      this.micMessage =
        name === "NotAllowedError"
          ? "Windows is blocking the microphone. Allow it in Windows privacy settings."
          : name === "NotFoundError" || name === "OverconstrainedError"
            ? "That microphone isn’t connected. You can still listen."
            : name === "Error" && message
              ? message
              : "Microphone unavailable. You can still listen.";
      return false;
    } finally {
      this.opening = false;
      this.changed();
    }
  }
  private loseMic(why: string) {
    this.closeMic();
    this.micMessage = why;
    this.moved(true);
    this.changed();
  }
  closeMic() {
    this.hearBack(false);
    this.source?.disconnect();
    this.gate?.disconnect();
    if (this.gate) this.gate.port.onmessage = null;
    this.source = this.gate = undefined;
    if (this.raw) this.raw.onended = null;
    this.raw?.stop();
    this.raw = undefined;
    this.mic = undefined;
    this.report = silent;
  }
  /** Two seconds late, to you alone. Friends hear nothing meanwhile. */
  hearBack(on: boolean) {
    if (!this.gate || on === this.testing) return;
    if (on) {
      this.gate.disconnect();
      this.echo = this.ctx.createDelay(3);
      this.echo.delayTime.value = 2;
      this.gate.connect(this.echo).connect(this.monitor);
    } else {
      this.gate.disconnect();
      this.echo!.disconnect();
      this.echo = undefined;
      // Nothing from the test is left in the look-ahead for friends.
      this.post({ cut: true });
      this.gate.connect(this.send);
    }
    if (this.raw) this.raw.enabled = on || !this.muted;
  }
  /** Quiet notes on the voice output only. */
  private notes(list: [hz: number, at: number][], level: number, long: number) {
    if (this.deaf) return;
    for (const [hz, at] of list) {
      const tone = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      const from = this.ctx.currentTime + at;
      tone.frequency.value = hz;
      gain.gain.setValueAtTime(0, from);
      gain.gain.linearRampToValueAtTime(level, from + 0.01);
      gain.gain.setTargetAtTime(0, from + long * 0.5, long * 0.2);
      tone.connect(gain).connect(this.monitor);
      tone.start(from);
      tone.stop(from + long * 2);
      tone.onended = () => gain.disconnect();
    }
  }
  blip(kind: "join" | "leave" | "on" | "off") {
    const notes = {
      join: [520, 780],
      leave: [780, 520],
      on: [660],
      off: [440],
    };
    this.notes(
      notes[kind].map((hz, i) => [hz, i * 0.09]),
      0.05,
      0.08,
    );
  }
  testSound() {
    this.notes(
      [440, 554, 659].map((hz, i) => [hz, i * 0.25]),
      0.15,
      0.25,
    );
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.swaps++;
    navigator.mediaDevices.removeEventListener("devicechange", this.devices);
    this.closeMic();
    this.dropOutput();
    for (const node of [this.bus, this.send])
      for (const track of node.stream.getTracks()) track.stop();
    void this.ctx.close().catch(() => {});
  }
}
