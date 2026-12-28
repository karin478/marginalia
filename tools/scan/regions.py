"""One resident, local layout detector. No OCR, downloads, or per-page models."""

import json
import sys
from pathlib import Path

from mineru.model.layout.pp_doclayout_v2_onnx import PPDocLayoutV2LayoutModelONNX
from PIL import Image


def detect(weight, work, nums):
    model = PPDocLayoutV2LayoutModelONNX(weight=weight, intra_op_num_threads=4)
    for n in nums:
        with Image.open(work / f"clean/{n}.jpg") as page:
            page.draft("RGB", (800, 800))
            blocks = model.predict(page.convert("RGB"))
            regions = []
            for b in blocks:
                box = [
                    max(0, min(1, round(float(x) / page.size[j % 2], 5)))
                    for j, x in enumerate(b["bbox"])
                ]
                if box[0] < box[2] and box[1] < box[3]:
                    regions.append(
                        {
                            "label": str(b["label"]),
                            "box": box,
                            "score": float(b["score"]),
                        }
                    )
        out = work / f"qc/regions-{n}.json"
        out.with_suffix(".tmp").write_text(json.dumps(regions))
        out.with_suffix(".tmp").replace(out)
        print(n, flush=True)


if __name__ == "__main__":
    detect(sys.argv[1], Path(sys.argv[2]), json.load(sys.stdin))
