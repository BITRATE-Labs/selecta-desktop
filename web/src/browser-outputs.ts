import type { Audio as AudioState, Choice } from "../../src/api";

type Picker = MediaDevices & {
  selectAudioOutput?: () => Promise<MediaDeviceInfo>;
};
const off = { main: "", phones: "", pair: 0 };

// Device IDs are tab-local. Neither the mixer nor the relay needs them.
export class BrowserOutputs {
  private ctx: AudioContext;
  private node: AudioWorkletNode;
  private status: (enabled: boolean) => Promise<void>;
  private media?: Picker;
  private names = new Map<string, string>();
  private choice: Choice = off;
  private release?: () => void;
  private generation = 0;
  private error = "";
  constructor(
    ctx: AudioContext,
    node: AudioWorkletNode,
    status: (enabled: boolean) => Promise<void>,
    media: Picker | undefined = navigator.mediaDevices,
  ) {
    this.ctx = ctx;
    this.node = node;
    this.status = status;
    this.media = media;
    media?.addEventListener("devicechange", this.lost);
  }

  private lost = () => {
    this.generation++;
    this.names.clear();
    if (this.release) {
      this.release();
      this.release = undefined;
      this.choice = off;
      this.error = "Outputs changed. Check headphones.";
      void this.status(false).catch(() => {});
    }
    void this.refresh(false).catch(() => {});
  };

  async refresh(choose: boolean) {
    const media = this.media;
    if (
      !media?.enumerateDevices ||
      typeof HTMLMediaElement === "undefined" ||
      typeof HTMLMediaElement.prototype.setSinkId !== "function"
    )
      return;
    const picked = choose ? await media.selectAudioOutput?.() : undefined;
    const list = await media.enumerateDevices();
    if (picked) list.push(picked);
    const names = new Map<string, string>();
    for (const { kind, deviceId, label } of list) {
      if (
        kind !== "audiooutput" ||
        !deviceId ||
        ["default", "communications"].includes(deviceId) ||
        !label ||
        [...names.values()].includes(deviceId)
      )
        continue;
      let name = label;
      for (let i = 2; names.has(name); i++) name = label + " (" + i + ")";
      names.set(name, deviceId);
    }
    this.names = names;
  }

  describe(audio: AudioState) {
    Object.assign(audio, {
      browserChannels: this.ctx.destination.maxChannelCount >= 4 ? 4 : 2,
    });
    audio.choice = this.choice;
    audio.separate = !!(this.choice.pair || this.choice.phones);
    audio.detail = (this.choice.main || "Browser output") + " · 48 kHz";
    audio.error = this.error;
    audio.devices = [...this.names.keys()].map((name) => ({
      name,
      channels: 2,
      rate: this.ctx.sampleRate,
    }));
  }

  async open(choice: Choice) {
    const { main, phones, pair } = choice;
    const a = this.names.get(main),
      b = this.names.get(phones);
    if (
      choice.speaker_cue ||
      choice.asio ||
      choice.microphone ||
      !Number.isInteger(pair) ||
      pair < 0 ||
      pair > 1 ||
      (pair && (main || phones || this.ctx.destination.maxChannelCount < 4)) ||
      (main && !a) ||
      (phones && (!a || !b || a === b))
    )
      throw Error("Choose two different outputs, or turn headphones off.");
    const generation = ++this.generation;
    const cleanups: (() => void)[] = [];
    const clear = () => {
      while (cleanups.length) cleanups.pop()!();
    };
    const check = () => {
      if (generation !== this.generation)
        throw Error("Output selection changed. Try again.");
    };
    try {
      const sinks = await Promise.all(
        [a, b].map(async (id) => {
          if (!id) return;
          const player = new Audio();
          const bus = this.ctx.createMediaStreamDestination();
          cleanups.push(() => {
            player.onerror = null;
            player.pause();
            player.srcObject = null;
            for (const track of bus.stream.getTracks()) track.stop();
          });
          await player.setSinkId(id);
          check();
          if (player.sinkId !== id)
            throw Error("Could not select that output.");
          player.srcObject = bus.stream;
          await player.play();
          return { bus, player };
        }),
      );
      check();
      this.release?.();
      this.release = undefined;
      this.choice = off;
      const dest = this.ctx.destination;
      if (pair) {
        const merger = this.ctx.createChannelMerger(4);
        dest.channelCount = 4;
        const old = dest.channelInterpretation;
        cleanups.push(() => {
          dest.channelCount = 2;
          dest.channelInterpretation = old;
        });
        dest.channelInterpretation = "discrete";
        for (const index of [0, 1]) {
          const split = this.ctx.createChannelSplitter(2);
          this.node.connect(split, index);
          cleanups.push(() => this.node.disconnect(split, index));
          split.connect(merger, 0, index * 2);
          split.connect(merger, 1, index * 2 + 1);
          cleanups.push(() => {
            split.disconnect(merger, 0);
            split.disconnect(merger, 1);
          });
        }
        merger.connect(dest);
        cleanups.push(() => merger.disconnect(dest));
      } else {
        sinks.forEach((sink, i) => {
          if (!sink) return;
          sink.player.onerror = this.lost;
          this.node.connect(sink.bus, i);
          cleanups.push(() => this.node.disconnect(sink.bus, i));
        });
      }
      if (pair || a) {
        this.node.disconnect(dest, 0);
        cleanups.unshift(() => this.node.connect(dest, 0));
        this.release = clear;
      }
      this.choice = choice;
      this.error = "";
      await this.status(!!(pair || b));
      check();
    } catch (e) {
      clear();
      if (this.release === clear) {
        this.release = undefined;
        this.choice = off;
      }
      if (generation === this.generation) {
        this.generation++;
        void this.status(!!(this.choice.pair || this.choice.phones)).catch(
          () => {},
        );
      }
      throw e;
    }
  }
}
