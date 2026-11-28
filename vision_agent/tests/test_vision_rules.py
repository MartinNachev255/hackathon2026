"""Rule tests for the vision agent using synthetic MediaPipe-style landmarks.
Run from the repo root: python -m pytest vision_agent/tests -q
"""
import math
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from vision_agent.agent import FallDetector, load_config, MONITORING, SUSPECTED, ON_FLOOR  # noqa: E402

CFG = Path(__file__).resolve().parents[2] / "config" / "vision.yaml"
W, H, FPS = 640, 480, 30


def pose(hip_y, angle_deg, hip_x=0.5, torso_len_px=150, vis=1.0):
    """33 landmarks; only shoulders/hips matter. angle_deg is the torso angle from vertical."""
    a = math.radians(angle_deg)
    sx = hip_x + math.sin(a) * torso_len_px / W
    sy = hip_y - math.cos(a) * torso_len_px / H
    lms = [SimpleNamespace(x=0.5, y=0.5, visibility=0.0) for _ in range(33)]
    for i in (11, 12):
        lms[i] = SimpleNamespace(x=sx, y=sy, visibility=vis)
    for i in (23, 24):
        lms[i] = SimpleNamespace(x=hip_x, y=hip_y, visibility=vis)
    return lms


class Run:
    def __init__(self, profile="default"):
        self.events = []
        self.det = FallDetector(load_config(CFG, profile), emit=self.events.append)
        self.t = 0.0

    def hold(self, seconds, hip_y, angle, **kw):
        for _ in range(int(seconds * FPS)):
            self.det.update(self.t, pose(hip_y, angle, **kw), W, H)
            self.t += 1 / FPS

    def lost(self, seconds):
        for _ in range(int(seconds * FPS)):
            self.det.update(self.t, None, W, H)
            self.t += 1 / FPS

    def move(self, seconds, hip_from, hip_to, ang_from, ang_to):
        n = max(1, int(seconds * FPS))
        for k in range(1, n + 1):
            f = k / n
            self.det.update(self.t, pose(hip_from + (hip_to - hip_from) * f, ang_from + (ang_to - ang_from) * f), W, H)
            self.t += 1 / FPS

    def names(self):
        return [e["event"] for e in self.events if not e.get("suppressed")]

    def fall(self):
        self.hold(2, 0.45, 5)                   # standing
        self.move(0.6, 0.45, 0.85, 5, 85)       # fast fall


def test_fall_then_on_floor_default_profile():
    r = Run()
    r.fall()
    assert r.names() == ["FALL_SUSPECTED"]
    r.hold(9, 0.85, 85)
    assert r.names() == ["FALL_SUSPECTED"]       # not yet 10 s
    r.hold(1.5, 0.85, 85)
    assert r.names() == ["FALL_SUSPECTED", "PERSON_ON_FLOOR"]
    r.hold(5, 0.85, 85)
    assert r.names().count("PERSON_ON_FLOOR") == 1   # raised once
    assert r.det.state == ON_FLOOR


def test_demo_profile_uses_5s():
    r = Run("demo")
    r.fall()
    r.hold(5.2, 0.85, 85)
    assert r.names() == ["FALL_SUSPECTED", "PERSON_ON_FLOOR"]


def test_sitting_down_fast_is_not_a_fall():
    r = Run()
    r.hold(2, 0.45, 5)
    r.move(0.5, 0.45, 0.80, 5, 20)   # big hip drop but torso stays upright
    r.hold(3, 0.80, 20)
    assert r.names() == []


def test_slow_lying_down_is_not_a_fall():
    r = Run()
    r.hold(2, 0.45, 5)
    r.move(4.0, 0.45, 0.85, 5, 85)   # same end pose, but over 4 s
    r.hold(12, 0.85, 85)
    assert r.names() == []


def test_bending_over_is_not_a_fall():
    r = Run()
    r.hold(2, 0.45, 5)
    r.move(0.5, 0.45, 0.50, 5, 80)   # torso tilts, hips barely move
    r.hold(3, 0.50, 80)
    assert r.names() == []


def test_getting_up_cancels_on_floor():
    r = Run()
    r.fall()
    r.hold(3, 0.85, 85)
    r.move(1.0, 0.85, 0.45, 85, 5)   # stands back up
    r.hold(10, 0.45, 5)
    assert r.names() == ["FALL_SUSPECTED"]
    assert r.det.state == MONITORING


def test_short_dropout_is_tolerated_long_dropout_raises_nothing():
    r = Run()
    r.fall()
    r.hold(3, 0.85, 85)
    r.lost(0.5)                      # brief occlusion -> timer continues
    r.hold(7, 0.85, 85)
    assert r.names() == ["FALL_SUSPECTED", "PERSON_ON_FLOOR"]

    r2 = Run()
    r2.fall()
    r2.lost(5)                       # person lost mid-fall -> vision gives up
    assert r2.det.state == MONITORING
    assert r2.names() == ["FALL_SUSPECTED"]


def test_low_visibility_keypoints_are_ignored():
    r = Run()
    r.hold(2, 0.45, 5)
    n = int(0.6 * FPS)
    for k in range(1, n + 1):
        f = k / n
        r.det.update(r.t, pose(0.45 + 0.4 * f, 5 + 80 * f, vis=0.3), W, H)
        r.t += 1 / FPS
    assert r.names() == []
    assert r.det.last_obs.hip_y is None


def test_acknowledged_alert_suppresses_events_until_resolved():
    r = Run()
    r.det.set_alert_state("ACKNOWLEDGED")
    r.fall()
    r.hold(11, 0.85, 85)
    assert r.names() == []                                       # nothing raised
    assert [e["event"] for e in r.events] == ["FALL_SUSPECTED", "PERSON_ON_FLOOR"]  # but logged as suppressed

    r.det.set_alert_state("RESOLVED")
    r.hold(2, 0.45, 5)
    r.move(0.6, 0.45, 0.85, 5, 85)
    assert r.names() == ["FALL_SUSPECTED"]


def test_torso_angle_independent_of_aspect_ratio():
    from vision_agent.agent import torso_angle_deg
    # 45 deg in pixels on a 640x480 frame
    assert torso_angle_deg((0.5 + 100 / 640, 0.5 - 100 / 480), (0.5, 0.5), 640, 480) == pytest.approx(45)
    assert torso_angle_deg((0.5, 0.3), (0.5, 0.5), 640, 480) == pytest.approx(0)


def test_single_bad_frame_mid_fall_does_not_cancel():
    """Real webcam log: torso read 12 deg for a frame right after the drop, then >60 again."""
    r = Run("demo")
    r.fall()
    r.hold(0.3, 0.85, 12)            # MediaPipe mis-reads the torso as upright briefly
    r.hold(6, 0.85, 85)
    assert r.names() == ["FALL_SUSPECTED", "PERSON_ON_FLOOR"]


def test_offscreen_keypoints_are_ignored():
    r = Run()
    r.hold(1, 1.8, 5)                # hips extrapolated below the frame with high visibility
    assert r.det.last_obs.hip_y is None
