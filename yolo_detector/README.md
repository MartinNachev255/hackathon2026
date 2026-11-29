# YOLO fall detector (experimental)

A YOLO26n detector fine-tuned to put a box around fallen people. Not part of the MVP spec – an alternative/complement to the MediaPipe vision agent that also works with several people in frame.

**Test results** (422 held-out images): precision 86.4%, recall 83.0%, mAP50 87.7%, mAP50-95 60.6%. ~1 ms/image on an Apple M4 Pro. Weights: `weights/best.pt` (5.5 MB).

```bash
cd yolo_detector
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python webcam.py                      # red FALL DETECTED banner after 10 consecutive frames with a box at ≥ 0.7 confidence
.venv/bin/python webcam.py --conf 0.5 --alert-frames 5   # more sensitive
```

Uses a separate environment from the vision agent: `mediapipe` installs a conflicting OpenCV build.

## Docker

`docker compose up yolo-detector` (from the repo root) builds a CPU-only image and runs `webcam.py --headless`: no window, it logs `FALL DETECTED` / `CLEAR` transitions to stdout (`docker logs -f opora-yolo-detector`). The video source comes from `CAMERA` in the repo-root `.env` (copy `.env.example`).

**Live view:** open http://localhost:8081 (or http://localhost:8080/detector/ through the UI) to watch the annotated video (boxes, FALL DETECTED banner, FPS). The raw MJPEG stream is at `/video`. Frames are only drawn while someone is watching.

**Fall signal to the UI:** `/events` is a Server-Sent Events stream that sends `event: fall` once per confirmed fall (after `--alert-frames` consecutive frames) and `event: clear` when nobody is down any more. **Only one alert is sent:** after the first `fall`, further falls are logged as ignored and not sent to the UI or the phone until the alert is re-armed with the **Нулирай камерата** button that appears in the UI's top bar while the alert is spent, the **Reset alert** button on the live view (http://localhost:8081 or http://localhost:8080/detector/), `curl -X POST http://localhost:8081/reset`, or `r` in the OpenCV window (only when running `webcam.py` locally without `--headless`). `GET /status` returns `{"armed": bool}` and every reset broadcasts an `armed` event, so all open UIs stay in sync. Responding in the UI does not re-arm it. The UI subscribes through its nginx (`/detector/events`) and opens a MEDIUM alert "ULSIT Student has fallen in Hackathon Room" (see `ui/src/data/detector.ts`). While that alert is open, repeated falls don't add more; after it is resolved, the next fall raises a new one. Try it by hand: `curl -N http://localhost:8080/detector/events`.

**Phone alert if nobody responds:** when a camera fall is not answered in the UI ("Отивам" or closing the alert) within 20 s, the detector sends an urgent push through the `ntfy` container. Hiding the popup ("Скрий") doesn't count as a response, and if no UI is open at all the phone is alerted too. Only one countdown runs at a time: further falls detected while it is running (e.g. the detection flickering) share it, so the phone gets at most one alert per 20 s, and responding to the alert in the UI cancels it. Setup on the phone (same Wi-Fi): install the **ntfy** app, add a subscription with topic `opora-falls` and server `http://<PC-IP>:8090`. For a loud alarm, open the app's notification settings for the *Urgent* priority and pick an alarm sound / allow it to override Do Not Disturb. Set `UI_URL=http://<PC-IP>:8080` in `.env` to open the UI when the notification is tapped. Change the delay with `--escalate-after` in the compose file.

Outside Docker, `webcam.py --headless --http-port 8081` serves the same, and `npm run dev` in `ui/` proxies `/detector` to it.

### Phone as the camera

1. Install an IP-camera app on the phone and start its server:
   - Android: **IP Webcam** → `http://<phone-ip>:8080/video`, or **DroidCam** → `http://<phone-ip>:4747/video`
   - iPhone: any app that serves MJPEG or RTSP (e.g. an "IP camera" / RTSP server app); use the URL it shows.
2. Check the URL opens in a browser on the computer (phone and computer on the same Wi-Fi; guest networks often block device-to-device traffic).
3. Put it in `.env`: `CAMERA=http://192.168.1.50:8080/video`, then `docker compose up --build`.

The detector waits for the phone if it isn't streaming yet and reconnects if the stream drops (screen lock, app closed, Wi-Fi blip). It always analyses the newest frame, so slow inference skips frames instead of lagging behind. Keep the phone's screen on and the app in the foreground; lower the app's resolution (640×480 is plenty) to save CPU.

### USB webcam

```bash
docker compose -f docker-compose.webcam.yml up -d --build
```

Same stack, but the detector reads the host webcam `/dev/video0` (`CAMERA` in `.env` is ignored). Use `CAMERA_DEVICE=/dev/video2 docker compose -f docker-compose.webcam.yml up -d` for another device. Both setups use the same container names, so starting one replaces the other; `docker compose up -d` switches back to the phone.
