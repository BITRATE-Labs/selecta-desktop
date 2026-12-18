"""Render an offline quick reference and a blank physical test record.
Requires ReportLab and pypdf only when regenerating the optional document.
"""

import argparse
import json
import re
from io import BytesIO
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen.canvas import Canvas

repo = Path(__file__).resolve().parents[1]
version = json.loads((repo / "package.json").read_text(encoding="utf-8"))["version"]
if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
    raise ValueError("Expected a three-part release version")
ROOT = repo / "outputs" / f"v{version}"
args = argparse.ArgumentParser()
args.add_argument(
    "--preview", action="store_true", help="Write to the project's work folder"
)
args.add_argument("--run", help="Name of the isolated verification directory")
options = args.parse_args()
dest = ROOT / "Equipment"
if options.run:
    if not re.fullmatch(r"[A-Za-z0-9_-]+", options.run):
        args.error("Use a simple verification directory name")
    dest = ROOT.parents[1] / "work" / options.run
elif options.preview:
    dest = ROOT.parents[1] / "work" / "controller-card-0-5"
PDF = dest / "DDJ-FLX10.pdf"
PDF.parent.mkdir(parents=True, exist_ok=True)
# Never overwrite a form in which a DJ may have entered observations.
if PDF.exists():
    raise FileExistsError(
        "Save the existing field record before generating a new blank form."
    )
SPEC = "https://downloads.support.alphatheta.com/software_info/dj-controllers/DDJ-FLX10/DDJ-FLX10_MIDI_Message_List_E1.pdf"
W, H = letter
ink = HexColor("#142A3A")
muted = HexColor("#456174")
teal = HexColor("#006B64")
blue = HexColor("#285E95")
orange = HexColor("#A04810")
wash = HexColor("#EBF5F3")
paper = HexColor("#FFFFFF")
hair = HexColor("#C6D6DD")
fog = HexColor("#F2F6F8")
canvas = Canvas(str(PDF), pagesize=letter, invariant=1, pageCompression=1)
canvas.setTitle("Selecta 0.5 | DDJ-FLX10 quick reference and hardware check")
canvas.setAuthor("Selecta")
form = canvas.acroForm
fields = set()


def line(x1, y1, x2, y2, color=hair, width=0.6):
    canvas.setStrokeColor(color)
    canvas.setLineWidth(width)
    canvas.line(x1, H - y1, x2, H - y2)


def box(x, y, width, height, color, radius=0):
    canvas.setFillColor(color)
    canvas.roundRect(x, H - y - height, width, height, radius, fill=1, stroke=0)


def text(x, y, s, size=10.5, color=ink, bold=False, width=None, align="left"):
    font = "Helvetica-Bold" if bold else "Helvetica"
    canvas.setFont(font, size)
    canvas.setFillColor(color)
    length = canvas.stringWidth(s, font, size)
    if width is not None and length > width:
        raise ValueError(f"{s} is {length:.1f} pt wide, allowed {width:.1f}")
    x -= {"left": 0, "right": length, "center": length / 2}[align]
    if x < 34 or x + length > W - 34:
        raise ValueError("Outside page margins: " + s)
    canvas.drawString(x, H - y, s)


def header(page, section, title, intro):
    for k in range(4):
        line(39 + 6 * k, 38, 43 + 6 * k, 30 - 2.1 * k, teal if k < 2 else blue, 3.2)
    text(71, 37, "SELECTA     /     0.5", 9.5, ink, True)
    text(574, 37, section, 9.5, muted, True, align="right")
    line(38, 51, 574, 51)
    text(38, 86, title, 26, ink, True)
    text(38, 105, intro, 11, muted)
    line(38, 743, 574, 743)
    label = "AlphaTheta DDJ-FLX10 MIDI Message List E1"
    text(38, 761, label, 9, teal, True)
    canvas.linkURL(SPEC, (38, H - 764, 239, H - 750), relative=0, thickness=0)
    text(
        574,
        761,
        f"Selecta    /    DDJ-FLX10                           {page}   /   2",
        9,
        muted,
        align="right",
    )


def section(y, title, note=""):
    text(38, y, title, 15, ink, True)
    if note:
        text(574, y, note, 9.5, muted, True, align="right")


def row(y, title, body):
    text(38, y, title, 10.4, teal, True, 112)
    for n, s in enumerate(body):
        text(160, y + n * 13, s, 10.3, ink, width=414)


header(
    1,
    "QUICK REFERENCE",
    "First mix on the DDJ-FLX10",
    "Use the regular ZIP for this demo. The installed app uses your tracks. Practice keeps MIDI ports closed.",
)
section(138, "Before you press Play")
row(
    160,
    "01   Connect",
    [
        "Select your USB input on the mixer. Open File > Controller settings.",
        "Look for Input + lights. Use MIDI ports to choose a named pair if needed.",
    ],
)
row(
    198,
    "02   Route audio",
    [
        "Start low. In Audio choose WASAPI, or inspect an installed ASIO driver.",
        "Select separate master and headphone pairs. Check cue with the fader shut.",
    ],
)
row(
    236,
    "03   Set the jog",
    [
        "Pause offline and stop recording. Open Controller setup and jog",
        "sensitivity. Click Measure a turn, rotate one wheel once, then click Use turn.",
    ],
)
row(
    274,
    "04   Load",
    [
        "Turn Browse to highlight a track. Back switches between playlists and tracks.",
        "Press Browse to enter a playlist or load a track. Hold Cue to preview.",
    ],
)

