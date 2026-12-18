"""Generated library export. The only inputs are test-owned local WAVs."""

import math
import struct
import wave
from xml.etree import ElementTree as ET


def fixture(root, update):
    assert root.name == "collection"
    audio = root / "Input"
    exports = root / "Imports"
    audio.mkdir(exist_ok=True, parents=True)
    exports.mkdir(exist_ok=True)
    rate = 48000
    uris = []
    for i, hz in enumerate([124, 253, 445, 614]):
        path = audio / f"Halo café {i}.wav"
        if not update and i != 3:
            assert not path.exists()
            with wave.open(str(path), "wb") as handle:
                handle.setparams((1, 2, rate, 0, "NONE", "generated"))
                second = b"".join(
                    struct.pack("<h", round(5800 * math.sin(math.tau * hz * n / rate)))
                    for n in range(rate)
                )
                handle.writeframes(second * 36)
        uris.append(path.as_uri().replace("file:///", "file://localhost/"))
    dj = ET.Element("DJ_PLAYLISTS", Version="1.0.0")
    ET.SubElement(dj, "PRODUCT", Name="Selecta Lab fixture", Version="1")
    data = ET.SubElement(dj, "COLLECTION", Entries="4")
    for i, title in enumerate(["Echo Glass", "Slow bright", "Blush", "Black cab"]):
        item = ET.SubElement(
            data,
            "TRACK",
            TrackID=str(40 + i),
            Name=title,
            Artist="Frost & Light ensemble" if update and i == 0 else "Frost & Light",
            Album="Ocean floor",
            AverageBpm="174.00",
            Tonality="Am" if update and i == 0 else "Dm",
            Genre="Test tones",
            DateAdded="2000-01-02",
            TotalTime="36",
            PlayCount=str((51 if update else 42) if i == 0 else 4 * i),
            Location=uris[i],
        )
        ET.SubElement(item, "TEMPO", Inizio="0.0", Bpm="174", Battito="1", Metro="4/4")
        if i == 0:
            ET.SubElement(
                item,
                "POSITION_MARK",
                Name="Start",
                Type="3",
                Start="5" if update else "1",
                Num="-1",
            )
            ET.SubElement(
                item,
                "POSITION_MARK",
                Name="Shade",
                Type="0",
                Start="4" if update else "2",
                Num="0",
            )
            ET.SubElement(
                item,
                "POSITION_MARK",
                Name="Garden",
                Type="0",
                Start="8" if update else "3",
                Num="1",
            )
            if update:
                ET.SubElement(
                    item,
                    "POSITION_MARK",
                    Name="New point",
                    Type="0",
                    Start="9",
                    Num="2",
                )
            ET.SubElement(
                item,
                "POSITION_MARK",
                Name="Bridge",
                Type="4",
                Start="10",
                End="12",
                Num="3",
            )
    playlists = ET.SubElement(dj, "PLAYLISTS")
    parent = ET.SubElement(playlists, "NODE", Name="ROOT", Type="0", Count="2")
    folder = ET.SubElement(parent, "NODE", Name="Basement", Type="0", Count="1")
    listed = ET.SubElement(
        folder, "NODE", Name="Night bus", Type="1", KeyType="0", Entries="4"
    )
    for ref in (40, 42, 43, 99):
        ET.SubElement(listed, "TRACK", Key=str(ref))
    url_list = ET.SubElement(
        parent, "NODE", Name="Coming up", Type="1", KeyType="1", Entries="2"
    )
    for index in [2, 1]:
        ET.SubElement(url_list, "TRACK", Key=uris[index])
    path = exports / "rekordbox.xml"
    assert path.exists() == update
    ET.ElementTree(dj).write(path, encoding="utf-8", xml_declaration=True)
