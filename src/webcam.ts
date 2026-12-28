// The one camera session of this window, on the real browser and desk.
import { localStorage } from "./window-storage.ts";
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { send } from "./api";
import { CameraSession } from "./camera";

declare class MediaStreamTrackProcessor {
  constructor(init: { track: MediaStreamTrack; maxBufferSize?: number });
  readable: ReadableStream<VideoFrame>;
}
type Device = { id: string; stop(): void; track: MediaStreamTrack };
const saved = "selecta-camera";

export const camera: CameraSession<Device> = new CameraSession<Device>({
  now: () => performance.now(),
  request: (action, extra) => send("camera", { action, ...extra }),
  upload: async (jpeg) =>
    invoke("camera_frame", new Uint8Array(await jpeg.arrayBuffer())),
  async open(id) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        ...(id && { deviceId: { exact: id } }),
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
    });
    const [track] = stream.getVideoTracks();
    const device: Device = {
      id: track.getSettings().deviceId ?? id ?? "",
      stop: () => track.stop(),
      track,
    };
    track.addEventListener("ended", () => camera.lost(device));
    return device;
  },
  read({ track }, onPicture) {
    const worker = new Worker(new URL("./camera-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = ({ data }) => onPicture(data.jpeg, data.light);
    const { readable } = new MediaStreamTrackProcessor({
      track,
      maxBufferSize: 1,
    });
    worker.postMessage({ stream: readable }, [readable]);
    // It ends by itself with the track. This is for one that hangs.
    return () => void setTimeout(() => worker.terminate(), 2000);
  },
  list: async () =>
    (await navigator.mediaDevices.enumerateDevices())
      .filter((d) => d.kind === "videoinput" && d.deviceId)
      .map((d) => ({ id: d.deviceId, name: d.label })),
  load: () => localStorage.getItem(saved) ?? undefined,
  save: (id) => localStorage.setItem(saved, id),
});

let ticking: number | undefined;
camera.subscribe(() => {
  if (!camera.state.wanted) {
    clearInterval(ticking);
    ticking = undefined;
  } else ticking ??= window.setInterval(() => camera.tick(), 250);
});
navigator.mediaDevices?.addEventListener("devicechange", () => {
  if (camera.state.wanted) camera.changed();
});

export const useCamera = () =>
  useSyncExternalStore(camera.subscribe, () => camera.state);
