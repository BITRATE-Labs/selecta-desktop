import type { WatchTick } from "./watch-clock";

/** Keep only one request outstanding, even when the browser parks the tab. */
function silentTicks(ctx: AudioContext, port: MessagePort) {
  const frame = Math.round(ctx.currentTime * ctx.sampleRate);
  const start = performance.now();
  let timer: number;
  let waiting = false;
  function send() {
    if (ctx.state !== "suspended") return;
    waiting = true;
    const message: WatchTick = {
      type: "watch-tick",
      frame,
      elapsed: performance.now() - start,
    };
    port.postMessage(message);
  }
  function schedule() {
    timer = window.setTimeout(send, document.hidden ? 400 : 32);
  }
  function received({ data }: MessageEvent) {
    if (!waiting || data.type !== "watch-ticked" || data.frame !== frame)
      return;
    waiting = false;
    schedule();
  }
  port.addEventListener("message", received);
  schedule();
  return () => {
    port.removeEventListener("message", received);
    window.clearTimeout(timer);
  };
}

/** Escape can dismiss the welcome without granting autoplay permission. */
export function watchAudio(ctx: AudioContext, port: MessagePort) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.id = "enable-sound";
  button.textContent = "Enable sound";
  button.onclick = () => void ctx.resume().catch(() => {});
  let ready = false;
  let stopTicks: (() => void) | undefined;
  function state() {
    if (ctx.state === "suspended") {
      stopTicks ??= silentTicks(ctx, port);
      if (ready && !button.isConnected) document.body.append(button);
    } else {
      stopTicks?.();
      stopTicks = undefined;
      button.remove();
    }
  }
  function welcome() {
    ready = true;
    port.postMessage({ type: "watch-ready" });
    void ctx.resume().catch(() => {});
    state();
  }
  ctx.addEventListener("statechange", state);
  window.addEventListener("selecta-watch-ready", welcome, { once: true });
  state();
  return () => {
    stopTicks?.();
    button.remove();
    ctx.removeEventListener("statechange", state);
    window.removeEventListener("selecta-watch-ready", welcome);
  };
}
