"""Comprehensive unit and integration tests for vision_agent.agent.

Covers config loading/merging, KeypointSmoother edge cases, geometry helpers,
FallDetector state machine boundaries, privacy invariants, and the CLI runner
with mocked OpenCV and MediaPipe dependencies.

Run from repo root:
    pytest vision_agent/tests -v
"""
from __future__ import annotations

import csv
import json
import math
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from vision_agent.agent import (  # noqa: E402
    FallDetector,
    KeypointSmoother,
    L_HIP,
    L_SHOULDER,
    MONITORING,
    OFFSCREEN_MARGIN,
    ON_FLOOR,
    R_HIP,
    R_SHOULDER,
    SUSPECTED,
    TRACKED,
    _centre,
    _deep_merge,
    _draw,
    load_config,
    main,
    torso_angle_deg,
)

CFG_PATH = REPO_ROOT / "config" / "vision.yaml"
W, H, FPS = 640, 480, 30


def make_pose(hip_y, angle_deg, hip_x=0.5, torso_len_px=150, vis=1.0, frame_w=W, frame_h=H):
    """Build 33 MediaPipe-style landmarks with configurable shoulders/hips."""
    a = math.radians(angle_deg)
    sx = hip_x + math.sin(a) * torso_len_px / frame_w
    sy = hip_y - math.cos(a) * torso_len_px / frame_h
    lms = [SimpleNamespace(x=0.5, y=0.5, visibility=0.0) for _ in range(33)]
    for i in (L_SHOULDER, R_SHOULDER):
        lms[i] = SimpleNamespace(x=sx, y=sy, visibility=vis)
    for i in (L_HIP, R_HIP):
        lms[i] = SimpleNamespace(x=hip_x, y=hip_y, visibility=vis)
    return lms


# --------------------------------------------------------------------------- config


class TestConfigLoading:
    def test_deep_merge_preserves_base_and_merges_nested(self):
        base = {"a": 1, "nested": {"x": 10, "y": 20}}
        override = {"nested": {"y": 99, "z": 30}, "b": 2}
        merged = _deep_merge(base, override)
        assert merged == {"a": 1, "b": 2, "nested": {"x": 10, "y": 99, "z": 30}}
        # Base dict must not be mutated
        assert base == {"a": 1, "nested": {"x": 10, "y": 20}}

    def test_deep_merge_none_override(self):
        base = {"k": {"v": 1}}
        merged = _deep_merge(base, None)
        assert merged == base
        assert merged is not base

    def test_load_config_default_and_demo_profiles(self):
        default_cfg = load_config(CFG_PATH)
        assert default_cfg["profile"] == "default"
        assert default_cfg["person_on_floor"]["hold_s"] == 10
        assert default_cfg["fall_suspected"]["hip_drop"] == 0.25

        demo_cfg = load_config(CFG_PATH, "demo")
        assert demo_cfg["profile"] == "demo"
        assert demo_cfg["person_on_floor"]["hold_s"] == 5
        # Non-overridden nested keys must survive merge
        assert demo_cfg["person_on_floor"]["torso_angle_deg"] == 60
        assert demo_cfg["person_on_floor"]["hips_low_margin"] == 0.15

    def test_load_config_unknown_profile_exits(self):
        with pytest.raises(SystemExit, match="Unknown profile 'nonexistent'"):
            load_config(CFG_PATH, "nonexistent")

    def test_load_config_uses_yaml_default_profile(self, tmp_path):
        cfg_file = tmp_path / "custom.yaml"
        cfg_file.write_text(
            yaml.safe_dump(
                {
                    "profile": "fast",
                    "room_id": "room-9",
                    "person_on_floor": {"hold_s": 10},
                    "profiles": {"fast": {"person_on_floor": {"hold_s": 2}}},
                }
            )
        )
        cfg = load_config(cfg_file)
        assert cfg["profile"] == "fast"
        assert cfg["room_id"] == "room-9"
        assert cfg["person_on_floor"]["hold_s"] == 2


