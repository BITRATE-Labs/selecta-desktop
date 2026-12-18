"""Default app under test, isolated by the locally built version."""
import json
from pathlib import Path
import re
import subprocess

version = json.loads((Path(__file__).resolve().parents[1] / "package.json").read_text(encoding="utf-8"))["version"]
if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
    raise ValueError("Expected a three-part release version")
APP_PATH = f"outputs/v{version}/Selecta"


def app_argument(path):
    """Report the build actually used, including isolated development builds."""
    path = Path(path)
    if path.is_relative_to(Path.cwd()):
        path = path.relative_to(Path.cwd())
    return subprocess.list2cmdline([path.as_posix()])
