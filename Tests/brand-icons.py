"""Check the actual taskbar resources, the test window and the built web tab."""

from pathlib import Path
import ctypes as C
import re
import sys

import room_lab
from lab_window import api, func, gdi, integer, window, W, PTR, uint, freeobj


class IconInfo(C.Structure):
    _fields_ = [
        ("isIcon", W.BOOL), ("x", W.DWORD), ("y", W.DWORD),
        ("mask", PTR), ("color", PTR),
    ]


class Bitmap(C.Structure):
    _fields_ = [
        ("type", W.LONG), ("width", W.LONG), ("height", W.LONG),
        ("stride", W.LONG), ("planes", W.WORD), ("bits", W.WORD), ("data", PTR),
    ]


describe = func(api, "GetIconInfo", W.BOOL, PTR, C.POINTER(IconInfo))
meta = func(gdi, "GetObjectW", integer, PTR, integer, PTR)
pixels = func(gdi, "GetBitmapBits", W.LONG, PTR, W.LONG, PTR)
destroy = func(api, "DestroyIcon", W.BOOL, PTR)
message = func(api, "SendMessageW", PTR, W.HWND, uint, W.WPARAM, W.LPARAM)
icon_class = func(api, "GetClassLongPtrW", PTR, W.HWND, integer)
extract = func(C.WinDLL("shell32"), "ExtractIconExW", uint, W.LPCWSTR, integer, PTR, PTR, uint)
root = Path(__file__).resolve().parents[1]
web = root / "dist"
palette = ["2855cf", "995fff", "e28bff", "538bff"]


def verify(label, handle):
    info, bm = IconInfo(), Bitmap()
    assert handle and describe(handle, C.byref(info)), label
    try:
        assert meta(info.color, C.sizeof(bm), C.byref(bm))
        assert bm.width == bm.height and bm.bits == 32
        buf = C.create_string_buffer(bm.height * bm.stride)
        assert pixels(info.color, len(buf), buf) == len(buf)
        rgba = buf.raw
        centers = []
        for rgb in palette:
            bgr = bytes.fromhex(rgb)[::-1]
            x = [i // 4 % bm.width for i in range(0, len(rgba), 4)
                 if rgba[i+3] >= 245 and all(abs(rgba[i+c]-bgr[c]) < 12 for c in range(3))]
            assert x, (label, bm.width, rgb)
            centers.append(round(sum(x) / len(x), 2))
        assert sorted(set(centers)) == centers, (label, centers)
        print(label, bm.width, "bar centers", centers, flush=True)
    finally:
        freeobj(info.mask)
        freeobj(info.color)


def inspect(process, path):
    if path.stem == "empty":
        h = window(process.pid)
        if not h:
            return False
        # Use only handles owned by the isolated child.
        for kind, key in ((0, -34), (1, -14)):
            verify("window" + str(kind), message(h, 0x7F, kind, 0) or icon_class(h, key))
    return picture(process, path)


if __name__ == "__main__":
    app, output = (Path(p).resolve() for p in sys.argv[1:])
    output.mkdir(parents=True, exist_ok=False)
    tab = re.search(r'<link rel="icon" href="([^"]+)"', (web / "index.html").read_text())
    assert tab
    svg = (web / tab[1].lstrip("/")).read_bytes()
    assert svg == (root / "src/selecta.svg").read_bytes()
    assert all(code.encode() in svg.lower() for code in palette)
    print("Browser tab matches the title bar", flush=True)
    big, small = PTR(), PTR()
    assert extract(str(app / "Selecta.exe"), 0, C.byref(big), C.byref(small), 1)
    for name, icon in (("exe-big", big), ("exe-small", small)):
        try:
            verify(name, icon)
        finally:
            destroy(icon)
    picture = room_lab.picture
    room_lab.picture = inspect
    room_lab.run_desktops(output, app, ["empty"], "auto", {"empty":"empty", "devices":"empty"}, timeout=50)