# --------------------------------------------------------------------------- smoothing


class TestKeypointSmoother:
    def _lms_with_point(self, x, y, vis=1.0):
        lms = [SimpleNamespace(x=0.5, y=0.5, visibility=0.0) for _ in range(33)]
        for i in TRACKED:
            lms[i] = SimpleNamespace(x=x, y=y, visibility=vis)
        return lms

    def test_moving_average_window_and_eviction(self):
        sm = KeypointSmoother(window=3, min_visibility=0.5)
        out1 = sm.update(self._lms_with_point(0.2, 0.4))
        assert out1[L_HIP] == pytest.approx((0.2, 0.4))

        out2 = sm.update(self._lms_with_point(0.4, 0.6))
        assert out2[L_HIP] == pytest.approx((0.3, 0.5))

        out3 = sm.update(self._lms_with_point(0.6, 0.8))
        assert out3[L_HIP] == pytest.approx((0.4, 0.6))

        # 4th frame evicts the 1st (0.2, 0.4) -> mean of 0.4, 0.6, 0.8 = 0.6
        out4 = sm.update(self._lms_with_point(0.8, 1.0))
        assert out4[L_HIP] == pytest.approx((0.6, 0.8))

    def test_reset_clears_history(self):
        sm = KeypointSmoother(window=5, min_visibility=0.5)
        sm.update(self._lms_with_point(0.1, 0.1))
        sm.update(self._lms_with_point(0.1, 0.1))
        sm.reset()
        out = sm.update(self._lms_with_point(0.9, 0.9))
        assert out[L_HIP] == pytest.approx((0.9, 0.9))

    def test_none_landmarks_returns_all_none(self):
        sm = KeypointSmoother(window=5, min_visibility=0.5)
        sm.update(self._lms_with_point(0.5, 0.5))
        out = sm.update(None)
        assert all(out[i] is None for i in TRACKED)

    def test_visibility_threshold_and_missing_attribute(self):
        sm = KeypointSmoother(window=5, min_visibility=0.5)
        # Exactly at threshold -> visible
        assert sm.update(self._lms_with_point(0.5, 0.5, vis=0.5))[L_HIP] is not None
        # Just below threshold -> ignored immediately (no stale position returned)
        assert sm.update(self._lms_with_point(0.5, 0.5, vis=0.499))[L_HIP] is None
        # visibility=None -> treated as 0.0 -> ignored
        assert sm.update(self._lms_with_point(0.5, 0.5, vis=None))[L_HIP] is None
        # Landmark without visibility attribute -> defaults to 1.0 -> visible
        no_vis_lms = [SimpleNamespace(x=0.5, y=0.5) for _ in range(33)]
        assert sm.update(no_vis_lms)[L_HIP] is not None

    @pytest.mark.parametrize(
        "x,y,expected_visible",
        [
            (-OFFSCREEN_MARGIN, 0.5, True),
            (1.0 + OFFSCREEN_MARGIN, 0.5, True),
            (0.5, -OFFSCREEN_MARGIN, True),
            (0.5, 1.0 + OFFSCREEN_MARGIN, True),
            (-OFFSCREEN_MARGIN - 0.001, 0.5, False),
            (1.0 + OFFSCREEN_MARGIN + 0.001, 0.5, False),
            (0.5, -OFFSCREEN_MARGIN - 0.001, False),
            (0.5, 1.0 + OFFSCREEN_MARGIN + 0.001, False),
        ],
    )
    def test_offscreen_margin_boundaries(self, x, y, expected_visible):
        sm = KeypointSmoother(window=3, min_visibility=0.5)
        out = sm.update(self._lms_with_point(x, y, vis=1.0))
        assert (out[L_HIP] is not None) is expected_visible


# --------------------------------------------------------------------------- geometry


