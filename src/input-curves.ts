// Fixed horizontal steps keep the curve reversible and give finer control
// near the stops. The end points are always closed and fully open.
export const travel = [10, 25, 50, 75, 90] as const;
export type ResponseCurve = readonly number[];
export type ControlCurves = Record<string, ResponseCurve>;

export function hasDetent(key: string) {
  return /\.(trim|high|mid|low|color|pitch|cross|blend|miclow|michigh)$/.test(
    key,
  );
}
export function validCurve(key: string, ys: unknown): ys is ResponseCurve {
  return (
    Array.isArray(ys) &&
    ys.length === travel.length &&
    ys.every(
      (y, i) => Number.isInteger(y) && y > (i ? ys[i - 1] : 0) && y < 100,
    ) &&
    (!hasDetent(key) || ys[2] === 50)
  );
}
export function response(
  value: number,
  points?: ResponseCurve,
  inverse = false,
) {
  if (!points || value <= 0 || value >= 1) return value;
  const xs = inverse ? points : travel;
  const ys = inverse ? travel : points;
  const fraction = value * 100;
  let a = 0,
    b = 0;
  for (let i = 0; i <= xs.length; i++) {
    const x = xs[i] ?? 100;
    const y = ys[i] ?? 100;
    if (fraction <= x) return (b + ((fraction - a) / (x - a)) * (y - b)) / 100;
    a = x;
    b = y;
  }
  return value;
}
export function inputValue(
  key: string,
  value: number,
  fine: boolean,
  curve: ResponseCurve,
) {
  if (
    hasDetent(key) &&
    Math.abs((value - 0.5) * (fine ? 16383 : 127)) <= 0.500001
  )
    return 0.5;
  return response(value, curve);
}
