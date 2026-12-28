import { rates } from "../../src/stage-delivery.ts";

export type CaptureSettings = {
  width: number;
  height: number;
  fps: number;
  videoKbps: number;
  audioKbps: number;
  keyframeSeconds?: number;
  quality?: "speed" | "balanced" | "quality";
  adaptive?: boolean;
};

export type EncodedStats = {
  frames: number;
  dropped: number;
  bytes: number;
  audioKbps: number;
  fps: number;
  targetFps?: number;
};

export type Codecs = {
  video: VideoEncoderConfig;
  audio: AudioEncoderConfig;
  gop: number;
  adaptive: boolean;
};

function integer(n: number, min: number, max: number) {
  return Number.isInteger(n) && n >= min && n <= max;
}

function validate(s: CaptureSettings) {
  if (
    !integer(s.width, 320, 1920) ||
    !integer(s.height, 180, 1080) ||
    s.width % 2 ||
    s.height % 2 ||
    !rates.includes(s.fps)
  )
    throw Error("Choose a supported frame size and rate up to 1080p60.");
  if (!integer(s.videoKbps, 250, 20000) || !integer(s.audioKbps, 128, 320))
    throw Error("Choose a supported video and audio bitrate.");
  if (!integer(s.keyframeSeconds ?? 0, 0, 10))
    throw Error(
      "Choose automatic keyframes or an interval from 1 to 10 seconds.",
    );
}

async function aac(max: number) {
  for (const kbps of [320, 256, 192, 160, 128]) {
    if (kbps > max) continue;
    const config = {
      codec: "mp4a.40.2",
      sampleRate: 48000,
      numberOfChannels: 2,
      bitrate: kbps * 1000,
      aac: { format: "aac" },
    };
    const support = await AudioEncoder.isConfigSupported(config).catch(() => ({
      supported: false,
    }));
    if (support.supported) return config;
  }
  throw Error("This browser cannot encode stereo AAC at 48 kHz.");
}

// Avoid B-frames and encoder lookahead. Profile choice trades compression
// efficiency for speed without switching live video into offline mode.
async function avc(s: CaptureSettings) {
  const { width, height, fps } = s;
  const hd = width <= 1280 && height <= 720;
  const level = hd ? (fps > 30 ? "20" : "1f") : fps > 30 ? "2a" : "28";
  const profiles =
    s.quality === "speed"
      ? ["42e0"]
      : s.quality === "quality"
        ? ["6400", "4d00", "42e0"]
        : ["4d00", "42e0"];
  for (const profile of profiles) {
    const config: VideoEncoderConfig = {
      codec: "avc1." + profile + level,
      width,
      height,
      framerate: fps,
      bitrate: s.videoKbps * 1000,
      bitrateMode: "constant",
      latencyMode: "realtime",
      avc: { format: "avc" },
    };
    const support = await VideoEncoder.isConfigSupported(config).catch(() => ({
      supported: false,
    }));
    if (support.supported) return config;
  }
  throw Error(
    "This browser cannot encode H.264 at the selected size and frame rate.",
  );
}

export async function selectCodecs(settings: CaptureSettings): Promise<Codecs> {
  validate(settings);
  if (
    typeof VideoEncoder === "undefined" ||
    typeof AudioEncoder === "undefined" ||
    typeof VideoFrame === "undefined" ||
    typeof AudioData === "undefined"
  )
    throw Error(
      "Live video needs a secure browser with H.264 and AAC encoding.",
    );
  if (typeof Worker === "undefined" || typeof AudioWorkletNode === "undefined")
    throw Error("Live video needs browser workers and Web Audio.");
  const [audio, video] = await Promise.all([
    aac(settings.audioKbps),
    avc(settings),
  ]);
  return {
    video,
    audio,
    gop: settings.keyframeSeconds || 1,
    adaptive: settings.adaptive ?? true,
  };
}

export async function encoderSupport(settings: CaptureSettings) {
  const pair = await selectCodecs(settings);
  return {
    audioKbps: pair.audio.bitrate! / 1000,
    videoCodec: pair.video.codec,
  };
}