class TestGeometry:
    def test_centre_variants(self):
        assert _centre((0.2, 0.4), (0.6, 0.8)) == pytest.approx((0.4, 0.6))
        assert _centre((0.2, 0.4), None) == (0.2, 0.4)
        assert _centre(None, (0.6, 0.8)) == (0.6, 0.8)
        assert _centre(None, None) is None

    def test_torso_angle_edge_cases_and_aspect_ratios(self):
        assert torso_angle_deg(None, (0.5, 0.5), 640, 480) is None
        assert torso_angle_deg((0.5, 0.5), None, 640, 480) is None
        assert torso_angle_deg((0.5, 0.5), (0.5, 0.5), 640, 480) is None

        # Upright = 0 deg
        assert torso_angle_deg((0.5, 0.2), (0.5, 0.5), 640, 480) == pytest.approx(0.0)
        # Lying flat right or left = 90 deg
        assert torso_angle_deg((0.7, 0.5), (0.5, 0.5), 640, 480) == pytest.approx(90.0)
        assert torso_angle_deg((0.3, 0.5), (0.5, 0.5), 640, 480) == pytest.approx(90.0)
        # Upside down = 180 deg
        assert torso_angle_deg((0.5, 0.8), (0.5, 0.5), 640, 480) == pytest.approx(180.0)
        # 16:9 widescreen 45 deg
        assert torso_angle_deg((0.5 + 100 / 1920, 0.5 - 100 / 1080), (0.5, 0.5), 1920, 1080) == pytest.approx(45.0)
        # Portrait 9:16 45 deg
        assert torso_angle_deg((0.5 - 100 / 480, 0.5 - 100 / 854), (0.5, 0.5), 480, 854) == pytest.approx(45.0)


# --------------------------------------------------------------------------- state machine


