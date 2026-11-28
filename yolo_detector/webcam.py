"""Run the trained fall detector on your webcam.

Usage (from yolo_detector/):
    python webcam.py
    python webcam.py --conf 0.5 --camera 1
Press 'q' to quit.
"""
import argparse
import time
from pathlib import Path

import cv2
import torch
from ultralytics import YOLO

ROOT = Path(__file__).resolve().parent


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--weights", default=str(ROOT / "weights" / "best.pt"))
    p.add_argument("--camera", type=int, default=0)
    p.add_argument("--conf", type=float, default=0.5)
    p.add_argument("--alert-frames", type=int, default=5,
                   help="consecutive frames with a fall before showing the alert")
    args = p.parse_args()

    device = "mps" if torch.backends.mps.is_available() else ("0" if torch.cuda.is_available() else "cpu")
    model = YOLO(args.weights)
    # Only classes with "fall" in the name trigger the alert (e.g. "Fallen", "Fall-Detected");
    # other classes such as "Sitting"/"Standing" are still drawn but don't raise the alarm.
    fall_ids = {i for i, n in model.names.items() if "fall" in n.lower()}
    print(f"Classes: {model.names}  -> alert on {sorted(model.names[i] for i in fall_ids)}")

    cap = cv2.VideoCapture(args.camera)
    if not cap.isOpened():
        raise SystemExit(f"Could not open camera {args.camera}. "
                         "On macOS, allow camera access for your terminal in System Settings > Privacy & Security > Camera.")

    streak, last = 0, time.time()
    while True:
        ok, frame = cap.read()
        if not ok:
            break

        result = model.predict(frame, conf=args.conf, device=device, verbose=False)[0]
        annotated = result.plot()

        fallen = any(int(c) in fall_ids for c in result.boxes.cls)
        streak = streak + 1 if fallen else 0
        if streak >= args.alert_frames:
            h, w = annotated.shape[:2]
            cv2.rectangle(annotated, (0, 0), (w, 50), (0, 0, 255), -1)
            cv2.putText(annotated, "FALL DETECTED", (15, 36),
                        cv2.FONT_HERSHEY_SIMPLEX, 1.1, (255, 255, 255), 3)

        now = time.time()
        fps, last = 1 / max(now - last, 1e-6), now
        cv2.putText(annotated, f"{fps:.0f} FPS", (10, annotated.shape[0] - 12),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 255, 0), 2)

        cv2.imshow("Fall Detection (q to quit)", annotated)
        if cv2.waitKey(1) & 0xFF == ord("q"):
            break

    cap.release()
    cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
