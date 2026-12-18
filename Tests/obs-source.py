"""Optional, headless OBS 32 check. Only the Rust test supplies the temporary input.
No frontend, scene collection, monitoring device, profile, stream or recording.
See obsproject/obs-studio 32.0.4, libobs/obs.h and media-io/audio-io.h.
"""
from array import array
import ctypes as c
import json
import os
from pathlib import Path
import re
import sys
from threading import Event


ptr, string, boolean = c.c_void_p, c.c_char_p, c.c_bool


class AudioInfo(c.Structure):
    _fields_ = [("samples_per_sec", c.c_uint32), ("speakers", c.c_int)]


class AudioData(c.Structure):
    _fields_ = [("planes", ptr * 8), ("frames", c.c_uint32), ("timestamp", c.c_uint64)]


Capture = c.CFUNCTYPE(None, ptr, ptr, c.POINTER(AudioData), boolean)


def receive(obs, scratch, url):
    def api(name, result, *args):
        f = getattr(obs, "obs_" + name)
        f.restype, f.argtypes = result, args
        return f

    assert api("get_version", c.c_uint32)() >> 24 == 32
    assert api("startup", boolean, string, string, ptr)(b"en-US", bytes(scratch), None)
    try:
        assert api("reset_audio", boolean, ptr)(c.byref(AudioInfo(48000, 2)))
        print("Loading OBS FFmpeg module", file=sys.stderr, flush=True)
        plugin = ptr()
        status = api("open_module", c.c_int, ptr, string, string)(
            c.byref(plugin), (base / "obs-plugins/64bit/obs-ffmpeg.dll").as_posix().encode(),
            (base / "data/obs-plugins/obs-ffmpeg").as_posix().encode())
        assert status == 0 and api("init_module", boolean, ptr)(plugin), status
        print("OBS FFmpeg module ready. Opening private source.", file=sys.stderr, flush=True)
        settings = api("data_create", ptr)()
        api("data_set_bool", None, ptr, string, boolean)(settings, b"is_local_file", False)
        set_text = api("data_set_string", None, ptr, string, string)
        set_text(settings, b"input", url.encode("ascii"))
        set_text(settings, b"input_format", b"wav")
        # There is no graphics thread to deliver an activation event.
        api("data_set_bool", None, ptr, string, boolean)(settings, b"restart_on_activate", False)
        set_text(settings, b"ffmpeg_options", b"probesize=64 analyzeduration=10000")
        source = api("source_create_private", ptr, string, string, ptr)(
            b"ffmpeg_source", b"Generated stereo test", settings)
        api("data_release", None, ptr)(settings)
        assert source
        signal, captured = Event(), bytearray()
        packets = []

        @Capture
        def read(_user, _source, data, muted):
            if len(packets) < 3:
                packets.append((data.contents.frames, muted, bool(data.contents.planes[0]), bool(data.contents.planes[1])))
            if signal.is_set() or muted:
                return
            buf = data.contents
            if 0 < buf.frames <= 48000 and all(buf.planes[:2]):
                n = buf.frames
                stereo = array("f", [0.]) * (2 * n)
                for ch in (0, 1):
                    stereo[ch::2] = array("f", c.string_at(buf.planes[ch], n * 4))
                captured.extend(stereo.tobytes())
                if len(captured) >= 19200 * 8:
                    signal.set()

        api("source_add_audio_capture_callback", None, ptr, Capture, ptr)(source, read, None)
        api("source_inc_showing", None, ptr)(source)
        api("source_inc_active", None, ptr)(source)
        try:
            if not signal.wait(11):
                state = api("source_media_get_state", c.c_int, ptr)(source)
                active = api("source_active", boolean, ptr)(source)
                shown = api("source_showing", boolean, ptr)(source)
                raise AssertionError(f"Media Source: active={active}, shown={shown}, state={state}, packets={packets}")
            (scratch / "obs.f32").write_bytes(captured)
            print(f"Media Source delivered {len(captured) // 8} frames. Closing the private source.", file=sys.stderr, flush=True)
        finally:
            api("source_remove_audio_capture_callback", None, ptr, Capture, ptr)(source, read, None)
            api("source_dec_active", None, ptr)(source)
            api("source_dec_showing", None, ptr)(source)
            api("source_release", None, ptr)(source)
    finally:
        api("shutdown", None)()


if __name__ == "__main__":
    scratch = Path(sys.argv[1]).resolve(strict=True)
    assert Path(os.environ["APPDATA"]).resolve() == scratch
    assert Path(os.environ["LOCALAPPDATA"]).resolve() == scratch
    port, token = json.loads((scratch / "obs-local.json").read_text())
    assert 1024 <= port <= 65535 and re.fullmatch("[a-f0-9]{32}", token)
    base = Path(os.environ["ProgramFiles"]) / "obs-studio"
    binaries = base / "bin/64bit"
    c.windll.kernel32.SetErrorMode(0x8003)
    # libobs opens plugins with LoadLibraryW. Restrict its lookup to the
    # registered and system directories in this one test process.
    assert c.windll.kernel32.SetDefaultDllDirectories(0x1000)
    with os.add_dll_directory(str(binaries)):
        receive(c.CDLL(str(binaries / "obs.dll")), scratch,
                f"http://127.0.0.1:{port}/{token}/master.wav")
