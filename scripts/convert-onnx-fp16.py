import sys
import os
import warnings
import onnx
from onnxconverter_common import float16

def main():
    if len(sys.argv) < 3:
        print("Usage: convert-onnx-fp16.py <input.onnx> <output.onnx>", file=sys.stderr)
        sys.exit(2)
    src, dst = sys.argv[1], sys.argv[2]
    model = onnx.load(src)
    # Keep normalization ops in FP32 to prevent NaN/drift; omit Softmax (graph output)
    # to avoid onnxconverter_common remove_unnecessary_cast_node ValueError.
    block_list = sorted(set(list(float16.DEFAULT_OP_BLOCK_LIST) + [
        "LayerNormalization",
        "MeanVarianceNormalization",
        "ReduceMean",
        "Pow",
        "Sqrt",
        "InstanceNormalization",
        "BatchNormalization",
    ]))
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)
        fp16_model = float16.convert_float_to_float16(
            model,
            keep_io_types=True,
            op_block_list=block_list,
            disable_shape_infer=False,
        )
    tmp = dst + ".tmp"
    onnx.save(fp16_model, tmp)
    os.replace(tmp, dst)
    src_mb = os.path.getsize(src) / (1024 * 1024)
    dst_mb = os.path.getsize(dst) / (1024 * 1024)
    print(f"Converted {src} ({src_mb:.2f} MB) -> {dst} ({dst_mb:.2f} MB)")

if __name__ == "__main__":
    main()
