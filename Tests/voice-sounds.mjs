// Generated sound for the voice chat checks. Never a recording of anyone.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const RATE = 48000;
export function dice(seed = 7) {
  let n = seed;
  return () => (n = (n * 16807) % 2147483647) / 2147483647;
}
const make = (sec, fn) => {
  const x = new Float32Array(Math.round(sec * RATE));
  fn(x);
  return x;
};
/** Digital silence never leaves a real microphone, so this has a hiss. */
export const quiet = (sec, rnd = dice()) =>
  make(sec, (x) => x.forEach((_, i) => (x[i] = (rnd() * 2 - 1) * 0.0008)));
export const fan = (sec, rnd = dice()) =>
  make(sec, (x) => x.forEach((_, i) => (x[i] = rnd() * 2 - 1)));
/** Key presses: a click going down and a softer one coming up. */
export const typing = (sec, rnd = dice()) =>
  make(sec, (x) => {
    for (let at = 0.2 * RATE; at < x.length; at += RATE * (0.07 + 0.16 * rnd()))
      for (const [off, g] of [
        [0, 1],
        [0.06 * RATE, 0.5],
      ])
        for (let k = 0; k < 0.03 * RATE; k++) {
          const n = Math.floor(at + off) + k;
          if (n < x.length)
            x[n] +=
              g *
              ((rnd() * 2 - 1) * Math.exp(-k / (0.004 * RATE)) +
                0.5 *
                  Math.sin((2 * Math.PI * 900 * k) / RATE) *
                  Math.exp(-k / (0.006 * RATE)));
        }
  });
/** 174 BPM: kick, snare, hats, bass, a pad, and a lead every other 16 beats. */
export const music = (sec, rnd = dice()) =>
  make(sec, (x) => {
    const beat = (60 / 174) * RATE;
    const wave = (hz, t) => Math.sin(2 * Math.PI * hz * t);
    let low = 0;
    for (let i = 0; i < x.length; i++) {
      const t = i / RATE;
      const b = i / beat;
      const since = (at, long) => {
        const s = ((((b % 4) - at + 4) % 4) * beat) / RATE;
        return s < long ? s : -1;
      };
      const noise = rnd() * 2 - 1;
      low += 0.3 * (noise - low);
      let v = 0;
      for (const at of [0, 2.5]) {
        const s = since(at, 0.25);
        if (s >= 0)
          v +=
            0.8 *
            Math.sin(2 * Math.PI * (50 * s + 2 * (1 - Math.exp(-s * 30)))) *
            Math.exp(-s * 14);
      }
      for (const at of [1, 3]) {
        const s = since(at, 0.22);
        if (s >= 0) v += (low + 0.3 * wave(190, s)) * Math.exp(-s * 18);
      }
      v +=
        0.12 *
        (noise - low) *
        Math.exp((-(((b * 2) % 1) * beat) / 2 / RATE) * 60);
      v +=
        0.35 *
        Math.tanh(2 * Math.sin(2 * Math.PI * 55 * t + 2 * wave(3, t))) *
        (0.7 + 0.3 * wave(174 / 120, t));
      for (const hz of [220, 277.2, 329.6]) v += 0.05 * wave(hz, t);
      if (Math.floor(b / 16) % 2 && b % 2 < 1.4)
        for (let k = 1; k < 6; k++)
          v +=
            (0.09 / k) * Math.sin(2 * Math.PI * 440 * k * t + 3 * wave(5.5, t));
      x[i] = v;
    }
  });
/** Voice-like syllables: a buzz through three formants, some starting with a
 * hiss. Returns the sound and each word as [first sample, last sample]. */