class TestFallDetectorEdgeCases:
    def _run(self, profile="demo"):
        events: list[dict] = []
        det = FallDetector(load_config(CFG_PATH, profile), emit=events.append)
        return det, events

    def test_single_side_keypoints_still_detect_fall(self):
        det, events = self._run("demo")
        t = 0.0

        def one_side_pose(hip_y, angle_deg):
            lms = make_pose(hip_y, angle_deg)
            # Hide right shoulder and left hip
            lms[R_SHOULDER] = SimpleNamespace(x=0.5, y=0.5, visibility=0.1)
            lms[L_HIP] = SimpleNamespace(x=0.5, y=0.5, visibility=0.1)
            return lms

        for _ in range(30):
            det.update(t, one_side_pose(0.4, 5), W, H)
            t += 1 / FPS
        for k in range(1, 19):
            f = k / 18
            det.update(t, one_side_pose(0.4 + 0.45 * f, 5 + 80 * f), W, H)
            t += 1 / FPS
        for _ in range(int(5.5 * FPS)):
            det.update(t, one_side_pose(0.85, 85), W, H)
            t += 1 / FPS

        assert [e["event"] for e in events] == ["FALL_SUSPECTED", "PERSON_ON_FLOOR"]

    def test_exact_thresholds_do_not_trigger(self):
        cfg = load_config(CFG_PATH, "demo")
        cfg["smoothing_window"] = 1  # exact frame-by-frame control
        events: list[dict] = []
        det = FallDetector(cfg, emit=events.append)

        # Standing at y=0.50 (exact binary float)
        det.update(0.0, make_pose(0.50, 0), W, H)
        # Drop == 0.25 (strictly > required), angle == 80 -> should NOT trigger
        det.update(0.5, make_pose(0.75, 80), W, H)
        assert events == []
        # Drop == 0.30, angle == 59.9 (below 60 deg threshold) -> should NOT trigger
        det.update(0.6, make_pose(0.80, 59.9), W, H)
        assert events == []
        # Drop == 0.30, angle == 61 -> triggers!
        det.update(0.7, make_pose(0.80, 61), W, H)
        assert [e["event"] for e in events] == ["FALL_SUSPECTED"]

    def test_hips_rising_above_low_margin_cancels_suspected_even_if_tilted(self):
        det, events = self._run("demo")
        t = 0.0
        # Standing at y=0.45 -> fall to y=0.85
        for _ in range(30):
            det.update(t, make_pose(0.45, 5), W, H)
            t += 1 / FPS
        for k in range(1, 19):
            f = k / 18
            det.update(t, make_pose(0.45 + 0.4 * f, 5 + 80 * f), W, H)
            t += 1 / FPS
        assert det.state == SUSPECTED

        # Hips rise back to y=0.50 (< 0.45 + 0.15 = 0.60) even though torso stays at 75 deg
        for _ in range(int(1.5 * FPS)):
            det.update(t, make_pose(0.50, 75), W, H)
            t += 1 / FPS

        assert det.state == MONITORING
        assert [e["event"] for e in events] == ["FALL_SUSPECTED"]

    def test_non_consecutive_upright_glitches_do_not_accumulate_to_cancel(self):
        det, events = self._run("demo")
        t = 0.0
        for _ in range(30):
            det.update(t, make_pose(0.45, 5), W, H)
            t += 1 / FPS
        for k in range(1, 19):
            f = k / 18
            det.update(t, make_pose(0.45 + 0.4 * f, 5 + 80 * f), W, H)
            t += 1 / FPS
        assert det.state == SUSPECTED

        # First 0.6 s glitch (< 1.0 s getup_confirm_s)
        for _ in range(int(0.6 * FPS)):
            det.update(t, make_pose(0.85, 10), W, H)
            t += 1 / FPS
        # Back down for 1 s (resets _up_since)
        for _ in range(int(1.0 * FPS)):
            det.update(t, make_pose(0.85, 85), W, H)
            t += 1 / FPS
        # Second 0.6 s glitch (< 1.0 s) — must NOT add to first glitch
        for _ in range(int(0.6 * FPS)):
            det.update(t, make_pose(0.85, 10), W, H)
            t += 1 / FPS
        # Stay down until past 5 s hold
        for _ in range(int(4.0 * FPS)):
            det.update(t, make_pose(0.85, 85), W, H)
            t += 1 / FPS

        assert det.state == ON_FLOOR
        assert [e["event"] for e in events] == ["FALL_SUSPECTED", "PERSON_ON_FLOOR"]

    def test_recovery_after_on_floor_allows_detecting_next_fall(self):
        det, events = self._run("demo")
        t = 0.0

        def do_fall():
            nonlocal t
            for _ in range(45):
                det.update(t, make_pose(0.45, 5), W, H)
                t += 1 / FPS
            for k in range(1, 19):
                f = k / 18
                det.update(t, make_pose(0.45 + 0.4 * f, 5 + 80 * f), W, H)
                t += 1 / FPS
            for _ in range(int(5.5 * FPS)):
                det.update(t, make_pose(0.85, 85), W, H)
                t += 1 / FPS

        do_fall()
        assert det.state == ON_FLOOR
        assert [e["event"] for e in events] == ["FALL_SUSPECTED", "PERSON_ON_FLOOR"]

        # Stand back up for 2 seconds -> resets to MONITORING
        for _ in range(int(2.0 * FPS)):
            det.update(t, make_pose(0.45, 5), W, H)
            t += 1 / FPS
        assert det.state == MONITORING

        # Second fall is detected normally
        do_fall()
        assert [e["event"] for e in events] == [
            "FALL_SUSPECTED",
            "PERSON_ON_FLOOR",
            "FALL_SUSPECTED",
            "PERSON_ON_FLOOR",
        ]

    def test_pose_lost_after_on_floor_resets_to_monitoring(self):
        det, _ = self._run("demo")
        t = 0.0
        for _ in range(30):
            det.update(t, make_pose(0.45, 5), W, H)
            t += 1 / FPS
        for k in range(1, 19):
            f = k / 18
            det.update(t, make_pose(0.45 + 0.4 * f, 5 + 80 * f), W, H)
            t += 1 / FPS
        for _ in range(int(5.5 * FPS)):
            det.update(t, make_pose(0.85, 85), W, H)
            t += 1 / FPS
        assert det.state == ON_FLOOR

        for _ in range(int(2.0 * FPS)):
            det.update(t, None, W, H)
            t += 1 / FPS
        assert det.state == MONITORING

    def test_event_payload_schema_and_privacy_invariants(self):
        det, events = self._run("demo")
        t = 0.0
        for _ in range(30):
            det.update(t, make_pose(0.45, 5), W, H)
            t += 1 / FPS
        for k in range(1, 19):
            f = k / 18
            det.update(t, make_pose(0.45 + 0.4 * f, 5 + 80 * f), W, H)
            t += 1 / FPS
        for _ in range(int(5.5 * FPS)):
            det.update(t, make_pose(0.85, 85), W, H)
            t += 1 / FPS

        assert len(events) == 2
        ev1, ev2 = events

        # Required fields
        for ev in (ev1, ev2):
            assert set(ev.keys()) == {"event", "source", "room_id", "ts", "t", "details"}
            assert ev["source"] == "vision"
            assert ev["room_id"] == "room-1"
            assert ev["ts"].endswith("+00:00")
            assert isinstance(ev["t"], float)
            # Negative privacy requirement: no frames/images/names in emitted events
            serialized = json.dumps(ev)
            for forbidden in ("frame", "image", "pixels", "jpg", "png", "name"):
                assert forbidden not in serialized.lower()

        assert ev1["event"] == "FALL_SUSPECTED"
        assert ev1["details"]["hip_drop"] > 0.25
        assert ev1["details"]["torso_angle_deg"] > 60

        assert ev2["event"] == "PERSON_ON_FLOOR"
        assert ev2["details"]["seconds_down"] >= 5.0
        assert ev2["details"]["torso_angle_deg"] > 60

    def test_resolved_resets_state_from_on_floor(self):
        det, _ = self._run("demo")
        t = 0.0
        for _ in range(30):
            det.update(t, make_pose(0.45, 5), W, H)
            t += 1 / FPS
        for k in range(1, 19):
            f = k / 18
            det.update(t, make_pose(0.45 + 0.4 * f, 5 + 80 * f), W, H)
            t += 1 / FPS
        assert det.state == SUSPECTED

        det.set_alert_state("ACKNOWLEDGED")
        assert det.alert_state == "ACKNOWLEDGED"
        det.set_alert_state("RESOLVED")
        assert det.alert_state == "NONE"
        assert det.state == MONITORING


