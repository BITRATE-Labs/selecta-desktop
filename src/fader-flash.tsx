import { useLayoutEffect, useRef } from "react";
import "./fader-flash.css";

const eventName = "selecta-fader-lift";

// A lift can be announced on either side of the snapshot's DOM commit. The
// CSS waits for the real cap to reach 1 and drops out as soon as it moves.
function lift(
  rail: HTMLElement,
  cap: HTMLElement,
  done: () => void,
  downFrom?: number,
) {
  const wake = document.createElement("span");
  wake.className = "faderFlash";
  if (downFrom) wake.classList.add("lower");
  wake.ariaHidden = "true";
  const motion = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (motion) {
    const height = getComputedStyle(cap.parentElement!).height;
    cap.style.setProperty(
      "--lift-distance",
      downFrom ? -parseFloat(height) * downFrom + "px" : height,
    );
    for (let i = 0; i < 5; i++) wake.append(document.createElement("i"));
  }
  cap.before(wake);

  // A closed, hidden or replaced mixer may never receive animationend.
  const expiry = window.setTimeout(clear, motion ? 600 : 450);
  function clear() {
    window.clearTimeout(expiry);
    wake.onanimationend = wake.onanimationcancel = null;
    rail.removeEventListener("pointerdown", clear, true);
    rail.removeEventListener("keydown", clear, true);
    cap.style.removeProperty("--lift-distance");
    wake.remove();
    done();
  }
  rail.addEventListener("pointerdown", clear, true);
  rail.addEventListener("keydown", clear, true);
  wake.onanimationend = wake.onanimationcancel = (event) => {
    // The last spark has the longest delay and outlasts the rail glow.
    if (event.target === wake.lastElementChild) clear();
  };
  return clear;
}

// One listener for the mixer. No per-snapshot tracking and no extra elements
// on idle channels, including those with a hardware pickup marker.
export function useFaderFlash() {
  const mixer = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const active = new Map<number, () => void>();
    function show(event: Event) {
      const { side, downFrom } =
        (event as CustomEvent<{ side: number; downFrom?: number }>).detail ??
        {};
      if (!Number.isInteger(side)) return;
      const rail = mixer.current?.querySelector<HTMLElement>(
        '.channelGain > .rail[data-signal="' + side + '.fader"]',
      );
      const cap = rail?.querySelector<HTMLElement>(
        ".railBase > .cap:not(.ghostCap)",
      );
      if (!rail || !cap) return;
      active.get(side)?.();
      active.set(
        side,
        lift(rail, cap, () => active.delete(side), downFrom),
      );
    }
    window.addEventListener(eventName, show);
    return () => {
      window.removeEventListener(eventName, show);
      active.forEach((clear) => clear());
    };
  }, []);
  return mixer;
}
