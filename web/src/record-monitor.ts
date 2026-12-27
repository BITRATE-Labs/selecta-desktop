export type Monitor = { type: "monitor"; ticket: number; phones: boolean };

/** Mix only after the clean recording and network master have been copied.
 * A deck can start and finish inside one render, including with speakers muted.
 */
export function hearRecording(
  input: Float32Array[],
  outputs: Float32Array[][],
  phones: boolean,
  level: number,
) {
  if (!(level >= 0)) return false;
  const [left, right] = outputs[phones ? 1 : 0];
  if (!phones) {
    const [a, b] = outputs[2];
    for (let i = 0; i < left.length; i++)
      if (a[i] !== 0 || b[i] !== 0) return false;
  }
  const [a, b = a] = input;
  if (a)
    for (let i = 0; i < left.length; i++) {
      left[i] = Math.max(-1, Math.min(1, left[i] + a[i] * level));
      right[i] = Math.max(-1, Math.min(1, right[i] + b[i] * level));
    }
  return true;
}
