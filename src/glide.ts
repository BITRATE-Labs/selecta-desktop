/** Places an element between two transforms, from 0 to 1. A new transform in
 *  its style makes Edge build all layers of the window again, several
 *  milliseconds for one line that moves by a pixel. An animation that is held
 *  at a point only moves the one layer. The element needs
 *  `will-change: transform`. */
export function glide(el: HTMLElement, from: string, to: string) {
  const length = 1e5;
  const held = el.animate([{ transform: from }, { transform: to }], {
    duration: length,
    fill: "both",
  });
  held.pause();
  return {
    to(share: number) {
      // A lane without a width has no share.
      if (Number.isFinite(share)) held.currentTime = share * length;
    },
    stop: () => held.cancel(),
  };
}