# --------------------------------------------------------------------------- runner & overlay


class _FakeFrame:
    def __init__(self, h=480, w=640):
        self.shape = (h, w, 3)


def _install_fake_cv2_and_mediapipe(monkeypatch, frames_lms, wait_keys=None, opened=True):
    """Inject lightweight fake cv2 and mediapipe modules to test main() and _draw()."""
    cv2_calls = {"lines": 0, "circles": 0, "rects": 0, "texts": [], "imshow": 0, "released": False, "destroyed": False}
    wait_iter = iter(wait_keys or [])

    class FakeVideoCapture:
        def __init__(self, src):
            self.src = src
            self.idx = 0

        def isOpened(self):
            return opened

        def get(self, prop):
            return 30.0

        def read(self):
            if self.idx >= len(frames_lms):
                return False, None
            self.idx += 1
            return True, _FakeFrame()

        def release(self):
            cv2_calls["released"] = True

    fake_cv2 = types.ModuleType("cv2")
    fake_cv2.CAP_PROP_FPS = 5
    fake_cv2.COLOR_BGR2RGB = 4
    fake_cv2.FONT_HERSHEY_SIMPLEX = 0
    fake_cv2.VideoCapture = FakeVideoCapture
    fake_cv2.cvtColor = lambda frame, code: frame
    fake_cv2.line = lambda *a, **kw: cv2_calls.__setitem__("lines", cv2_calls["lines"] + 1)
    fake_cv2.circle = lambda *a, **kw: cv2_calls.__setitem__("circles", cv2_calls["circles"] + 1)
    fake_cv2.rectangle = lambda *a, **kw: cv2_calls.__setitem__("rects", cv2_calls["rects"] + 1)
    fake_cv2.putText = lambda img, text, *a, **kw: cv2_calls["texts"].append(text)
    fake_cv2.imshow = lambda *a, **kw: cv2_calls.__setitem__("imshow", cv2_calls["imshow"] + 1)
    fake_cv2.waitKey = lambda _delay: next(wait_iter, 0)
    fake_cv2.destroyAllWindows = lambda: cv2_calls.__setitem__("destroyed", True)

    frame_cursor = {"i": 0, "closed": False}

    class FakeLandmarker:
        def detect_for_video(self, _img, _ts_ms):
            lms = frames_lms[frame_cursor["i"]]
            frame_cursor["i"] += 1
            return SimpleNamespace(pose_landmarks=[lms] if lms is not None else [])

        def close(self):
            frame_cursor["closed"] = True

    class FakePoseLandmarker:
        @staticmethod
        def create_from_options(_opts):
            return FakeLandmarker()

    fake_mp = types.ModuleType("mediapipe")
    fake_mp.ImageFormat = SimpleNamespace(SRGB="SRGB")
    fake_mp.Image = lambda image_format, data: SimpleNamespace(image_format=image_format, data=data)

    fake_vision = SimpleNamespace(
        PoseLandmarker=FakePoseLandmarker,
        PoseLandmarkerOptions=lambda **kw: SimpleNamespace(**kw),
        RunningMode=SimpleNamespace(VIDEO="VIDEO"),
    )
    fake_tasks_py = types.ModuleType("mediapipe.tasks.python")
    fake_tasks_py.BaseOptions = lambda **kw: SimpleNamespace(**kw)
    fake_tasks_py.vision = fake_vision

    monkeypatch.setitem(sys.modules, "cv2", fake_cv2)
    monkeypatch.setitem(sys.modules, "mediapipe", fake_mp)
    monkeypatch.setitem(sys.modules, "mediapipe.tasks", types.ModuleType("mediapipe.tasks"))
    monkeypatch.setitem(sys.modules, "mediapipe.tasks.python", fake_tasks_py)

    return cv2_calls, frame_cursor


