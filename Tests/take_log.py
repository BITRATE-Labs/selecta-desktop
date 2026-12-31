"""Read a recording's logs, compressed or as older versions wrote them."""

import gzip
import json


def log_text(path):
    """`path` names the log without .gz."""
    packed = path.with_name(path.name + ".gz")
    if packed.is_file():
        return gzip.decompress(packed.read_bytes()).decode("utf-8")
    return path.read_text(encoding="utf-8")


def log_rows(path):
    return [json.loads(line) for line in log_text(path).splitlines()]
