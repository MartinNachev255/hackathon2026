"""Vision agent: MediaPipe Pose fall detection (single person).

Events (thresholds in config/vision.yaml):
  FALL_SUSPECTED   hip-centre y rises by > hip_drop within window_s AND torso > torso_angle_deg
  PERSON_ON_FLOOR  after FALL_SUSPECTED, torso stays tilted and hips stay low for >= hold_s

Events are printed to stdout as JSON lines.

Usage (from the repo root):
    python -m vision_agent                      # webcam, default profile
    python -m vision_agent --profile demo       # 5 s floor hold
    python -m vision_agent --video clip.mp4     # run on a video file
    python -m vision_agent --log debug.csv      # per-frame diagnostics (keypoint numbers only)

Privacy: raw frames never leave this process - nothing is written to disk or sent anywhere.

Keys in the preview window:
    a  mark this room's alert ACKNOWLEDGED (suppresses new vision events)
    r  mark it RESOLVED (vision events resume)
    q  quit
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Optional, Sequence

import yaml

ROOT = Path(__file__).resolve().parents[1]   # repo root (config/ and models/ live here)
POSE_MODEL_URL = ("https://storage.googleapis.com/mediapipe-models/pose_landmarker/"
                  "pose_landmarker_full/float16/latest/pose_landmarker_full.task")

# MediaPipe Pose landmark indices
L_SHOULDER, R_SHOULDER, L_HIP, R_HIP = 11, 12, 23, 24
TRACKED = (L_SHOULDER, R_SHOULDER, L_HIP, R_HIP)
OFFSCREEN_MARGIN = 0.02


# --------------------------------------------------------------------------- config

def _deep_merge(base: dict, override: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (override or {}).items():
        out[k] = _deep_merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def load_config(path: Path, profile: Optional[str] = None) -> dict:
    raw = yaml.safe_load(Path(path).read_text())
    profile = profile or raw.get("profile", "default")
    profiles = raw.pop("profiles", {}) or {}
    if profile not in profiles:
        raise SystemExit(f"Unknown profile '{profile}'. Available: {sorted(profiles)}")
    cfg = _deep_merge(raw, profiles[profile])
    cfg["profile"] = profile
    return cfg


# --------------------------------------------------------------------------- smoothing

class KeypointSmoother:
    """5-frame (configurable) moving average per keypoint.

    A keypoint whose visibility is below the threshold is ignored: it adds
    nothing to the average, and if it isn't visible in the *current* frame it
    is reported as missing rather than using stale positions.
    """

    def __init__(self, window: int, min_visibility: float):
        self.min_visibility = min_visibility
        self.buf = {i: deque(maxlen=window) for i in TRACKED}

    def reset(self):
        for d in self.buf.values():
            d.clear()

    def update(self, landmarks: Optional[Sequence]) -> dict[int, Optional[tuple[float, float]]]:
        out = {}
        for i in TRACKED:
            lm = landmarks[i] if landmarks is not None else None
            visible = (lm is not None and (getattr(lm, "visibility", 1.0) or 0.0) >= self.min_visibility
                       # MediaPipe extrapolates off-screen keypoints (e.g. y = 1.8) with high
                       # visibility; treat anything outside the frame as not visible.
                       and -OFFSCREEN_MARGIN <= lm.x <= 1 + OFFSCREEN_MARGIN
                       and -OFFSCREEN_MARGIN <= lm.y <= 1 + OFFSCREEN_MARGIN)
            self.buf[i].append((lm.x, lm.y) if visible else None)
            pts = [p for p in self.buf[i] if p is not None]
            out[i] = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)) if visible and pts else None
        return out


# --------------------------------------------------------------------------- geometry

def _centre(a, b):
    pts = [p for p in (a, b) if p is not None]
    if not pts:
        return None
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


def torso_angle_deg(shoulder_c, hip_c, frame_w: int, frame_h: int) -> Optional[float]:
    """Angle of the hip->shoulder line from vertical, in degrees (0 = upright,
    90 = lying flat, 180 = upside down). Uses pixel units so a non-square frame
    doesn't distort the angle."""
    if shoulder_c is None or hip_c is None:
        return None
    dx = (shoulder_c[0] - hip_c[0]) * frame_w
    dy = (shoulder_c[1] - hip_c[1]) * frame_h
    if dx == 0 and dy == 0:
        return None
    return math.degrees(math.atan2(abs(dx), -dy))


