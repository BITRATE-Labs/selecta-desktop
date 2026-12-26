// The microphone's only way out. src/voice-gate.ts decides what passes.
import { VoiceGate, type Allow, type GateSettings } from "./voice-gate";

declare const sampleRate: number;
declare function registerProcessor(name: string, c: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
export type GateMessage = {
  settings?: GateSettings;
  allow?: Allow;
  cut?: boolean;
};

class Gate extends AudioWorkletProcessor {
  private gate = new VoiceGate(sampleRate);
  private blocks = 0;
  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<GateMessage>) => {
      if (data.settings) this.gate.set(data.settings);
      if (data.cut) this.gate.cut();
      if (data.allow) this.gate.allow(data.allow);
    };
  }
  process([input]: Float32Array[][], [output]: Float32Array[][]) {
    this.gate.process(input[0], output[0]);
    // About every 50 ms. The page's answer renews its permission, so a frozen
    // page falls silent without a timer that a hidden window would slow down.
    if (++this.blocks * output[0].length >= sampleRate / 20) {
      this.blocks = 0;
      this.port.postMessage(this.gate.report());
    }
    return true;
  }
}
registerProcessor("selecta-voice-gate", Gate);
