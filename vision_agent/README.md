# Vision agent (MediaPipe Pose, single person)

Rule-based fall detection from a webcam, per `fall-detection-mvp-spec.md`. Emits events as JSON lines on stdout. All thresholds live in [`config/vision.yaml`](../config/vision.yaml).

| Event | Rule (defaults) |
|---|---|
| `FALL_SUSPECTED` | Hip-centre y increases by > 0.25 (normalised frame height) within ≤ 1.0 s and torso > 60° from vertical |
| `PERSON_ON_FLOOR` | After `FALL_SUSPECTED`: torso stays > 60° and hips stay low for ≥ 10 s (demo profile: 5 s) |

## Run (from the repo root)

```bash
python3 -m venv .venv-vision && .venv-vision/bin/pip install -r vision_agent/requirements.txt

.venv-vision/bin/python -m vision_agent --profile demo        # webcam, 5 s floor hold
.venv-vision/bin/python -m vision_agent --video clip.mp4      # video file
.venv-vision/bin/python -m vision_agent --log debug.csv       # per-frame diagnostics
.venv-vision/bin/python -m pytest vision_agent/tests -q       # rule tests
```

The MediaPipe pose model (~9 MB) downloads to `models/` on first run. Tested with Python 3.12 and mediapipe 1.2.3 (Tasks API `PoseLandmarker`; the legacy `mp.solutions` API no longer exists). macOS: allow camera access for your terminal in System Settings → Privacy & Security → Camera, then restart the terminal.

Preview keys: `a` = mark room alert ACKNOWLEDGED, `r` = RESOLVED, `q` = quit.

## Behaviour

- Hip centre = mean of left/right hip; torso angle = hip-centre → shoulder-centre line vs. vertical, measured in pixels so non-square frames don't skew it.
- 5-frame moving average per keypoint. Keypoints with visibility < 0.5 **or outside the frame** are ignored (MediaPipe extrapolates off-screen hips with high visibility).
- **Not in the spec, tune as needed:** `hips_low_margin` (0.15) defines "hips stay low"; `getup_confirm_s` (1 s) – the person must look upright for 1 s before a fall is cancelled, because MediaPipe often mis-reads a single frame while someone rolls to the floor.
- Occlusion: pose lost > `pose_lost_grace_s` (1 s) during a fall → raises nothing.
- While the room's alert is `ACKNOWLEDGED`, events are suppressed until `RESOLVED` (`FallDetector.set_alert_state()`); suppressed events are still printed with `"suppressed": true` for debugging.
- Privacy: raw frames never leave the process. `--log` writes keypoint numbers only.

## Integration status

- [x] Rules, smoothing, suppression, config profiles, tests (12)
- [ ] `--source replay --file samples/x.json` and keypoint-only `--record out.json` (spec §Vision agent)
- [ ] Signing/encryption of events and sending them to the ingest API (currently stdout JSON)

## Camera placement

From real webcam tests: the camera must see the person **and the floor**. A desk webcam detected the fall itself but lost the person once they were lying down, so `PERSON_ON_FLOOR` never fired. Mount it 2–3 m away, raised and angled down, and fall sideways to the camera for the demo.