# --------------------------------------------------------------------------- rules

MONITORING, SUSPECTED, ON_FLOOR = "MONITORING", "FALL_SUSPECTED", "PERSON_ON_FLOOR"


@dataclass
class Observation:
    t: float
    hip_y: Optional[float]
    torso_angle: Optional[float]
    hip_c: Optional[tuple] = None
    shoulder_c: Optional[tuple] = None
    drop: Optional[float] = None        # hip drop within window_s (MONITORING) or since pre-fall (later)
    pose_found: bool = False
    vis: dict = field(default_factory=dict)  # raw visibility of shoulders/hips


@dataclass
class FallDetector:
    cfg: dict
    emit: Callable[[dict], None] = print
    state: str = MONITORING
    alert_state: str = "NONE"           # NONE | ACKNOWLEDGED (set by the alert system)
    last_obs: Optional[Observation] = None
    _hist: deque = field(default_factory=deque)
    _t_fall: float = 0.0
    _pre_fall_y: float = 0.0
    _last_seen: float = 0.0
    _up_since: Optional[float] = None

    def __post_init__(self):
        self.smoother = KeypointSmoother(self.cfg["smoothing_window"], self.cfg["min_visibility"])

    # -- alert-system hooks ------------------------------------------------
    def set_alert_state(self, state: str):
        """Called by the alert system. While ACKNOWLEDGED, new vision events are
        suppressed (the caregiver helping would look like a second fall)."""
        self.alert_state = state
        if state == "RESOLVED":
            self.alert_state = "NONE"
            self._reset()

    # -- main entry --------------------------------------------------------
    def update(self, t: float, landmarks: Optional[Sequence], frame_w: int, frame_h: int) -> Observation:
        kp = self.smoother.update(landmarks)
        hip_c = _centre(kp[L_HIP], kp[R_HIP])
        sh_c = _centre(kp[L_SHOULDER], kp[R_SHOULDER])
        obs = Observation(t, hip_c[1] if hip_c else None, torso_angle_deg(sh_c, hip_c, frame_w, frame_h), hip_c, sh_c,
                          pose_found=landmarks is not None,
                          vis={i: round(getattr(landmarks[i], "visibility", 1.0) or 0.0, 2) for i in TRACKED} if landmarks is not None else {})
        self.last_obs = obs
        self._step(obs)
        return obs

    # -- state machine -----------------------------------------------------
    def _reset(self):
        self.state = MONITORING
        self._hist.clear()

    def _step(self, o: Observation):
        fs, pf = self.cfg["fall_suspected"], self.cfg["person_on_floor"]

        if self.state == MONITORING:
            if o.hip_y is None:
                return
            self._hist.append((o.t, o.hip_y))
            while self._hist and o.t - self._hist[0][0] > fs["window_s"]:
                self._hist.popleft()
            top_y = min(y for _, y in self._hist)  # highest hip position in the window
            drop = o.drop = o.hip_y - top_y
            if drop > fs["hip_drop"] and o.torso_angle is not None and o.torso_angle > fs["torso_angle_deg"]:
                self.state, self._t_fall, self._pre_fall_y, self._last_seen = SUSPECTED, o.t, top_y, o.t
                self._up_since = None
                self._emit("FALL_SUSPECTED", o, hip_drop=round(drop, 3), torso_angle_deg=round(o.torso_angle, 1))
            return

        # SUSPECTED or ON_FLOOR: is the person still down?
        if o.hip_y is None or o.torso_angle is None:
            if o.t - self._last_seen > pf["pose_lost_grace_s"]:
                self._reset()      # person lost: vision raises nothing
            return
        self._last_seen = o.t
        o.drop = o.hip_y - self._pre_fall_y
        still_down = o.torso_angle > pf["torso_angle_deg"] and o.hip_y >= self._pre_fall_y + pf["hips_low_margin"]
        if not still_down:
            # Only cancel once the person has looked "up" for getup_confirm_s in a row,
            # so a single mis-read frame mid-fall (or while rolling) doesn't reset it.
            if self._up_since is None:
                self._up_since = o.t
            if o.t - self._up_since >= pf["getup_confirm_s"]:
                self._reset()      # got up (or wasn't really a fall)
            return
        self._up_since = None
        if self.state == SUSPECTED and o.t - self._t_fall >= pf["hold_s"]:
            self.state = ON_FLOOR
            self._emit("PERSON_ON_FLOOR", o, seconds_down=round(o.t - self._t_fall, 1),
                       torso_angle_deg=round(o.torso_angle, 1))

    def _emit(self, event: str, o: Observation, **details):
        msg = {
            "event": event,
            "source": "vision",
            "room_id": self.cfg["room_id"],
            "ts": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
            "t": round(o.t, 3),
            "details": details,
        }
        if self.alert_state == "ACKNOWLEDGED":
            msg["suppressed"] = True   # logged for debugging, not raised
        self.emit(msg)


