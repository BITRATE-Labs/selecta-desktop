/** Between two starts: under three a second, however fast a pad is drummed. */
const GAP = 340;

/** A held change of the whole picture, such as a blackout. Lets go at once. */
export function heldGate() {
  let began = -Infinity,
    on = false;
  return (held: boolean, t: number) => {
    if (!held) on = false;
    else if (!on && t - began >= GAP) {
      on = true;
      began = t;
    }
    return on;
  };
}
