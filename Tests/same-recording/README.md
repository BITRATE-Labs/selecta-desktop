# Same recording

This judges any method that says which files hold the same recording. The music, the lists and every result stay in a folder outside this repository.

Four levels, never mixed up:

| Level | Meaning | What Selecta may do |
| --- | --- | --- |
| A | Same audio, every sample | Link without asking |
| B | Same recording in another encoding: lossy, resampled, louder or quieter, other silence at the ends, mild limiting, a rip or a stream capture | Link without asking when the evidence is overwhelming |
| C | Another version of the song: extended, radio edit, remix, VIP, instrumental, another speed or key | Suggest, and say what differs |
| D | Different | Nothing |

A wrong link plays the wrong track or moves cues to the wrong place, so false links count for more than missed ones. A link at level B must also say where each moment went, to about a millisecond, or decline to carry cues.

## What a method gets and writes

It gets `files.tsv`, one `id<TAB>path` per line, in one go, so it can build an index. The ids mean nothing. It may read tags and audio. A method that looks at the path cheats.

It writes one JSON object per line for each pair it has something to say about:

~~~json
{"a": "f1", "b": "f2", "link": "same", "offset": 1.25, "rate": 1}
{"a": "f1", "b": "f3", "link": "same", "segments": [[0, 61.2, 0, 1], [61.7, 240, -0.5, 1]]}
{"a": "f1", "b": "f4", "link": "same"}
{"a": "f1", "b": "f5", "link": "version"}
~~~

A moment at `t` seconds in `a` is at `offset + rate * t` in `b`, on each file's own clock. A copy that plays 0.1 percent fast has a rate of 1 / 1.001. `segments` are `[from, to, offset, rate]` in `a`. A `same` link without either declines to carry cues. A pair that isn't listed was not linked. `version` is a suggestion.

## Run it

~~~powershell
$bench = 'path/to/bench'
python -B Tests/same-recording/score.py test
python -B Tests/same-recording/score.py run $bench quick my-method.exe '{files}' '{out}'
python -B Tests/same-recording/score.py run $bench tune my-method.exe '{files}' '{out}'
python -B Tests/same-recording/score.py --open "final check of method 3" run $bench held-out my-method.exe '{files}' '{out}'
~~~

`quick` is a small part of `tune`. `tune-wide` and `held-out-wide` add many undamaged files, for a tighter bound on false links. Choose thresholds on the tuning sets only. Each look at a held-out set needs a reason and is logged, because every look spends some of its worth.

What Selecta does, as four methods. `alike` is how the library finds other copies:

~~~powershell
cargo build --release --locked --offline -p selecta-engine --example same-recording
same-recording.exe alike '{files}' '{out}'      # fingerprints, then the waveform
same-recording.exe exact '{files}' '{out}'      # the exact decoded sound
same-recording.exe aligned '{files}' '{out}'    # the Beatport list's comparison, without its tag check
node Tests/same-recording/strict-tags.mjs '{files}' '{out}' path/to/same-recording.exe
~~~

`alike` writes `differs` for a version: what differs, from and to in seconds of `a`, and by how much. `aligned` decodes every file and compares all pairs of near equal length, so keep it to `quick`, or leave it running in the background.

## Reading the score

- **False links per million** counts pairs of recordings, not pairs of files. Copies of one recording fail together, so counting them would flatter a method. The 95% bound treats pairs as independent, which they aren't quite. The line on recordings touched is the more careful bound.
- **Hard pairs** are known other versions, and known different tracks that share a title, samples or loops. A low rate over millions of unrelated pairs says little about them.
- **Cues** are right within 1 ms, near within 10 ms and wrong beyond that, at the worst moment of the track.
- Pairs whose label is uncertain count for nothing either way, but a link there is reported. These are mostly new masters, clean edits and re-releases under the same name, so many links there are a warning about the method.
- Read every line of the `.review.jsonl` file. If a "false" link turns out to be the same recording, the list is wrong: add the evidence, correct it and lock it again.

## The lists

`files.jsonl` has `id`, `path`, `recording` and `sets`. `links.jsonl` has the true links: `a`, `b`, `level`, `type`, `segments` and `wobble`, the seconds by which the truth itself may be off. `relations.jsonl` has pairs of recordings: `a`, `b`, `label` (`version`, `different` or `uncertain`) and `kind`. Two recordings without a relation are different. `score.py lock` fixes the three lists by their hashes.
