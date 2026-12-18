"""Compare applied controls at the actual sample clocks in the two WAVs."""

import json
from pathlib import Path
import sys


def difference(root: Path, scenario: str):
    def session(role):
        case = root / role / (scenario + role + ".json")
        report = json.loads(case.read_text(encoding="utf8"))
        moves = case.parent / "Takes" / report["take"] / "moves.jsonl"
        rows = [
            json.loads(line) for line in moves.read_text(encoding="utf8").splitlines()
        ]
        events = {r["seq"]: r for r in rows[1:]}
        assert len(events) == len(rows) - 1, "duplicate command"
        start = next(r["at"] for r in events.values() if r["change"]["op"] == "play")
        return start, events, report

    base, original, host = session("host")
    offset, applied, friend = session("friend")
    assert list(original) == list(applied), "one computer lost a move"
    slips = []
    for n, ev in original.items():
        seen = applied[n]
        assert ev["change"] == seen["change"] and ev["who"] == seen["who"]
        frame = ev["at"] - base
        lag = seen["at"] - offset - frame
        if lag and frame >= 0:
            slips.append(
                {
                    "seq": n,
                    "command": ev["change"]["op"],
                    "deck": 1 + ev["change"]["side"],
                    "moved_by": ev["who"],
                    "ms": lag / 48,
                    "host_frame": ev["at"],
                    "friend_frame": seen["at"],
                    "beat_since_first_play": frame * 174 / (60 * 48000),
                }
            )
    result = {
        "reference": "First Play on each local output. All later frame offsets must agree for the continuous test pair.",
        "host_start": base,
        "friend_start": offset,
        "actions": len(original),
        "host_late": host["late"],
        "friend_late": friend["late"],
        "host_missed": host["missed"],
        "friend_missed": friend["missed"],
        "host_rtt_at_end_ms": host.get("rtt"),
        "friend_rtt_at_end_ms": friend.get("rtt"),
        "max_offset_ms": max((abs(c["ms"]) for c in slips), default=0),
        "differences": slips,
    }
    (root / "action-clock.json").write_text(
        json.dumps(result, indent=2), encoding="utf8"
    )
    print(
        "Commands",
        len(original),
        "differences",
        len(slips),
        "max ms",
        result["max_offset_ms"],
        flush=True,
    )
    return result


if __name__ == "__main__":
    comparison = difference(
        Path(sys.argv[1]), sys.argv[2] if len(sys.argv) > 2 else "set20-"
    )
    if comparison["differences"] or any(
        comparison[k]
        for k in ("host_late", "friend_late", "host_missed", "friend_missed")
    ):
        sys.exit(1)