class TestRunnerAndDraw:
    def test_main_video_mode_emits_events_and_writes_numeric_csv(self, monkeypatch, tmp_path, capsys):
        # Build a sequence: 1 s standing, 0.6 s fall, 5.5 s on floor (at 30 fps)
        seq = [make_pose(0.45, 5) for _ in range(30)]
        for k in range(1, 19):
            f = k / 18
            seq.append(make_pose(0.45 + 0.4 * f, 5 + 80 * f))
        seq.extend(make_pose(0.85, 85) for _ in range(int(5.5 * 30)))

        # Create dummy model file so main() doesn't attempt network download
        cfg_copy = load_config(CFG_PATH, "demo")
        model_file = tmp_path / "pose.task"
        model_file.write_bytes(b"fake-model")
        cfg_file = tmp_path / "vision.yaml"
        cfg_file.write_text(
            yaml.safe_dump(
                {
                    **cfg_copy,
                    "model": str(model_file),
                    "profiles": {"demo": {"person_on_floor": {"hold_s": 5}}},
                }
            )
        )
        log_csv = tmp_path / "diag.csv"

        cv2_calls, lm_state = _install_fake_cv2_and_mediapipe(monkeypatch, seq)
        monkeypatch.setattr(
            sys,
            "argv",
            [
                "vision_agent",
                "--config",
                str(cfg_file),
                "--profile",
                "demo",
                "--video",
                "synthetic.mp4",
                "--no-window",
                "--log",
                str(log_csv),
            ],
        )

        main()

        stdout_lines = [line for line in capsys.readouterr().out.splitlines() if line.startswith("{")]
        events = [json.loads(line) for line in stdout_lines]
        assert [e["event"] for e in events] == ["VISION_STARTED", "FALL_SUSPECTED", "PERSON_ON_FLOOR"]
        assert cv2_calls["imshow"] == 0
        assert cv2_calls["released"] is True
        assert cv2_calls["destroyed"] is True
        assert lm_state["closed"] is True

        # Verify CSV diagnostics log
        with log_csv.open() as fh:
            rows = list(csv.DictReader(fh))
        assert len(rows) == len(seq)
        assert set(rows[0].keys()) == {
            "t", "pose", "vis_lsh", "vis_rsh", "vis_lhip", "vis_rhip",
            "hip_y", "drop", "torso_deg", "state", "event",
        }
        logged_events = [r["event"] for r in rows if r["event"]]
        assert logged_events == ["FALL_SUSPECTED", "PERSON_ON_FLOOR"]

    def test_main_window_keys_ack_resolve_and_quit(self, monkeypatch, tmp_path, capsys):
        seq = [make_pose(0.45, 5) for _ in range(10)]
        model_file = tmp_path / "pose.task"
        model_file.write_bytes(b"fake-model")
        cfg_copy = load_config(CFG_PATH, "default")
        cfg_file = tmp_path / "vision.yaml"
        cfg_file.write_text(
            yaml.safe_dump({**cfg_copy, "model": str(model_file), "profiles": {"default": {}}})
        )

        # Frame 1: 'a' (ack), Frame 2: 'r' (resolve), Frame 3: 'q' (quit early)
        cv2_calls, _ = _install_fake_cv2_and_mediapipe(
            monkeypatch, seq, wait_keys=[ord("a"), ord("r"), ord("q")]
        )
        monkeypatch.setattr(
            sys,
            "argv",
            ["vision_agent", "--config", str(cfg_file), "--video", "synthetic.mp4"],
        )

        main()

        # Should have stopped after 3 frames due to 'q'
        assert cv2_calls["imshow"] == 3
        assert cv2_calls["released"] is True

    def test_main_unopenable_camera_exits(self, monkeypatch, tmp_path):
        model_file = tmp_path / "pose.task"
        model_file.write_bytes(b"fake-model")
        cfg_copy = load_config(CFG_PATH, "default")
        cfg_file = tmp_path / "vision.yaml"
        cfg_file.write_text(
            yaml.safe_dump({**cfg_copy, "model": str(model_file), "profiles": {"default": {}}})
        )
        _install_fake_cv2_and_mediapipe(monkeypatch, [], opened=False)
        monkeypatch.setattr(
            sys,
            "argv",
            ["vision_agent", "--config", str(cfg_file), "--camera", "99", "--no-window"],
        )

        with pytest.raises(SystemExit, match="Could not open 99"):
            main()

    def test_draw_renders_acknowledged_and_suppressed_overlay(self, monkeypatch):
        cv2_calls, _ = _install_fake_cv2_and_mediapipe(monkeypatch, [])
        det = FallDetector(load_config(CFG_PATH, "demo"), emit=lambda _: None)
        det.update(0.0, make_pose(0.45, 5), W, H)
        det.set_alert_state("ACKNOWLEDGED")
        det.peaks = {"drop": 0.12, "angle": 15.0}

        _draw(_FakeFrame(), det, {"event": "FALL_SUSPECTED", "suppressed": True})

        assert cv2_calls["lines"] == 1
        assert cv2_calls["circles"] == 2
        assert any("[ALERT ACKNOWLEDGED - suppressed]" in t for t in cv2_calls["texts"])
        assert any("last: FALL_SUSPECTED (suppressed)" in t for t in cv2_calls["texts"])
