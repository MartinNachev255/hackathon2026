"""Train a YOLO detector on the Roboflow 'Fall Detection' dataset.

Usage (from yolo_detector/):
    python train.py                 # defaults
    python train.py --epochs 100 --model yolo26s.pt

Expects the Roboflow export extracted at yolo_detector/Fall Detection.v1i.yolo26/.
The best weights are copied to yolo_detector/weights/best.pt.
"""
import argparse
import shutil
from pathlib import Path

import torch
import yaml
from ultralytics import YOLO

ROOT = Path(__file__).resolve().parent
DATASET = ROOT / "Fall Detection.v1i.yolo26"


def write_data_yaml() -> Path:
    """Roboflow's data.yaml uses '../train/images' paths that Ultralytics
    resolves incorrectly, so write a copy with absolute paths."""
    src = yaml.safe_load((DATASET / "data.yaml").read_text())
    cfg = {
        "path": str(DATASET),
        "train": "train/images",
        "val": "valid/images",
        "test": "test/images",
        "nc": src["nc"],
        "names": src["names"],
    }
    out = ROOT / "data.yaml"
    out.write_text(yaml.safe_dump(cfg, sort_keys=False))
    return out


def pick_device() -> str:
    if torch.cuda.is_available():
        return "0"
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--model", default="yolo26n.pt", help="pretrained weights to start from")
    p.add_argument("--epochs", type=int, default=50)
    p.add_argument("--imgsz", type=int, default=640)
    p.add_argument("--batch", type=int, default=16)
    p.add_argument("--device", default=pick_device())
    args = p.parse_args()

    data = write_data_yaml()
    model = YOLO(args.model)
    model.train(
        data=str(data),
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=args.batch,
        device=args.device,
        patience=15,
        project=str(ROOT / "runs"),
        name="fall",
        exist_ok=True,
    )

    best = ROOT / "weights" / "best.pt"
    best.parent.mkdir(exist_ok=True)
    shutil.copy(ROOT / "runs" / "fall" / "weights" / "best.pt", best)
    print(f"\nBest weights: {best}")
    metrics = YOLO(best).val(data=str(data), split="test", device=args.device)
    print(f"Test mAP50: {metrics.box.map50:.3f}  mAP50-95: {metrics.box.map:.3f}")


if __name__ == "__main__":
    main()
