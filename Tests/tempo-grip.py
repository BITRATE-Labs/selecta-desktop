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
    assert result["text"]["shortcuts"] == 6
    assert len(result["drags"]) == 8
    recording, = (root / "grip" / "Takes").iterdir()
    info = read(recording / "take.json")
    assert info["version"] == 5 and info["wav"] and info["replay"]
    moves = [json.loads(line) for line in (recording / "moves.jsonl").read_text().splitlines()]
    # Check the recorded control state independently from the UI snapshots.
    # A dragged master must land exactly where the pointer was released.
    # An untouched master can only have advanced by elapsed output frames.
    releases = [(prev, row) for prev, row in zip(moves, moves[1:])
                if row["change"]["op"] in ("seek", "end_scrub")]
    assert len(releases) == 8, [row["change"]["op"] for row in moves]
    for observation, (prev, row) in zip(result["drags"], releases, strict=True):
        master, dragged = observation["master"]-1, observation["dragged"]-1
        assert row["board"]["tempo_master"] == master
        assert row["change"]["side"] == dragged
        decks = row["board"]["decks"]
        assert all(deck["playing"] and deck["starts"] == 1 for deck in decks)
        if observation["target"] is not None:
            assert abs(row["change"]["value"] - observation["target"]) <= 1
            if dragged == master:
                assert decks[master]["pos"] == row["change"]["value"]
        if master != dragged:
            diff = decks[master]["pos"] - prev["board"]["decks"][master]["pos"]
            assert abs(diff - (row["at"] - prev["at"])) < 0.01
        for d in decks:
            phase = (decks[master]["pos"] - d["pos"]) * 174 / 2880000
            assert abs(phase - round(phase)) < 1e-6
    subprocess.run(["target/release/replay-check.exe", app / "Crate", recording,
                    root / "compare.json"], check=True)
    result["exe_sha256"] = digest((app / "Selecta.exe").read_bytes())
    result["frames"] = info["frames"]
    (root / "verified.json").write_text(json.dumps(result, indent=2) + "\n")
    print("PASS four playing decks, both masters, both surfaces, saved text scale and replay")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(strict=True))
