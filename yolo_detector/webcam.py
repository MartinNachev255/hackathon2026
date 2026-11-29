"""Run the trained fall detector on a webcam, video file or network stream (e.g. a phone).

Usage (from yolo_detector/):
    python webcam.py
    python webcam.py --conf 0.7 --camera 1
    python webcam.py --camera http://192.168.1.50:8080/video   # phone IP-camera app
    python webcam.py --headless --camera rtsp://...           # no window, alerts go to stdout
    python webcam.py --headless --http-port 8081              # live view + fall events on :8081
Press 'q' to quit (windowed mode).
"""
import argparse
import json
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import cv2
import torch
from ultralytics import YOLO

ROOT = Path(__file__).resolve().parent


def camera_source(value: str):
    """A digit string is a device index (0 -> /dev/video0); anything else is a path or URL."""
    return int(value) if value.isdigit() else value


RECONNECT_DELAY_S = 2.0
STREAM_TIMEOUT_MS = 5000


def is_stream(source) -> bool:
    return isinstance(source, str) and "://" in source


def open_capture(source):
    """Open a capture. Network streams get timeouts and are retried until they connect,
    so the detector can start before the phone app does."""
    if not is_stream(source):
        return cv2.VideoCapture(source)
    while True:
        cap = cv2.VideoCapture(source, cv2.CAP_FFMPEG, [
            cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, STREAM_TIMEOUT_MS,
            cv2.CAP_PROP_READ_TIMEOUT_MSEC, STREAM_TIMEOUT_MS,
        ])
        if cap.isOpened():
            print(f"Connected to {source}", flush=True)
            return LatestFrame(cap)
        cap.release()
        print(f"Could not connect to {source}, retrying in {RECONNECT_DELAY_S:.0f}s", flush=True)
        time.sleep(RECONNECT_DELAY_S)


class LatestFrame:
    """Reads a network stream on a background thread and keeps only the newest frame.
    Without this, OpenCV buffers the stream and slow inference falls further and further
    behind real time, so alerts arrive late."""

    def __init__(self, cap):
        self.cap, self.frame, self.ok = cap, None, True
        self.cond = threading.Condition()
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    def _run(self):
        while True:
            ok, frame = self.cap.read()
            with self.cond:
                self.ok = ok
                if ok:
                    self.frame = frame
                self.cond.notify()
            if not ok:
                return

    def isOpened(self):
        return True

    def read(self):
        with self.cond:
            while self.ok and self.frame is None:
                self.cond.wait()
            frame, self.frame = self.frame, None
        return frame is not None, frame

    def release(self):
        self.cap.release()


PREVIEW_PAGE = b"""<!doctype html>
<html><head><meta charset="utf-8"><title>Fall detector</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#111;display:grid;place-items:center}
img{max-width:100vw;max-height:100vh}
button{position:fixed;top:12px;right:12px;padding:10px 16px;font:600 16px system-ui;border:0;
border-radius:8px;background:#fff;color:#111;cursor:pointer}</style></head>
<body><img src="video" alt="Fall detector live view">
<button onclick="fetch('reset',{method:'POST'}).then(r=>{this.textContent=r.ok?'Re-armed':'Reset failed'});
setTimeout(()=>this.textContent='Reset alert',2000)">Reset alert</button></body></html>"""


SSE_KEEPALIVE_S = 15
SSE_HISTORY = 50
DEFAULT_ALERT_TEXT = "ULSIT Student has fallen in Hackathon Room"


def send_ntfy(url, title, message, click=None):
    """Urgent push to phones subscribed to an ntfy topic (https://ntfy.sh, self-hosted here)."""
    req = urllib.request.Request(url, data=message.encode(), method="POST", headers={
        "Title": title, "Priority": "urgent", "Tags": "rotating_light",
    })
    if click:
        req.add_header("Click", click)
    with urllib.request.urlopen(req, timeout=5):
        pass


