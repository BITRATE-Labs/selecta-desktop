import { useLayoutEffect, useRef } from "react";

// One flexible child receives the spare width. Hide optional labels in order
// until the drag area or the warning has enough room. Observe that child so
// connecting a mic or changing the text size works like a window resize.
export function useBarFit(
  selector: string,
  reserve: number,
  optional: readonly string[],
) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const bar = ref.current!;
    const space = bar.querySelector(selector)!;
    let n = 0;
    let frame = 0;
    const fits = (without: number) => {
      n = without;
      bar.dataset.without = optional.slice(0, n).join(" ");
      return space.clientWidth >= reserve;
    };
    const fit = () => {
      while (n && fits(n - 1));
      while (!fits(n) && n < optional.length) n++;
    };
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    observer.observe(space);
    fit();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [optional, reserve, selector]);
  return ref;
}