line(38, 305, 574, 305)
section(334, "Beat Jump", "PAGE 1     /     BEATS")
for slot, beats in enumerate([1, 1, 4, 4, 16, 16, 64, 64]):
    x, y = 38 + (slot % 4) * 136, 348 + (slot // 4) * 40
    back = slot % 2 == 0
    tint = blue if back else teal
    box(x, y, 128, 34, HexColor("#EBF2FB") if back else wash, 4)
    text(x + 14, y + 21, "BACK" if back else "AHEAD", 9, tint, True)
    text(
        x + 113,
        y + 23,
        ("-" if back else "+") + str(beats),
        17,
        tint,
        True,
        align="right",
    )
text(
    38,
    442,
    "Shift reverses a jump. Page 2 pairs 2, 8, 32 and 128 beats. Use the sliders icon to edit each pad.",
)
text(
    38,
    457,
    "In Controller settings, open Check controls. Select Beat Jump and tap all eight pads with the decks idle.",
    color=muted,
)

line(38, 474, 574, 474)
section(502, "Hear the double", "GLASS ORCHARD  +  DAYBREAK WIRE     /     174 BPM")
text(
    38,
    522,
    "Click the arrows by Demo crate. Raise fader 1. Close fader 2, cut Low on 2 and cue it. Play deck 1.",
)
text(
    38,
    537,
    "With 16 bars to deck 1's drop, press Play on deck 2. Listen for its first kick only in headphones.",
)
x0, step = 124, 450 / 48
for i, label in enumerate(["Deck 1", "Deck 2"]):
    y = 568 + 24 * i
    text(38, y + 11.5, label, 10, ink, True)
    box(x0, y, step * 48, 16, fog, 2)
    if i == 0:
        box(x0, y, step * 48, 16, teal, 2)
        text(x0 + 8, y + 11.4, "MASTER", 8.5, paper, True)
    else:
        box(x0 + step * 16, y, step * 16, 16, HexColor("#DDEAF9"), 2)
        text(x0 + step * 16 + 8, y + 11.4, "HEADPHONES", 8.5, blue, True)
        for at, size in [(32, 8), (44, 4)]:
            box(x0 + step * at, y, step * size, 16, orange, 2)
            text(
                x0 + step * (at + size / 2),
                y + 11.4,
                str(size),
                9,
                paper,
                True,
                align="center",
            )
for at, label in [
    (0, "START"),
    (16, "PLAY 2"),
    (32, "SWAP"),
    (40, "CUT"),
    (44, "IN"),
    (48, "END"),
]:
    x = x0 + step * at
    text(
        x,
        561,
        label,
        8.5,
        muted,
        True,
        align="left" if at == 0 else "right" if at == 48 else "center",
    )
    line(x, 565, x, 611, hair, 0.7)
text(
    38,
    629,
    "At the drops, raise fader 2 and swap the lows. After eight bars, close fader 2 for four bars. Reopen",
)
text(
    38,
    644,
    "it for four more, then pause deck 2. In Recordings, select the example and choose Review.",
)
box(38, 666, 536, 59, wash, 5)
text(
    51,
    686,
    "PARTS   /   Shift + channel Cue sets the three EQ knobs to Vocal, Inst and Drums.",
    10.2,
    teal,
    True,
    507,
)
text(
    51,
    702,
    "Shift + double-tap a part to move it between layers 1 and 3 or 2 and 4. Set the receiving fader first.",
    10.2,
    ink,
    width=507,
)
text(
    51,
    715,
    "Shift + Deck Select links both layers. Shift + Browse copies the opposite deck here, paused.",
    10.2,
    ink,
    width=507,
)
canvas.showPage()


def field(name, x, y, width, height=20, multi=False):
    assert name not in fields
    fields.add(name)
    form.textfield(
        name=name,
        tooltip=name.replace("_", " "),
        x=x,
        y=H - y - height,
        width=width,
        height=height,
        borderWidth=0.6,
        borderColor=hair,
        fillColor=paper,
        textColor=ink,
        fieldFlags="multiline" if multi else "",
        fontSize=10.5,
        maxlen=190 if multi else int(width / 6),
    )


header(
    2,
    "PHYSICAL TEST RECORD",
    "Check it on your hardware",
    "All physical checks start blank. Save your own copy for each setup. Start at low volume.",
)
for x, name, width in [
    (38, "Test date", 95),
    (145, "Controller and firmware", 202),
    (359, "Audio device and driver", 215),
]:
    text(x, 131, name, 9.5, muted, True)
    field(name.replace(" ", "_"), x, 137, width)
for x, name, width in [
    (38, "Master pair", 95),
    (145, "Cue pair", 95),
    (252, "Sample rate", 95),
    (359, "Buffer size", 92),
    (463, "Jog counts", 111),
]:
    text(x, 175, name, 9.5, muted, True)
    field(name.replace(" ", "_"), x, 181, width)

section(230, "What happened on the device?")
choices = [("Pass", 497, teal), ("Fail", 545, orange)]
for value, x, color in choices:
    text(x, 230, value, 10, color, True, align="center")
line(38, 240, 574, 240)
checks = [
    (
        "USB",
        "Select each deck layer. Check Last control, the deck number and",
        "the jog display. Unplug while holding Cue. The preview should stop.",
    ),
    (
        "Transport",
        "Hold Cue, tap Play, then release Cue. Listen for one attack.",
        "Try the rim, top touch, reverse, slip and a manual loop.",
    ),
    (
        "Beat Jump",
        "Test the eight jumps on page 1. Hold Shift and repeat. Swap",
        "layers. Edit one pad on page 2, then reopen and check it.",
    ),
    (
        "Mixer",
        "Move each trim, EQ, fader and Color knob. Test the crossfader",
        "assignments. Replace one fader with Learn and try the old one.",
    ),
    (
        "Parts",
        "Move Drums to the other layer. Start with both faders open.",
        "Verify the sum, Part EQ, dual jumps and a protected live deck.",
    ),
    (
        "Inputs",
        "Check separate ASIO pairs, booth, line, mic and talkover.",
        "Avoid returns. Confirm mic mute after a controller disconnect.",
    ),
    (
        "Effects",
        "Run the six Color choices and return to center. Try the 14 Beat FX",
        "positions. Selecting Mic should prevent a new send to a deck.",
    ),
    (
        "Feedback",
        "Check cue lamps, pad colors, meters, play lights and elapsed time.",
        "Compare the jog angle, tempo, key and remaining time with the app.",
    ),
    (
        "Cue isolation",
        "With 2 closed and cued, record both outputs. Disconnect each",
        "device in turn. Deck 2 must never reach the master.",
    ),
    (
        "Two computers",
        "Play with a friend. Each of you can record your own master.",
        "Check both recordings, reconnect and listen for any extra attack.",
    ),
]
for i, (name, first, second) in enumerate(checks):
    y = 240 + i * 32.8
    if i % 2 == 0:
        box(38, y, 536, 32.8, fog)
    text(45, y + 20, name, 9.7, ink, True, 89)
    text(137, y + 13, first, 9.65, ink, width=333)
    text(137, y + 25, second, 9.65, ink, width=333)
    tag = "Check_" + name.replace(" ", "_")
    fields.add(tag)
    for value, x, color in choices:
        form.radio(
            name=tag,
            tooltip=name,
            value=value,
            selected=False,
            x=x - 6,
            y=H - y - 22.4,
            size=12,
            borderWidth=0.8,
            borderColor=muted,
            textColor=color,
            fillColor=paper,
            fieldFlags="radio",
        )
line(38, 568, 574, 568)
section(595, "Play to headphones", "100 WARM PRESSES")
text(
    38,
    614,
    "Use the separate press log and a common clock for contact and audio. Aim for 95 within 20 ms",
    10.3,
)
text(
    38,
    627,
    "with no missed kicks. Report the slowest measured press. Keep missed kicks separate.",
    10.3,
)
for x, name, width in [
    (38, "Within 20 ms", 91),
    (142, "Slowest (ms)", 92),
    (247, "Missed kicks", 91),
    (351, "Recording computer", 223),
]:
    text(x, 646, name, 9.5, muted, True)
    field(name.replace(" ", "_").replace("(", "").replace(")", ""), x, 651, width)
text(38, 689, "Notes, problem beat or missed control", 9.5, muted, True)
field("Notes", 38, 695, 536, 34, True)
canvas.showPage()
canvas.save()

reader = PdfReader(PDF)
assert len(reader.pages) == 2
format_fields = reader.get_fields()
assert set(format_fields) == fields
assert all(f.get("/V") in [None, "", "/Off"] for f in format_fields.values())
assert all(p.mediabox.width == W and p.mediabox.height == H for p in reader.pages)
front = reader.pages[0].extract_text()
assert "HEADPHONES" in front and "Recordings" in front
assert "File > Controller settings" in front and "Demo crate" in front
assert "Slowest (ms)" in reader.pages[1].extract_text()
assert sum(bool(val.get("/FT") == "/Btn") for val in format_fields.values()) == 10
print(
    f"Two printable pages. {len(fields)} blank fields, including 10 pass/fail groups."
)

# Round-trip a disposable in-memory response. Never persist a hardware result.
writer = PdfWriter(clone_from=reader)
trial = {
    "Notes": "In-memory test",
    "Check_Beat_Jump": "/Pass",
    "Check_Feedback": "/Fail",
}
writer.update_page_form_field_values(writer.pages[1], trial, auto_regenerate=False)
buffer = BytesIO()
writer.write(buffer)
filled = PdfReader(buffer).get_fields()
assert all(filled[k]["/V"] == v for k, v in trial.items())
assert all(
    f.get("/V") in [None, "", "/Off"] for f in PdfReader(PDF).get_fields().values()
)
print("Verified both choices and text in memory. All saved fields remain blank.")