class Escalator:
    """Sends a phone alert when a fall is not acknowledged in the UI within `after_s` seconds.
    Fail-safe: if no UI is open, nobody can acknowledge, so the phone is alerted.

    One countdown at a time: falls reported while one is running (e.g. the detection flickering
    fall/clear/fall) join it instead of starting their own, so at most one phone alert goes out
    per `after_s` window. Responding to any of them in the UI cancels it."""

    def __init__(self, ntfy_url, after_s, message, click_url=None):
        self.ntfy_url, self.after_s, self.message, self.click_url = ntfy_url, after_s, message, click_url
        self.timer, self.pending, self.round = None, set(), 0
        self.lock = threading.Lock()

    def start(self, incident):
        if not self.ntfy_url:
            return
        with self.lock:
            self.pending.add(incident)
            if self.timer:
                return  # a countdown is already running; this fall shares it
            self.round += 1
            self.timer = threading.Timer(self.after_s, self._fire, args=(self.round,))
            self.timer.daemon = True
            self.timer.start()

    def ack(self, incident):
        """Someone responded in the UI. Returns True if a pending phone alert was cancelled."""
        with self.lock:
            if incident not in self.pending:
                return False
            timer, self.timer, self.pending = self.timer, None, set()
        timer.cancel()
        print(f"{time.strftime('%Y-%m-%dT%H:%M:%S')} Responded in the UI, no phone alert ({incident})", flush=True)
        return True

    def _fire(self, round_):
        with self.lock:
            if self.timer is None or self.round != round_:
                return  # acknowledged just in time
            incidents, self.timer, self.pending = self.pending, None, set()
        text = f"{self.message}. No response in the UI for {self.after_s:g} s."
        try:
            send_ntfy(self.ntfy_url, "Fall - no response", text, self.click_url)
            print(f"{time.strftime('%Y-%m-%dT%H:%M:%S')} No response in {self.after_s:g} s, phone alert sent "
                  f"({', '.join(sorted(incidents))})", flush=True)
        except Exception as e:  # never let a notification problem stop detection
            print(f"Phone alert failed: {e}", flush=True)