# --------------------------------------------------------------------------- runner

def _draw(frame, det: FallDetector, last_event: Optional[dict]):
    import cv2
    h, w = frame.shape[:2]
    o = det.last_obs
    if o and o.hip_c and o.shoulder_c:
        hp = (int(o.hip_c[0] * w), int(o.hip_c[1] * h))
        sp = (int(o.shoulder_c[0] * w), int(o.shoulder_c[1] * h))
        cv2.line(frame, hp, sp, (255, 200, 0), 3)
        cv2.circle(frame, sp, 6, (255, 200, 0), -1)
    if o and o.hip_c:
        hp = (int(o.hip_c[0] * w), int(o.hip_c[1] * h))
        cv2.circle(frame, hp, 9, (0, 0, 255), -1)
        cv2.putText(frame, "hip", (hp[0] + 12, hp[1] + 5), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 255), 2)

    colour = {MONITORING: (0, 160, 0), SUSPECTED: (0, 140, 255), ON_FLOOR: (0, 0, 255)}[det.state]
    cv2.rectangle(frame, (0, 0), (w, 40), colour, -1)
    label = det.state + ("  [ALERT ACKNOWLEDGED - suppressed]" if det.alert_state == "ACKNOWLEDGED" else "")
    cv2.putText(frame, label, (10, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2)

    # Diagnostics: each line is green when its condition is met, red when not.
    GREEN, RED, WHITE = (0, 220, 0), (0, 0, 255), (255, 255, 255)
    fs, minvis = det.cfg["fall_suspected"], det.cfg["min_visibility"]
    rows: list[tuple[str, tuple]] = []
    if o:
        rows.append(("pose: found" if o.pose_found else "pose: NOT FOUND", GREEN if o.pose_found else RED))
        if o.vis:
            hv = (o.vis[L_HIP], o.vis[R_HIP]); sv = (o.vis[L_SHOULDER], o.vis[R_SHOULDER])
            rows.append((f"hip vis L{hv[0]:.2f} R{hv[1]:.2f} (need {minvis})", GREEN if max(hv) >= minvis else RED))
            rows.append((f"shoulder vis L{sv[0]:.2f} R{sv[1]:.2f}", GREEN if max(sv) >= minvis else RED))
        rows.append((f"hip y: {o.hip_y:.2f}" if o.hip_y is not None else "hip y: -- (hips ignored)", WHITE if o.hip_y is not None else RED))
        d = o.drop
        rows.append((f"hip drop: {d:+.2f} / {fs['hip_drop']}" if d is not None else "hip drop: --",
                     GREEN if d is not None and d > fs["hip_drop"] else RED))
        a = o.torso_angle
        rows.append((f"torso: {a:.0f} / {fs['torso_angle_deg']} deg" if a is not None else "torso: --",
                     GREEN if a is not None and a > fs["torso_angle_deg"] else RED))
    pk = getattr(det, "peaks", None)
    if pk:
        rows.append((f"peak last 3s: drop {pk['drop']:+.2f}  torso {pk['angle']:.0f}", WHITE))
    rows.append((f"profile: {det.cfg['profile']}", WHITE))
    if last_event:
        rows.append((f"last: {last_event['event']}{' (suppressed)' if last_event.get('suppressed') else ''}", WHITE))
    y0 = h - 12 - 24 * (len(rows) - 1)
    cv2.rectangle(frame, (0, y0 - 22), (430, h), (0, 0, 0), -1)
    for i, (s, c) in enumerate(rows):
        cv2.putText(frame, s, (10, y0 + 24 * i), cv2.FONT_HERSHEY_SIMPLEX, 0.6, c, 2)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--config", default=str(ROOT / "config" / "vision.yaml"))
    p.add_argument("--profile", help="config profile, e.g. default or demo")
    p.add_argument("--camera", type=int)
    p.add_argument("--video", help="video file instead of the webcam")
    p.add_argument("--no-window", action="store_true", help="don't show the preview window")
    p.add_argument("--log", help="write per-frame diagnostics (keypoint numbers only, no images) to this CSV")
    args = p.parse_args()

    import cv2
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions, vision

    cfg = load_config(Path(args.config), args.profile)
    last_event: dict = {}

    def emit(msg):
        last_event.clear(); last_event.update(msg)
        print(json.dumps(msg), flush=True)

    det = FallDetector(cfg, emit=emit)
    model_path = ROOT / cfg["model"]
    if not model_path.exists():
        import urllib.request
        model_path.parent.mkdir(parents=True, exist_ok=True)
        print(f"Downloading MediaPipe pose model to {model_path} ...", flush=True)
        urllib.request.urlretrieve(POSE_MODEL_URL, model_path)
    landmarker = vision.PoseLandmarker.create_from_options(vision.PoseLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=str(model_path)),
        running_mode=vision.RunningMode.VIDEO,
        num_poses=1,  # single person, no tracking
    ))

    src = args.video if args.video else (args.camera if args.camera is not None else cfg["camera"])
    cap = cv2.VideoCapture(src)
    if not cap.isOpened():
        raise SystemExit(f"Could not open {src!r}. On macOS, allow camera access for your terminal in "
                         "System Settings > Privacy & Security > Camera, then restart the terminal.")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    t0, frame_idx = time.monotonic(), 0
    peaks: deque = deque()   # (t, drop, angle) over the last 3 s, for the overlay
    log = open(args.log, "w") if args.log else None
    if log:
        log.write("t,pose,vis_lsh,vis_rsh,vis_lhip,vis_rhip,hip_y,drop,torso_deg,state,event\n")
    print(json.dumps({"event": "VISION_STARTED", "room_id": cfg["room_id"], "profile": cfg["profile"]}), flush=True)

    while True:
        ok, frame = cap.read()
        if not ok:
            break
        # Video files use their own frame clock so results don't depend on processing speed.
        t = frame_idx / fps if args.video else time.monotonic() - t0
        frame_idx += 1

        rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        res = landmarker.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), int(t * 1000))
        lms = res.pose_landmarks[0] if res.pose_landmarks else None
        n_events = len(last_event) and last_event.get("t")
        o = det.update(t, lms, frame.shape[1], frame.shape[0])

        peaks.append((t, o.drop if o.drop is not None else -1.0, o.torso_angle if o.torso_angle is not None else 0.0))
        while peaks and t - peaks[0][0] > 3:
            peaks.popleft()
        det.peaks = {"drop": max(p[1] for p in peaks), "angle": max(p[2] for p in peaks)}
        if log:
            v = o.vis or {}
            fmt = lambda x, n=3: "" if x is None else f"{x:.{n}f}"
            ev = last_event.get("event", "") if last_event.get("t") != n_events else ""
            log.write(f"{t:.3f},{int(o.pose_found)},{fmt(v.get(L_SHOULDER),2)},{fmt(v.get(R_SHOULDER),2)},"
                      f"{fmt(v.get(L_HIP),2)},{fmt(v.get(R_HIP),2)},{fmt(o.hip_y)},{fmt(o.drop)},"
                      f"{fmt(o.torso_angle,1)},{det.state},{ev}\n")

        if not args.no_window:
            _draw(frame, det, last_event or None)
            cv2.imshow("Vision agent (a=ack, r=resolve, q=quit)", frame)
            key = cv2.waitKey(1) & 0xFF
            if key == ord("q"):
                break
            if key == ord("a"):
                det.set_alert_state("ACKNOWLEDGED")
            if key == ord("r"):
                det.set_alert_state("RESOLVED")

    cap.release()
    if log:
        log.close()
        print(f"Diagnostics written to {args.log}", flush=True)
    landmarker.close()
    cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
