"""Bake HTDemucs's fixed overlap normalizer into its exported graph.

The pinned graph has a single input shape. The inverse STFT has 340 hops,
and every hop adds the same *constant* 4096 values to a zero array. The
export expresses each update as two identical scatter writes. Folding the
chain at runtime costs several GiB. Sum the exported doubles in the same
order once when packaging. Preserve every learned weight and audio op.

Build tool only. Source, version, license and upstream hash in ORIGINS.md.
"""
from hashlib import sha256
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[1] / "work"
sys.path.insert(0, str(root / "stem-tools"))
import numpy as np
import onnx
from onnx import numpy_helper


SOURCE = "d05c269d0178d2a72ad484b10b11dd370193fc923201c3b27a99f848745db70a"


def prepare():
    folder = root / "StemEngine"
    source = folder / "htdemucs_fp16weights.onnx"
    if sha256(source.read_bytes()).hexdigest() != SOURCE:
        raise ValueError("This rewrite requires the exact supported model")
    model = onnx.load(source, load_external_data=False)
    graph = model.graph
    assert [n.dim_value for n in graph.input[0].type.tensor_type.shape.dim] == [1, 2, 343980]
    operators = {n.name: n for n in graph.node}

    def value(name):
        node = operators["/real_istft/" + name]
        assert node.op_type == "Constant"
        return numpy_helper.to_array(node.attribute[0].t)

    win, step, hops = 4096, 1024, 340
    norm = np.zeros((hops - 1) * step + win, dtype="<f8")
    for i in range(hops):
        block = value(f"Constant_{19 + 25 * i}")
        assert block.dtype == norm.dtype and block.shape == (win,)
        assert value(f"Constant_{16 + 25 * i}").item() == i * step
        assert value(f"Constant_{17 + 25 * i}").item() == i * step + win
        norm[i * step : i * step + win] += block
    trim = win // 2
    norm = np.maximum(norm[trim:-trim], value("Constant_8520")).astype("<f4")
    assert np.isfinite(norm).all() and norm.min() > 0
    divide = operators["/real_istft/Div"]
    assert divide.input[1] == "/real_istft/Cast_1_output_0"
    # Only this divisor changes. Remove precisely the nodes it made orphaned.
    divide.input[1] = "fixed_overlap_normalizer"
    graph.initializer.append(numpy_helper.from_array(norm, divide.input[1]))
    needed = {x.name for x in graph.output}
    keep = []
    for node in reversed(graph.node):
        if not needed.isdisjoint(node.output):
            keep.append(node)
            needed.update(node.input)
    removed = len(graph.node) - len(keep)
    assert not any(n.name.startswith("/real_istft/ScatterND") for n in keep)
    del graph.node[:]
    graph.node.extend(reversed(keep))
    onnx.checker.check_model(model)
    payload = model.SerializeToString(deterministic=True)
    digest = sha256(payload).hexdigest()
    if digest != "2695ac0db46a069085d855d8422ebc4a17717089e1dbccf91181de76b68ab94d":
        raise ValueError("Rebuild with the pinned ONNX tools and model")
    print(f"Folded {removed} fixed operations. {len(keep)} remain. {digest}")
    (folder / "htdemucs_fixed.onnx").write_bytes(payload)


if __name__ == "__main__":
    prepare()