class DetectorServer:
    """The detector's HTTP side:
    - /        page with the live view
    - /video   annotated MJPEG stream (usable directly in an <img> tag); frames are only
               drawn and encoded while someone is watching
    - /events  Server-Sent Events: `fall` when a fall is confirmed, `clear` when it ends;
               each event carries a unique `id` (stable across detector restarts)
    - POST /ack {"incident": id}  someone responded to that fall in the UI
    - POST /reset  re-arm the one-time fall alert (then an `armed` event goes out)
    - /status  {"armed": bool}: whether the next fall will be sent
    """

    def __init__(self, port, on_ack=None, on_reset=None, is_armed=None):
        self.on_ack = on_ack or (lambda incident: False)
        self.on_reset = on_reset or (lambda: None)
        self.is_armed = is_armed or (lambda: True)
        self.boot = int(time.time() * 1000)
        self.jpeg, self.seq, self.viewers = None, 0, 0
        self.cond = threading.Condition()
        self.events, self.event_seq = [], 0  # [(seq, name, json)], newest last
        self.event_cond = threading.Condition()
        self.server = ThreadingHTTPServer(("0.0.0.0", port), self._handler())
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def has_viewers(self):
        return self.viewers > 0

    def publish(self, frame):
        ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 80])
        if ok:
            with self.cond:
                self.jpeg, self.seq = buf.tobytes(), self.seq + 1
                self.cond.notify_all()

    def broadcast(self, name, **data):
        """Send an event to every subscribed UI. Returns its id."""
        with self.event_cond:
            self.event_seq += 1
            event_id = f"{self.boot}-{self.event_seq}"
            payload = json.dumps({"type": name, "id": event_id, "at": int(time.time() * 1000), **data})
            self.events = (self.events + [(self.event_seq, name, payload)])[-SSE_HISTORY:]
            self.event_cond.notify_all()
        return event_id

    def _handler(self):
        preview = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):  # keep docker logs for alerts
                pass

            def do_GET(self):
                if self.path == "/":
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(PREVIEW_PAGE)))
                    self.end_headers()
                    self.wfile.write(PREVIEW_PAGE)
                elif self.path == "/video":
                    self._stream()
                elif self.path == "/events":
                    self._events()
                elif self.path == "/status":
                    body = json.dumps({"armed": bool(preview.is_armed())}).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Cache-Control", "no-cache")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                else:
                    self.send_error(404)

            def do_POST(self):
                if self.path == "/reset":
                    preview.on_reset()
                    self.send_response(204)
                    return self.end_headers()
                if self.path != "/ack":
                    return self.send_error(404)
                try:
                    body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
                    incident = str(body["incident"])
                except (ValueError, KeyError, TypeError):
                    return self.send_error(400, "expected JSON {\"incident\": id}")
                preview.on_ack(incident)
                self.send_response(204)
                self.end_headers()

            def _events(self):
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("X-Accel-Buffering", "no")  # don't let a proxy hold events back
                self.end_headers()
                with preview.event_cond:
                    seen = preview.event_seq  # only new events; a reconnect never replays a fall
                try:
                    self.wfile.write(b"retry: 3000\n\n")
                    self.wfile.flush()
                    while True:
                        with preview.event_cond:
                            preview.event_cond.wait_for(lambda: preview.event_seq != seen, timeout=SSE_KEEPALIVE_S)
                            new = [e for e in preview.events if e[0] > seen]
                            seen = preview.event_seq
                        if not new:
                            self.wfile.write(b": keepalive\n\n")  # also detects closed clients
                        for seq, name, payload in new:
                            self.wfile.write(f"id: {seq}\nevent: {name}\ndata: {payload}\n\n".encode())
                        self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    pass

            def _stream(self):
                self.send_response(200)
                self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
                self.send_header("Cache-Control", "no-cache")
                self.end_headers()
                with preview.cond:
                    preview.viewers += 1
                seen = -1
                try:
                    while True:
                        with preview.cond:
                            preview.cond.wait_for(lambda: preview.seq != seen, timeout=5)
                            if preview.seq == seen or preview.jpeg is None:
                                continue  # no new frame (e.g. camera reconnecting)
                            jpeg, seen = preview.jpeg, preview.seq
                        self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                                         + str(len(jpeg)).encode() + b"\r\n\r\n" + jpeg + b"\r\n")
                except (BrokenPipeError, ConnectionResetError):
                    pass
                finally:
                    with preview.cond:
                        preview.viewers -= 1

        return Handler


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--weights", default=str(ROOT / "weights" / "best.pt"))
    p.add_argument("--camera", type=camera_source, default=0,
                   help="device index, video file or stream URL")
    p.add_argument("--conf", type=float, default=0.7)
    p.add_argument("--alert-frames", type=int, default=10,
                   help="consecutive frames with a fall before showing the alert")
    p.add_argument("--headless", action="store_true",
                   help="no window: log FALL DETECTED / CLEAR transitions to stdout (for Docker)")
    p.add_argument("--http-port", "--preview-port", dest="http_port", type=int, default=None,
                   help="serve the live view (/), MJPEG (/video) and fall events (/events) on PORT")
    p.add_argument("--ntfy-url", default=None,
                   help="ntfy topic URL for phone alerts, e.g. http://ntfy/opora-falls (off if unset)")
    p.add_argument("--escalate-after", type=float, default=20,
                   help="seconds without a response in the UI before the phone alert")
    p.add_argument("--alert-text", default=DEFAULT_ALERT_TEXT)
    p.add_argument("--ui-url", default=None, help="opened when the phone notification is tapped")
    args = p.parse_args()

    device = "mps" if torch.backends.mps.is_available() else ("0" if torch.cuda.is_available() else "cpu")
    model = YOLO(args.weights)
    # Only classes with "fall" in the name trigger the alert (e.g. "Fallen", "Fall-Detected");
    # other classes such as "Sitting"/"Standing" are still drawn but don't raise the alarm.
    fall_ids = {i for i, n in model.names.items() if "fall" in n.lower()}
    print(f"Classes: {model.names}  -> alert on {sorted(model.names[i] for i in fall_ids)}")

    # Up before the camera: the UI can subscribe while a phone stream is still connecting.
    escalator = Escalator(args.ntfy_url or None, args.escalate_after, args.alert_text, args.ui_url or None)
    if escalator.ntfy_url:
        print(f"Phone alert via {escalator.ntfy_url} if nobody responds within {args.escalate_after:g} s", flush=True)

    # One-time alert: after the first fall is sent, further falls are ignored until someone
    # re-arms it (POST /reset, the button on the live view, or `r` in the window).
    armed = threading.Event()
    armed.set()

    def reset():
        if not armed.is_set():
            print(f"{time.strftime('%Y-%m-%dT%H:%M:%S')} Alert re-armed", flush=True)
        armed.set()
        if preview:
            preview.broadcast("armed")  # every open UI hides its reset button

    preview = None
    if args.http_port is not None:
        preview = DetectorServer(args.http_port, on_ack=escalator.ack, on_reset=reset, is_armed=armed.is_set)
        print(f"Live view on http://localhost:{preview.port}/, fall events on /events", flush=True)

    cap = open_capture(args.camera)
    if not cap.isOpened():
        raise SystemExit(f"Could not open camera {args.camera}. "
                         "On macOS, allow camera access for your terminal in System Settings > Privacy & Security > Camera.")

    print(f"Reading from camera {args.camera!r} on device {device}"
          f"{' (headless)' if args.headless else ''}", flush=True)

    streak, alerting, sent, last, fps = 0, False, False, time.time(), 0.0
    while True:
        ok, frame = cap.read()
        if not ok:
            if not is_stream(args.camera):
                break
            # Phone locked, app closed or Wi-Fi blip: keep the last alert state and reconnect.
            print(f"Stream lost, reconnecting to {args.camera}", flush=True)
            cap.release()
            time.sleep(RECONNECT_DELAY_S)
            cap = open_capture(args.camera)
            continue

        result = model.predict(frame, conf=args.conf, device=device, verbose=False)[0]

        fallen = any(int(c) in fall_ids for c in result.boxes.cls)
        streak = streak + 1 if fallen else 0

        now = time.time()
        # Smoothed so the overlay is readable rather than jumping every frame.
        inst, last = 1 / max(now - last, 1e-6), now
        fps = inst if fps == 0 else 0.9 * fps + 0.1 * inst

        # Report state changes only: one `fall` per incident, then `clear` once nobody is down.
        change = None
        if streak >= args.alert_frames and not alerting:
            alerting, change = True, "fall"
        elif streak == 0 and alerting:
            alerting, change = False, "clear"
        stamp = time.strftime('%Y-%m-%dT%H:%M:%S')
        if change == "fall" and not armed.is_set():
            sent = False
            print(f"{stamp} FALL DETECTED - ignored, alert already sent (reset to re-arm)", flush=True)
        elif change == "fall":
            armed.clear()
            sent = True
            print(f"{stamp} FALL DETECTED", flush=True)
            escalator.start(preview.broadcast("fall") if preview else f"local-{time.time():.0f}")
        elif change == "clear":
            print(f"{stamp} CLEAR", flush=True)
            if sent and preview:  # only clear the fall the UI was actually told about
                preview.broadcast("clear")

        if args.headless and not (preview and preview.has_viewers()):
            continue

        annotated = result.plot()
        if streak >= args.alert_frames:
            h, w = annotated.shape[:2]
            cv2.rectangle(annotated, (0, 0), (w, 50), (0, 0, 255), -1)
            cv2.putText(annotated, "FALL DETECTED", (15, 36),
                        cv2.FONT_HERSHEY_SIMPLEX, 1.1, (255, 255, 255), 3)
        cv2.putText(annotated, f"{fps:.0f} FPS", (10, annotated.shape[0] - 12),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 255, 0), 2)
        if not armed.is_set():
            cv2.putText(annotated, "ALERT SENT - reset to re-arm", (110, annotated.shape[0] - 12),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 200, 255), 2)

        if preview:
            preview.publish(annotated)
        if args.headless:
            continue

        cv2.imshow("Fall Detection (q to quit, r to re-arm)", annotated)
        key = cv2.waitKey(1) & 0xFF
        if key == ord("q"):
            break
        if key == ord("r"):
            reset()

    cap.release()
    if not args.headless:
        cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
