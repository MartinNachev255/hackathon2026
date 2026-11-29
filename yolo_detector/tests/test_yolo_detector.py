"""Unit tests for the experimental yolo_detector scripts (train.py and webcam.py).

Uses lightweight module mocks for torch, ultralytics, and cv2 so the suite runs
quickly without downloading multi-GB ML runtimes or requiring a physical webcam.

Run from repo root:
    pytest yolo_detector/tests -v
"""
from __future__ import annotations

import importlib
import sys
import time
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
        def __init__(self, _cam, *_args):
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
    fake_cv2.CAP_FFMPEG = fake_cv2.CAP_PROP_OPEN_TIMEOUT_MSEC = fake_cv2.CAP_PROP_READ_TIMEOUT_MSEC = 0
    fake_cv2.IMWRITE_JPEG_QUALITY = 1
    fake_cv2.imencode = lambda _ext, _img, *_a: (True, SimpleNamespace(tobytes=lambda: b"JPEGDATA"))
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

    def test_headless_logs_transitions_without_window(self, monkeypatch, capsys):
        names = {0: "Fallen", 1: "Standing"}
        # alert after 2 frames, stays alerting (logged once), clears, falls again (ignored: not re-armed)
        seq = [[0], [0], [0], [1], [0], [0]]
        webcam, events = _setup_webcam_env(monkeypatch, names, seq)
        monkeypatch.setattr(sys, "argv", ["webcam.py", "--headless", "--alert-frames", "2"])

        webcam.main()

        lines = capsys.readouterr().out.splitlines()
        states = [l.split(maxsplit=1)[1] for l in lines if "DETECTED" in l or l.endswith("CLEAR")]
        assert states == ["FALL DETECTED", "CLEAR", "FALL DETECTED - ignored, alert already sent (reset to re-arm)"]
        assert events["imshow"] == 0 and events["banners"] == 0
        assert events["released"] is True and events["destroyed"] is False

    def test_camera_accepts_index_or_url(self, monkeypatch):
        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])
        assert webcam.camera_source("2") == 2
        assert webcam.camera_source("rtsp://cam/stream") == "rtsp://cam/stream"

    def test_stream_reconnects_after_drop(self, monkeypatch, capsys):
        # Every connection opens but drops immediately (e.g. phone screen locked).
        webcam, events = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])

        class Stop(Exception):
            pass

        sleeps = []

        def fake_sleep(s):
            sleeps.append(s)
            if len(sleeps) == 2:  # second reconnect: end the otherwise endless loop
                raise Stop

        monkeypatch.setattr(webcam.time, "sleep", fake_sleep)
        monkeypatch.setattr(sys, "argv", ["webcam.py", "--headless", "--camera", "http://phone:8080/video"])

        with pytest.raises(Stop):
            webcam.main()

        assert capsys.readouterr().out.count("Stream lost, reconnecting") == 2
        assert events["imshow"] == 0

    def test_latest_frame_skips_stale_frames(self, monkeypatch):
        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])

        class ListCap:
            def __init__(self, frames):
                self.frames = list(frames)

            def read(self):
                return (True, self.frames.pop(0)) if self.frames else (False, None)

        reader = webcam.LatestFrame(ListCap(["f1", "f2", "f3"]))
        reader.thread.join(timeout=2)

        assert reader.read() == (True, "f3")      # f1/f2 were superseded, not queued
        assert reader.read() == (False, None)     # then the stream-lost signal

    def test_is_stream(self, monkeypatch):
        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])
        assert webcam.is_stream("http://192.168.1.50:8080/video")
        assert webcam.is_stream("rtsp://cam/stream")
        assert not webcam.is_stream(0)
        assert not webcam.is_stream("/tmp/video.mp4")

    def test_preview_server_serves_page_and_mjpeg(self, monkeypatch):
        import urllib.request

        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])
        preview = webcam.DetectorServer(0)  # port 0: pick any free port
        base = f"http://127.0.0.1:{preview.port}"
        try:
            page = urllib.request.urlopen(base + "/", timeout=5).read()
            assert b'src="video"' in page
            assert not preview.has_viewers()

            stream = urllib.request.urlopen(base + "/video", timeout=5)
            assert stream.headers["Content-Type"].startswith("multipart/x-mixed-replace")
            for _ in range(50):  # wait for the handler to register the viewer
                if preview.has_viewers():
                    break
                time.sleep(0.01)
            assert preview.has_viewers()
            preview.publish(object())
            expected = b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 8\r\n\r\nJPEGDATA\r\n"
            assert stream.read(len(expected)) == expected
            stream.close()
        finally:
            preview.server.shutdown()

    def test_headless_preview_without_viewers_skips_drawing(self, monkeypatch):
        names = {0: "Fallen"}
        webcam, events = _setup_webcam_env(monkeypatch, names, [[0], [0], [0]])
        monkeypatch.setattr(sys, "argv", ["webcam.py", "--headless", "--http-port", "0", "--alert-frames", "1"])

        webcam.main()

        assert events["banners"] == 0 and events["imshow"] == 0

    def test_events_stream_pushes_fall_and_clear(self, monkeypatch):
        import http.client
        import json as _json

        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])
        server = webcam.DetectorServer(0)
        server.broadcast("fall")  # before connecting: must not be replayed
        try:
            conn = http.client.HTTPConnection("127.0.0.1", server.port, timeout=5)
            conn.request("GET", "/events")
            resp = conn.getresponse()
            assert resp.status == 200
            assert resp.getheader("Content-Type") == "text/event-stream"
            assert resp.readline() == b"retry: 3000\n" and resp.readline() == b"\n"

            server.broadcast("fall")
            server.broadcast("clear")
            lines = [resp.readline().decode().rstrip("\n") for _ in range(8)]
            assert lines[0] == "id: 2" and lines[1] == "event: fall"
            data = _json.loads(lines[2].removeprefix("data: "))
            assert data["type"] == "fall" and data["id"] == f"{server.boot}-2"
            assert lines[4] == "id: 3" and lines[5] == "event: clear"
            conn.close()
        finally:
            server.server.shutdown()

    def test_main_sends_only_one_fall_alert(self, monkeypatch):
        names = {0: "Fallen", 1: "Standing"}
        seq = [[0], [0], [0], [0], [1], [0], [0], [1], [0], [0]]
        webcam, _ = _setup_webcam_env(monkeypatch, names, seq)
        sent = []
        monkeypatch.setattr(webcam.DetectorServer, "broadcast", lambda self, name, **kw: sent.append(name) or f"id-{len(sent)}")
        monkeypatch.setattr(sys, "argv", ["webcam.py", "--headless", "--http-port", "0", "--alert-frames", "2"])

        webcam.main()

        assert sent == ["fall", "clear"]  # later falls are ignored until re-armed

    def test_r_key_rearms_the_alert(self, monkeypatch):
        names = {0: "Fallen", 1: "Standing"}
        seq = [[0], [0], [1], [0], [0], [1], [0], [0]]
        # `r` pressed on the 6th frame (standing): only the fall after it alerts again
        webcam, _ = _setup_webcam_env(monkeypatch, names, seq, wait_keys=[0, 0, 0, 0, 0, ord("r")])
        started = []
        monkeypatch.setattr(webcam.Escalator, "start", lambda self, incident: started.append(incident))
        monkeypatch.setattr(sys, "argv", ["webcam.py", "--alert-frames", "2"])

        webcam.main()

        assert len(started) == 2

    def test_escalator_sends_phone_alert_only_without_response(self, monkeypatch):
        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])
        sent = []
        monkeypatch.setattr(webcam, "send_ntfy", lambda url, title, msg, click=None: sent.append((url, title, msg, click)))
        esc = webcam.Escalator("http://ntfy/opora-falls", 0.05, "ULSIT Student has fallen in Hackathon Room", "http://pc:8080")

        esc.start("a")          # nobody responds
        time.sleep(0.3)

        assert sent == [("http://ntfy/opora-falls", "Fall - no response",
                         "ULSIT Student has fallen in Hackathon Room. No response in the UI for 0.05 s.", "http://pc:8080")]
        assert esc.ack("a") is False   # too late: already sent

    def test_escalator_response_cancels_phone_alert(self, monkeypatch):
        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])
        sent = []
        monkeypatch.setattr(webcam, "send_ntfy", lambda *a, **k: sent.append(a))
        esc = webcam.Escalator("http://ntfy/t", 0.05, "x")

        esc.start("a")
        assert esc.ack("a") is True    # responded in time
        assert esc.ack("a") is False   # second ack is harmless
        time.sleep(0.3)
        assert sent == []

    def test_escalator_repeated_falls_share_one_phone_alert(self, monkeypatch):
        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])
        sent = []
        monkeypatch.setattr(webcam, "send_ntfy", lambda *a, **k: sent.append(a))
        esc = webcam.Escalator("http://ntfy/t", 0.2, "x")

        esc.start("a")          # detection flickers: fall, clear, fall, fall
        time.sleep(0.1)
        esc.start("b")
        esc.start("c")
        time.sleep(0.15)        # 0.25 s after "a": its countdown has fired, not one per fall
        assert len(sent) == 1
        time.sleep(0.3)
        assert len(sent) == 1

    def test_escalator_responding_to_any_shared_fall_cancels(self, monkeypatch):
        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])
        sent = []
        monkeypatch.setattr(webcam, "send_ntfy", lambda *a, **k: sent.append(a))
        esc = webcam.Escalator("http://ntfy/t", 0.05, "x")

        esc.start("a")
        esc.start("b")
        assert esc.ack("b") is True
        assert esc.ack("a") is False   # same countdown, already cancelled
        time.sleep(0.3)
        assert sent == []

        esc.start("c")          # a new fall afterwards gets its own countdown
        time.sleep(0.3)
        assert len(sent) == 1

    def test_escalator_disabled_without_ntfy_url(self, monkeypatch):
        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])
        esc = webcam.Escalator(None, 0.01, "x")
        esc.start("a")
        assert esc.timer is None and esc.pending == set()

    def test_post_ack_reaches_escalator(self, monkeypatch):
        import http.client

        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])
        acked = []
        server = webcam.DetectorServer(0, on_ack=acked.append)
        try:
            conn = http.client.HTTPConnection("127.0.0.1", server.port, timeout=5)
            conn.request("POST", "/ack", body='{"incident": "123-4"}', headers={"Content-Type": "application/json"})
            assert conn.getresponse().status == 204
            conn.request("POST", "/ack", body="not json")
            assert conn.getresponse().status == 400
            assert acked == ["123-4"]
        finally:
            server.server.shutdown()

    def test_post_reset_reaches_handler(self, monkeypatch):
        import http.client
        import json as _json

        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [])
        resets = []
        armed = [False]
        server = webcam.DetectorServer(0, on_reset=lambda: resets.append(1) or armed.__setitem__(0, True),
                                       is_armed=lambda: armed[0])
        try:
            conn = http.client.HTTPConnection("127.0.0.1", server.port, timeout=5)
            conn.request("GET", "/status")
            assert _json.loads(conn.getresponse().read()) == {"armed": False}
            conn.request("POST", "/reset")
            resp = conn.getresponse()
            resp.read()
            assert resp.status == 204
            assert resets == [1]
            conn.request("GET", "/status")
            assert _json.loads(conn.getresponse().read()) == {"armed": True}
        finally:
            server.server.shutdown()

    def test_main_starts_escalation_for_first_fall_only(self, monkeypatch):
        names = {0: "Fallen", 1: "Standing"}
        webcam, _ = _setup_webcam_env(monkeypatch, names, [[0], [0], [1], [0], [0]])
        started = []
        monkeypatch.setattr(webcam.Escalator, "start", lambda self, incident: started.append(incident))
        monkeypatch.setattr(webcam.DetectorServer, "broadcast", lambda self, name, **kw: f"{name}-id")
        monkeypatch.setattr(sys, "argv", ["webcam.py", "--headless", "--http-port", "0", "--alert-frames", "2",
                                          "--ntfy-url", "http://ntfy/t"])

        webcam.main()

        assert started == ["fall-id"]  # only the first fall, not for `clear` or later falls

    def test_unopenable_camera_exits(self, monkeypatch):
        webcam, _ = _setup_webcam_env(monkeypatch, {0: "Fallen"}, [], opened=False)
        monkeypatch.setattr(sys, "argv", ["webcam.py", "--camera", "7"])

        with pytest.raises(SystemExit, match="Could not open camera 7"):
            webcam.main()
