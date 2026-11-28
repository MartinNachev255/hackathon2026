"""Unit tests for the experimental yolo_detector scripts (train.py and webcam.py).

Uses lightweight module mocks for torch, ultralytics, and cv2 so the suite runs
quickly without downloading multi-GB ML runtimes or requiring a physical webcam.

Run from repo root:
    pytest yolo_detector/tests -v
"""
from __future__ import annotations

import importlib
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
YOLO_DIR = REPO_ROOT / "yolo_detector"


def _load_module_with_mocks(monkeypatch, module_name: str, fake_cv2, fake_torch, fake_ultralytics):
    monkeypatch.setitem(sys.modules, "cv2", fake_cv2)
    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    monkeypatch.setitem(sys.modules, "ultralytics", fake_ultralytics)
    monkeypatch.syspath_prepend(str(YOLO_DIR))
    if module_name in sys.modules:
        monkeypatch.delitem(sys.modules, module_name)
    return importlib.import_module(module_name)


def _make_torch(cuda: bool = False, mps: bool = False):
    mod = types.ModuleType("torch")
    mod.cuda = SimpleNamespace(is_available=lambda: cuda)
    mod.backends = SimpleNamespace(mps=SimpleNamespace(is_available=lambda: mps))
    return mod


# --------------------------------------------------------------------------- train.py


class TestYoloTrain:
    @pytest.mark.parametrize(
        "cuda,mps,expected",
        [
            (True, True, "0"),
            (True, False, "0"),
            (False, True, "mps"),
            (False, False, "cpu"),
        ],
    )
    def test_pick_device_priority(self, monkeypatch, cuda, mps, expected):
        fake_ultralytics = types.ModuleType("ultralytics")
        fake_ultralytics.YOLO = object
        train = _load_module_with_mocks(
            monkeypatch, "train", types.ModuleType("cv2"), _make_torch(cuda=cuda, mps=mps), fake_ultralytics
        )
        assert train.pick_device() == expected

    def test_write_data_yaml_rewrites_relative_roboflow_paths(self, monkeypatch, tmp_path):
        fake_ultralytics = types.ModuleType("ultralytics")
        fake_ultralytics.YOLO = object
        train = _load_module_with_mocks(
            monkeypatch, "train", types.ModuleType("cv2"), _make_torch(), fake_ultralytics
        )

        dataset_dir = tmp_path / "Fall Detection.v1i.yolo26"
        dataset_dir.mkdir()
        (dataset_dir / "data.yaml").write_text(
            yaml.safe_dump(
                {
                    "train": "../train/images",
                    "val": "../valid/images",
                    "test": "../test/images",
                    "nc": 2,
                    "names": ["Fall-Detected", "Standing"],
                }
            )
        )
        monkeypatch.setattr(train, "ROOT", tmp_path)
        monkeypatch.setattr(train, "DATASET", dataset_dir)

        out_path = train.write_data_yaml()
        assert out_path == tmp_path / "data.yaml"
        written = yaml.safe_load(out_path.read_text())
        assert written == {
            "path": str(dataset_dir),
            "train": "train/images",
            "val": "valid/images",
            "test": "test/images",
            "nc": 2,
            "names": ["Fall-Detected", "Standing"],
        }


# --------------------------------------------------------------------------- webcam.py


class _FakeFrame:
    def __init__(self, h=480, w=640):
        self.shape = (h, w, 3)


def _setup_webcam_env(monkeypatch, class_names, frame_cls_sequences, opened=True, wait_keys=None):
    events = {"banners": 0, "imshow": 0, "released": False, "destroyed": False}
    wait_iter = iter(wait_keys or [])

    class FakeCap:
        def __init__(self, _cam):
            self.idx = 0

        def isOpened(self):
            return opened

        def read(self):
            if self.idx >= len(frame_cls_sequences):
                return False, None
            self.idx += 1
            return True, _FakeFrame()

        def release(self):
            events["released"] = True

    fake_cv2 = types.ModuleType("cv2")
    fake_cv2.FONT_HERSHEY_SIMPLEX = 0
    fake_cv2.VideoCapture = FakeCap
    fake_cv2.rectangle = lambda *a, **kw: None

    def put_text(_img, text, *a, **kw):
        if text == "FALL DETECTED":
            events["banners"] += 1

    fake_cv2.putText = put_text
    fake_cv2.imshow = lambda *a, **kw: events.__setitem__("imshow", events["imshow"] + 1)
    fake_cv2.waitKey = lambda _d: next(wait_iter, 0)
    fake_cv2.destroyAllWindows = lambda: events.__setitem__("destroyed", True)

    pred_cursor = {"i": 0}

    class FakeYOLO:
        def __init__(self, _weights):
            self.names = class_names

        def predict(self, _frame, conf=0.5, device="cpu", verbose=False):
            cls_ids = frame_cls_sequences[pred_cursor["i"]]
            pred_cursor["i"] += 1
            return [
                SimpleNamespace(
                    plot=lambda: _FakeFrame(),
                    boxes=SimpleNamespace(cls=cls_ids),
                )
            ]

    fake_ultralytics = types.ModuleType("ultralytics")
    fake_ultralytics.YOLO = FakeYOLO

    webcam = _load_module_with_mocks(monkeypatch, "webcam", fake_cv2, _make_torch(), fake_ultralytics)
    return webcam, events


class TestYoloWebcam:
    def test_alert_banner_requires_consecutive_fall_frames(self, monkeypatch, capsys):
        # Class 0 = Fall-Detected, Class 1 = Standing, Class 2 = Fallen
        names = {0: "Fall-Detected", 1: "Standing", 2: "Fallen"}
        # 2 fall frames, 1 standing (resets streak), then 4 fall frames with alert_frames=3 -> banner on frames 3 & 4 (2 banners)
        seq = [[0], [2], [1], [0], [2], [0], [2]]
        webcam, events = _setup_webcam_env(monkeypatch, names, seq)
        monkeypatch.setattr(sys, "argv", ["webcam.py", "--alert-frames", "3"])

        webcam.main()

        out = capsys.readouterr().out
        assert "Fall-Detected" in out and "Fallen" in out
        assert events["imshow"] == len(seq)
        assert events["banners"] == 2
        assert events["released"] is True
        assert events["destroyed"] is True

    def test_non_fall_classes_never_trigger_banner(self, monkeypatch):
        names = {0: "Fall-Detected", 1: "Standing", 2: "Sitting"}
        seq = [[1], [2], [1, 2], [2], [1], [1]]
        webcam, events = _setup_webcam_env(monkeypatch, names, seq)
        monkeypatch.setattr(sys, "argv", ["webcam.py", "--alert-frames", "2"])

        webcam.main()

        assert events["banners"] == 0

    def test_quit_key_stops_early_and_cleans_up(self, monkeypatch):
        names = {0: "Fall-Detected"}
        seq = [[0], [0], [0], [0], [0]]
        webcam, events = _setup_webcam_env(monkeypatch, names, seq, wait_keys=[0, ord("q")])
        monkeypatch.setattr(sys, "argv", ["webcam.py", "--alert-frames", "5"])

        webcam.main()

        assert events["imshow"] == 2
        assert events["released"] is True
        assert events["destroyed"] is True

    def test_unopenable_camera_exits(self, monkeypatch):
        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [], opened=False)
        monkeypatch.setattr(sys, "argv", ["webcam.py", "--camera", "7"])

        with pytest.raises(SystemExit, match="Could not open camera 7"):
            webcam.main()
