"""Read only an isolated, explicitly launched Selecta test window by PID."""

import ctypes as C
from ctypes import wintypes as W
from pathlib import Path
import struct
import sys
import time
import zlib

api = C.WinDLL("user32", use_last_error=True)
gdi = C.WinDLL("gdi32", use_last_error=True)
api.SetProcessDPIAware()


def func(lib, name, res, *args):
    f = getattr(lib, name)
    f.argtypes = args
    f.restype = res
    return f


PTR = W.HANDLE
uint = W.UINT
integer = C.c_int
cb = C.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)
getpid = func(api, "GetWindowThreadProcessId", W.DWORD, W.HWND, C.POINTER(W.DWORD))
gettitle = func(api, "GetWindowTextW", integer, W.HWND, W.LPWSTR, integer)
rect = func(api, "GetClientRect", W.BOOL, W.HWND, C.POINTER(W.RECT))
getdc = func(api, "GetDC", PTR, W.HWND)
freedc = func(api, "ReleaseDC", integer, W.HWND, PTR)
newdc = func(gdi, "CreateCompatibleDC", PTR, PTR)
bitmap = func(gdi, "CreateCompatibleBitmap", PTR, PTR, integer, integer)
select = func(gdi, "SelectObject", PTR, PTR, PTR)
freeobj = func(gdi, "DeleteObject", W.BOOL, PTR)
deldc = func(gdi, "DeleteDC", W.BOOL, PTR)
capture = func(api, "PrintWindow", W.BOOL, W.HWND, PTR, uint)
getbits = func(
    gdi, "GetDIBits", integer, PTR, PTR, uint, uint, C.c_void_p, C.c_void_p, uint
)


class Info(C.Structure):
    _fields_ = [
        ("size", W.DWORD),
        ("width", W.LONG),
        ("height", W.LONG),
        ("planes", W.WORD),
        ("depth", W.WORD),
        ("reserved", W.DWORD * 6),
    ]


def window(pid):
    result = []

    @cb
    def visit(h, arg):
        p = W.DWORD()
        getpid(h, C.byref(p))
        if p.value == pid:
            title = C.create_unicode_buffer(160)
            gettitle(h, title, 160)
            if title.value.endswith(" | isolated rehearsal") and title.value.startswith(("Selecta", "Second Rise")):
                result.append(h)
        return True

    api.EnumWindows(visit, 0)
    return result[0] if result else None


def encode_window(width, height, bgra):
    """Convert the top-down DIB to opaque RGB, without a subprocess in the live test."""
    pixels = width * height
    if width <= 0 or height <= 0 or len(bgra) != pixels * 4:
        raise ValueError("Unexpected window size")
    rgb = bytearray(pixels * 3)
    for i in range(3):
        rgb[i::3] = bgra[2 - i::4]
    stride = width * 3
    view = memoryview(rgb)
    rows = bytearray((stride + 1) * height)
    # Each row starts with PNG's zero filter byte.
    for row in range(height):
        start = row * stride
        offset = start + row + 1
        rows[offset:offset + stride] = view[start:start + stride]

    def chunk(kind, data):
        crc = zlib.crc32(data, zlib.crc32(kind))
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", crc)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
            + chunk(b"IDAT", zlib.compress(rows, 4)) + chunk(b"IEND", b""))


def picture(proc, path):
    h = window(proc.pid)
    if not h or proc.poll() is not None:
        return False
    area = W.RECT()
    assert rect(h, C.byref(area))
    w, y = area.right, area.bottom
    dc = getdc(h)
    mem = newdc(dc)
    bmp = bitmap(dc, w, y)
    prev = select(mem, bmp)
    data = C.create_string_buffer(w * y * 4)
    info = Info(C.sizeof(Info), w, -y, 1, 32)
    try:
        owner = W.DWORD()
        getpid(h, C.byref(owner))
        if owner.value != proc.pid or not capture(h, mem, 3):
            return False
        select(mem, prev)
        if getbits(mem, bmp, 0, y, data, C.byref(info), 0) != y:
            return False
    finally:
        select(mem, prev)
        freeobj(bmp)
        deldc(mem)
        freedc(h, dc)
    with path.open("xb") as target:
        target.write(encode_window(w, y, data.raw))
    return True


def owned(pid, part):
    """The visible top-level window of one process whose title contains `part`."""
    result = []

    @cb
    def visit(h, arg):
        p = W.DWORD()
        getpid(h, C.byref(p))
        if p.value == pid and api.IsWindowVisible(W.HWND(h)):
            title = C.create_unicode_buffer(300)
            gettitle(h, title, 300)
            if part in title.value:
                result.append((h, title.value))
        return True

    api.EnumWindows(visit, 0)
    return result[0] if result else (None, "")


def scene(pid, part, path):
    """The main window at 1440 x 900 display units with the owned window in
    its middle, frames included, both as Windows draws them. Works behind
    other windows. A scaled display gives a larger picture."""
    main, _ = owned(pid, "isolated rehearsal")
    dpi = api.GetDpiForWindow(W.HWND(main))
    api.SetWindowPos(
        W.HWND(main), None, 0, 0, 1440 * dpi // 96, 900 * dpi // 96, 0x0016
    )
    time.sleep(0.6)
    canvas = None
    for h in (main, owned(pid, part)[0]):
        box = W.RECT()
        api.GetWindowRect(W.HWND(h), C.byref(box))
        w, y = box.right - box.left, box.bottom - box.top
        dc = getdc(h)
        mem = newdc(dc)
        bmp = bitmap(dc, w, y)
        prev = select(mem, bmp)
        data = C.create_string_buffer(w * y * 4)
        info = Info(C.sizeof(Info), w, -y, 1, 32)
        assert capture(h, mem, 2)
        select(mem, prev)
        assert getbits(mem, bmp, 0, y, data, C.byref(info), 0) == y
        freeobj(bmp)
        deldc(mem)
        freedc(h, dc)
        if canvas is None:
            canvas, width, height = bytearray(data.raw), w, y
            continue
        # The invisible resize border prints black. Leave it out.
        edge = 8 * dpi // 96
        for row in range(min(y - edge, height)):
            left = (width - w) // 2
            at = (((height - y) // 2 + row) * width + left + edge) * 4
            if at >= 0:
                canvas[at:at + (w - 2 * edge) * 4] = data.raw[
                    (row * w + edge) * 4:((row + 1) * w - edge) * 4
                ]
    path.write_bytes(encode_window(width, height, bytes(canvas)))


# python Tests/lab_window.py <pid> <part of title> title|close|<picture.png>
# For a check that isn't in Python. `close` is what the X button sends.
if __name__ == "__main__":
    pid, part, action = int(sys.argv[1]), sys.argv[2], sys.argv[3]
    handle, name = owned(pid, part)
    if action == "close" and handle:
        api.PostMessageW(W.HWND(handle), 0x0010, 0, 0)
    elif action.endswith(".png"):
        scene(pid, part, Path(action))
    sys.stdout.buffer.write(name.encode("utf8"))