export function speech(phrases = 6, rnd = dice(3)) {
  const vowels = [
    [730, 1090, 2440],
    [270, 2290, 3010],
    [570, 840, 2410],
    [300, 870, 2240],
    [530, 1840, 2480],
  ];
  const parts = [];
  const words = [];
  let at = 0;
  const gap = (sec) => {
    parts.push(new Float32Array(Math.round(sec * RATE)));
    at += parts.at(-1).length;
  };
  for (let p = 0; p < phrases; p++) {
    const count = 3 + Math.floor(rnd() * 4);
    for (let w = 0; w < count; w++) {
      const from = at;
      for (let n = 1 + Math.floor(rnd() * 3); n > 0; n--) {
        const formants = vowels[Math.floor(rnd() * vowels.length)];
        const long = 0.14 + 0.12 * rnd();
        const pitch = 100 + 60 * rnd();
        const hiss = rnd() < 0.3 ? 0.06 : 0;
        const x = new Float32Array(Math.round((long + hiss) * RATE));
        const state = formants.map(() => [0, 0]);
        for (let i = 0; i < x.length; i++) {
          const t = i / RATE - hiss;
          if (t < 0) {
            x[i] = (rnd() * 2 - 1) * 0.15;
            continue;
          }
          const hz = pitch * (1 - 0.15 * (t / long));
          const pulse = (t * hz) % 1 < hz / RATE ? 1 : 0;
          let v = 0;
          formants.forEach((f, k) => {
            const r = Math.exp((-Math.PI * (60 + 40 * k)) / RATE);
            const y =
              pulse +
              2 * r * Math.cos((2 * Math.PI * f) / RATE) * state[k][0] -
              r * r * state[k][1];
            state[k][1] = state[k][0];
            state[k][0] = y;
            v += y / (k + 1);
          });
          x[i] = 0.05 * v * Math.min(1, t / 0.015, (long - t) / 0.03);
        }
        parts.push(x);
        at += x.length;
      }
      words.push([from, at]);
      if (w < count - 1) gap(0.05 + 0.25 * rnd());
    }
    gap(0.9 + 0.8 * rnd());
  }
  const sound = new Float32Array(at);
  let to = 0;
  for (const x of parts) {
    sound.set(x, to);
    to += x.length;
  }
  return { sound, words };
}
export const rms = (x) =>
  Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / Math.max(1, x.length));
export const loudness = (x) => {
  const active = [];
  for (let i = 0; i + 480 <= x.length; i += 480) {
    const v = rms(x.subarray(i, i + 480));
    if (v > 0.01) active.push(v * v);
  }
  return Math.sqrt(active.reduce((a, b) => a + b, 0) / active.length);
};
/** To this many dBFS. `now` defaults to the plain RMS. */
export const at = (x, level, now = rms(x)) =>
  x.map((v) => (v * 10 ** (level / 20)) / now);
export const mix = (a, b, from = 0) => {
  const out = a.slice();
  for (let i = 0; i < b.length && from + i < out.length; i++)
    out[from + i] += b[i];
  return out;
};

/** Windows' own voices read a few lines to files. One sound per voice. */
export function spoken() {
  const dir = mkdtempSync(join(tmpdir(), "selecta-speech-"));
  const script = join(dir, "speak.ps1");
  writeFileSync(
    script,
    `param($Out)
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$lines = @(
"Hey, are you ready for the next one? I have the drop lined up on deck two.",
"Six more bars. Five. Four. Keep the filter closed until the snare comes in.",
"She sells sea shells by the shore. Is this thing on?",
"Okay. Yes. No. Stop. Wait. That was a great blend, thanks for bringing it back so fast.",
"Should we switch to something faster after this, or hold the energy where it is for a while?",
"Turn yours down. Half a dB more. Perfect, leave it there.",
"Who has the vocal? Bring it in after the break, then pass me the bass.")
$i = 0
foreach ($v in $s.GetInstalledVoices()) {
  $s.SelectVoice($v.VoiceInfo.Name)
  $s.SetOutputToWaveFile("$Out\\speech$i.wav", $f)
  $b = New-Object System.Speech.Synthesis.PromptBuilder
  foreach ($l in $lines) { $b.AppendText($l); $b.AppendBreak([TimeSpan]::FromMilliseconds(1300)) }
  $s.Speak($b); $s.SetOutputToNull(); $i++
}`,
  );
  spawnSync("powershell", ["-NoProfile", "-File", script, "-Out", dir], {
    stdio: "inherit",
    windowsHide: true,
  });
  const voices = [];
  for (let i = 0; existsSync(join(dir, `speech${i}.wav`)); i++) {
    const b = readFileSync(join(dir, `speech${i}.wav`));
    let o = 12;
    while (b.toString("ascii", o, o + 4) !== "data")
      o += 8 + b.readUInt32LE(o + 4);
    const x = new Float32Array(b.readUInt32LE(o + 4) / 2);
    for (let n = 0; n < x.length; n++)
      x[n] = b.readInt16LE(o + 8 + 2 * n) / 32768;
    voices.push(x);
  }
  if (!voices.length) throw Error("Windows has no speech voice installed");
  return voices;
}
