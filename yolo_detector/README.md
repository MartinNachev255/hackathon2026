# YOLO fall detector (experimental)

A YOLO26n detector fine-tuned to put a box around fallen people. Not part of the MVP spec – an alternative/complement to the MediaPipe vision agent that also works with several people in frame.

**Test results** (422 held-out images): precision 86.4%, recall 83.0%, mAP50 87.7%, mAP50-95 60.6%. ~1 ms/image on an Apple M4 Pro. Weights: `weights/best.pt` (5.5 MB).

```bash
cd yolo_detector
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python webcam.py                      # red FALL DETECTED banner after 5 consecutive frames
.venv/bin/python webcam.py --conf 0.6 --alert-frames 10
```

Uses a separate environment from the vision agent: `mediapipe` installs a conflicting OpenCV build.

## Retrain

Download [Fall Detection v1](https://universe.roboflow.com/fyp-x7bzp/fall-detection-c0hwj/dataset/1) (YOLO format, CC BY 4.0), extract it as `yolo_detector/Fall Detection.v1i.yolo26/`, then `.venv/bin/python train.py` (50 epochs ≈ 2 h on an M4 Pro).

Caveat: nearly every training image has exactly one fallen person, mostly from photos and videos rather than a room camera, so expect lower accuracy for several people lying close together or for a home webcam view.
