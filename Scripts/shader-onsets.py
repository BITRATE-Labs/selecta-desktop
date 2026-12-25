"""Fits the drum detector in src/shader/signals.ts to Selecta's own drum stems.

  python Scripts/shader-onsets.py drop full blend ...   (slices in work/slices)

Prints how well it does on each slice when trained on the others only, then
writes the weights from all of them to src/shader/onset-weights.json.
"""
import json
import sys
from pathlib import Path

import numpy as np
from scipy.optimize import minimize

root = Path(__file__).parent.parent
RATE, HOP = 48000, 512


def load(name):
    piece = json.loads((root / "work/slices" / name / "slice.json").read_text())
    rows, times = [], []
    lead = round(-piece["packets"][0]["t"] / 1000 * RATE) + 1584
    for p in piece["packets"]:
        at = round(p["t"] / 1000 * RATE) + lead
        hops = p["sound"]["hops"]
        for i, row in enumerate(hops):
            rows.append(row)
            times.append((at - at % HOP - (len(hops) - 1 - i) * HOP - lead) / RATE * 1000)
    # The same numbers signals.ts makes: squared level over a 30 dB window
    # under a slowly falling peak, seven rows of it, then three rows of rises.
    ref, level = np.full(8, -60.0), []
    for h in rows:
        h = np.array(h)
        ref = np.where(h > ref, ref + (h - ref) * 0.25, ref - 0.004)
        level.append(np.clip((h - ref + 30) / 30, 0, 1.2) ** 2)
    a = np.array(level)
    rise = np.maximum(0, a - np.minimum.reduce([np.roll(a, k, 0) for k in (2, 3, 4)]))
    x = np.concatenate([np.roll(a, k, 0) for k in range(7)] + [np.roll(rise, k, 0) for k in range(3)], 1)
    return name, x, np.array(times), piece["truth"]


def fit(x, y, w):
    mean, spread = x.mean(0), x.std(0) + 1e-3
    z = np.c_[(x - mean) / spread, np.ones(len(x))]

    def loss(b):
        p = z @ b
        q = 1 / (1 + np.exp(-p))
        cost = (w * (np.logaddexp(0, p) - y * p)).sum() + 20 * (b[:-1] ** 2).sum()
        return cost, z.T @ (w * (q - y)) + np.r_[40 * b[:-1], 0]

    b = minimize(loss, np.zeros(z.shape[1]), jac=True, method="L-BFGS-B").x
    return np.r_[b[:-1] / spread, b[-1] - (b[:-1] * mean / spread).sum()]


def rows_for(times, hits):
    # Name the hit from the third row after it: about 30 ms of sound.
    i = np.searchsorted(times, hits) + 2
    return i[i < len(times) - 1]


def train(sets):
    xs, ys, ws, kx, ky = [], [], [], [], []
    for _, x, t, truth in sets:
        # The drum stems say nothing about the run-up before the slice.
        y, w = np.zeros(len(t)), (t > 0).astype(float)
        for i in rows_for(t, sorted(truth["kick"] + truth["snare"])):
            w[max(0, i - 3) : i + 4] = 0
            y[i] = 1
        w[y > 0] = 10
        xs.append(x), ys.append(y), ws.append(w)
        for name, label in (("kick", 0), ("snare", 1)):
            i = rows_for(t, truth[name])
            kx.append(x[i]), ky.append(np.full(len(i), label))
    ky = np.concatenate(ky)
    return (
        fit(np.concatenate(xs), np.concatenate(ys), np.concatenate(ws)),
        fit(np.concatenate(kx), ky, np.where(ky > 0, 1.0, (ky > 0).mean() / (ky == 0).mean())),
    )


def apply(b, x):
    return x @ b[:-1] + b[-1]


data = [load(n) for n in sys.argv[1:]]
total, named = np.zeros(3), []
for i, (name, x, t, truth) in enumerate(data):
    hit, which = train(data[:i] + data[i + 1 :])
    p, events = apply(hit, x), []
    for k in range(len(t)):
        if p[k] > 1 and t[k] > 0 and (not events or t[k] - events[-1] >= 130):
            events.append(t[k])
    real, used = sorted(truth["kick"] + truth["snare"]), set()
    for r in real:
        near = [k for k, e in enumerate(events) if k not in used and -30 <= e - r <= 60]
        used.update(near[:1])
    total += len(used), len(events), len(real)
    right = [(apply(which, x[rows_for(t, truth[k])]) > 0) == (k == "snare") for k in ("kick", "snare")]
    named += list(np.concatenate(right))
    print(f"{name:8} precision {len(used) / max(1, len(events)):.2f} recall {len(used) / max(1, len(real)):.2f} named {np.concatenate(right).mean():.2f}")
hits, found, real = total
print(f"held out: precision {hits / found:.2f} recall {hits / real:.2f} F1 {2 * hits / (found + real):.2f}; kick or snare named right by sound {np.mean(named):.2f}")
hit, which = train(data)
(root / "src/shader").mkdir(exist_ok=True)
(root / "src/shader/onset-weights.json").write_text(
    json.dumps({k: [round(float(v), 2) for v in b] for k, b in (("hit", hit), ("snare", which))}) + "\n"
)
