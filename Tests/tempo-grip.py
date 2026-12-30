"""Short desktop check using four original crate tracks and an empty lab."""
import json
from pathlib import Path
import subprocess
import sys

from room_lab import digest, read, run_desktops


def main(root, app):
    root.mkdir(parents=True, exist_ok=False)
    (root / "grip").mkdir()
    result = run_desktops(root, app, ["grip"], "tempo", {}, timeout=55)["grip"]
    assert result["text"]["shortcuts"] == 7 and result["text"]["buttons"] == 3
    assert len(result["drags"]) == 8
    recording, = (root / "grip" / "Takes").iterdir()
    info = read(recording / "take.json")
    assert info["version"] >= 9 and info["wav"] and info["replay"]
    moves = [json.loads(line) for line in (recording / "moves.jsonl").read_text().splitlines()]
    started = next(i for i, m in enumerate(moves) if m["change"]["op"] == "play")
    steps = [row for row in moves[:started] if row["change"]["op"] == "scrub_to"]
    landings = [row for row in moves[:started] if row["change"]["op"] == "end_scrub"]
    landing, = landings
    assert len(steps) >= 4
    rates = [r["board"]["decks"][0]["jog"]["velocity"] for r in steps]
    assert 0 < rates[0] < 1 and max(rates) > rates[0] and all(0 <= rate <= 2.50001 for rate in rates), rates
    assert 0.46 < (landing["at"] - steps[0]["at"]) / 48000 < 1.1
    assert landing["at"] >= steps[-1]["at"]
    assert landing["board"]["decks"][0]["pos"] == result["paused"]["landed"]
    assert not landing["board"]["decks"][0]["playing"]
    result["paused"].update(peak=max(rates), first=rates[0], updates=len(rates),
                            held_ms=(landing["at"] - steps[0]["at"]) / 48)
    moves = moves[started:]
    # Check the recorded control state independently from the UI snapshots.
    # Playing decks land on the beat nearest the final pointer target.
    # All other decks must advance by exactly the elapsed output frames.
    releases = [(prev, row) for prev, row in zip(moves, moves[1:])
                if row["change"]["op"] in ("seek", "end_scrub")]
    assert len(releases) == 8, [row["change"]["op"] for row in moves]
    for observation, (prev, row) in zip(result["drags"], releases, strict=True):
        master, dragged = observation["master"]-1, observation["dragged"]-1
        assert row["board"]["tempo_master"] == master
        assert row["change"]["side"] == dragged
        decks = row["board"]["decks"][:4]
        assert all(not d["playing"] and d["starts"] == 0 for d in row["board"]["decks"][4:])
        assert all(deck["playing"] and deck["starts"] == 1 for deck in decks)
        assert row["change"]["op"] == "end_scrub"
        target = row["change"]["scrub_end"]
        assert abs(decks[dragged]["pos"] - target) <= 0.5 * 2880000 / 174
        if observation["target"] is not None:
            assert abs(target - observation["target"]) <= 1
        for i, deck in enumerate(decks):
            if i != dragged:
                diff = deck["pos"] - prev["board"]["decks"][i]["pos"]
                assert abs(diff - (row["at"] - prev["at"])) < 0.01
        for d in decks:
            phase = (decks[master]["pos"] - d["pos"]) * 174 / 2880000
            assert abs(phase - round(phase)) < 1e-6
    checker = Path("target/release/replay-check.exe").resolve(strict=True)
    subprocess.run([checker, app / "Crate", recording,
                    root / "compare.json"], check=True)
    result["exe_sha256"] = digest((app / "Selecta.exe").read_bytes())
    result["frames"] = info["frames"]
    (root / "verified.json").write_text(json.dumps(result, indent=2) + "\n")
    print("PASS four playing decks, both masters, both surfaces, saved text scale and replay")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(strict=True))
