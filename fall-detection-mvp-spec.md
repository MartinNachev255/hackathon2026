# Spec: Fall detection for care homes – 20-hour MVP

Status: agreed scope after interview (2026-11-28). **This spec overrides `CLAUDE.md` wherever they differ.** Items marked *(default)* were not decided by the team; Claude Code may use them as-is, and the team can change them.

## 1\. Constraints

| Constraint | Value |
| :---- | :---- |
| Team | 4 people, all roughly full-stack → split by component |
| Build time | \~20 hours total (excluding slides and documents) |
| Lottery NFR | **\#5 Swappable cryptography**: signing **and** encryption algorithms can be replaced without rewriting the app |
| Demo laptop OS | Unknown → everything must run on Windows, macOS and Linux |
| Hackathon direction | 2 – Подкрепа за хора в нужда и достъпност |
| Data | Synthetic only; team members appear on the webcam for the demo |

## 2\. Scope

### In (must work end to end)

1. **Live webcam fall detectiozzn** (skeleton keypoints, hand-tuned rules), running natively on any OS.  
2. **Wristband simulator \+ fusion**: a band impact upgrades an alert, and covers falls the camera can't see (bathroom, behind the bed).  
3. **Station screen**: a grid of 10 rooms with text status, a repeating chime until someone acknowledges, and screen-reader announcements.  
4. **Telegram bot in a shift group chat** with "Отивам" / "Нужна е помощ" buttons. Everyone on shift receives every alert.  
5. **Swappable signing \+ encryption** of device events, **hot-swapped by editing a YAML file without a restart**, with a grace period.  
6. **Eval script**: precision, recall, F1 and detection latency on recorded keypoint sequences.

### Mocked (interface exists, no real provider)

- Phone call with text-to-speech (logged as "would call shift lead").  
- SMS, web push, door light, nurse-station speaker.

### Out (future work; record in the journal as dropped)

- Bed-exit detection; vitals deviation (pulse/SpO₂ baselines); floor-plan view (a grid is used instead); camera privacy schedule; stick-figure view; multi-person tracking; per-caregiver room assignment; real phone calls and SMS; integration with nurse-call or DECT systems; night vision; notifying families.

## 3\. Architecture

```
ROOM (edge, runs natively)                  │ TRUST BOUNDARY │   SERVER (docker compose)
                                            │                │
webcam → vision_agent ──signed+encrypted──▶ │ ─────────────▶ │  ingest API → crypto verify/decrypt
band_simulator ─────────signed+encrypted──▶ │ ─────────────▶ │        ↓
                                            │                │  fusion → alert service → audit log (SQLite)
                                            │                │        ↓                    ↓
                                            │                │  station screen (WS)   telegram bot (long polling)
```

- Raw frames never leave the `vision_agent` process: no disk writes, no network transfer, no logging.  
- Only events cross the boundary. Every event is signed and encrypted through the crypto provider (§6).  
- The Telegram bot uses **long polling**, not webhooks, so no public URL is needed for a laptop demo.  
- Stack *(default)*: Python 3.11, FastAPI, SQLite, pytest, Python's `cryptography` library, MediaPipe Pose (single person, cross-platform; check the installed version and prefer the Tasks API `PoseLandmarker`), `python-telegram-bot`, and a vanilla HTML/JS frontend served by FastAPI (no build step).

### Startup (≤ 3 commands)

```
git clone <repo> && cd <repo>
docker compose up                             # server + station screen + band simulator + replay vision agent
python -m vision_agent --source webcam        # optional live mode, native on Win/macOS/Linux (pip install -r vision_agent/requirements.txt)
```

`docker compose up` alone gives a full demo using replayed keypoints. The Telegram token in `.env` is optional; without it, the Telegram channel falls back to the mock.

## 4\. Detection

### Vision agent (MediaPipe Pose, single person)

Rules (all thresholds in `config/vision.yaml`):

| Event | Rule *(default thresholds)* |
| :---- | :---- |
| `FALL_SUSPECTED` | Hip-centre y increases by \> 0.25 (normalised frame height) within ≤ 1.0 s **and** torso angle \> 60° from vertical |
| `PERSON_ON_FLOOR` | After `FALL_SUSPECTED`: torso stays \> 60° from vertical and hips stay low for ≥ 10 s (demo profile: 5 s) |

- Smooth keypoints with a 5-frame moving average. Ignore keypoints with visibility \< 0.5.  
- **Occlusion** (person lost mid-fall): vision raises nothing; the wristband's `IMPACT_THEN_STILL` covers it.  
- **Several people in frame**: no tracking. While a room's alert is `ACKNOWLEDGED`, new vision events for that room are **suppressed** until it is resolved, because the caregiver helping will look like a second fall.  
- Modes: `--source webcam`, `--source replay --file samples/x.json`, `--record out.json` (saves **keypoints only**).

### Band simulator

- 10 residents (`R01`–`R10`), one band each, emitting every 5 s.  
- Only scenario needed: `impact_then_still` (acceleration \> 2.5 g, then \< 0.1 g variation for ≥ 30 s; demo profile: 10 s). Optionally `band_off`.  
- Scenario trigger: CLI or a button on a small demo page.

### Fusion (per room, 2-minute window)

| Signals | Level | Station text |
| :---- | :---- | :---- |
| `PERSON_ON_FLOOR` \+ `IMPACT_THEN_STILL` | **HIGH** | „Вероятно падане – проверете обитателя“ |
| `PERSON_ON_FLOOR` only | **MEDIUM** | „Обитател на пода – проверете“ |
| `IMPACT_THEN_STILL` only | **MEDIUM** | „Удар без движение – проверете“ |

- One open alert per room. Levels can only go up automatically, never down. Only a human resolves an alert.  
- Wording describes observations only, never a diagnosis.

## 5\. Alerting

### Lifecycle

`OPEN` → `ACKNOWLEDGED` („Отивам“, shows who) → `RESOLVED` (outcome: `Добре` / `Нужна беше помощ` / `Фалшива тревога`).

- An acknowledgement from any channel (station button or Telegram button) stops escalation everywhere. Acks are idempotent.  
- „Нужна е помощ“ re-posts to the group with an @mention of everyone on shift: "second person needed".

### Escalation ladder *(default)*

| Time after OPEN | Action |
| :---- | :---- |
| 0 s | Station: chime (HIGH repeats every 10 s, MEDIUM every 30 s, until acknowledged) \+ `aria-live` announcement. Telegram group message with buttons. |
| \+60 s | Telegram re-post with @mentions of everyone on shift |
| \+3 min | **Mock** phone call to the shift lead (shown in the audit log and on the station screen) |

Demo profile: 10 s / 30 s.

### Telegram

- One shift group chat. When someone taps a button, the bot edits the message to show who took the alert ("Пое: Мария, 03:14").  
- **Allow-list**: staff link their Telegram account once with `/start <code>`, where the code is shown on the station screen. Presses from unknown users are ignored and logged.  
- Message content is minimal: room number, level and observation only ("Стая 12 – ВИСОКА – вероятно падане"). Never names or IDs.

### Station screen

- A grid of 10 room cards. Status is shown as text \+ icon \+ colour (never colour alone). The active alert card is enlarged at the top.  
- Buttons: Отивам / Нужна е помощ / Resolve with outcome.  
- Accessibility: keyboard navigation, visible focus, `aria-live="assertive"` for HIGH alerts, WCAG AA contrast.  
- A Telegram linking panel and an audit log view (simple table).

## 6\. Cryptography (lottery NFR \#5)

### Interface

```py
class Signer(Protocol):
    alg_id: str                                   # "ed25519" | "ecdsa-p256"
    def sign(self, data: bytes, key) -> bytes: ...
    def verify(self, data: bytes, sig: bytes, pubkey) -> bool: ...

class Cipher(Protocol):
    alg_id: str                                   # "aes-256-gcm" | "chacha20-poly1305"
    def encrypt(self, plaintext: bytes, key, aad: bytes) -> tuple[bytes, bytes]: ...  # (nonce, ciphertext)
    def decrypt(self, nonce: bytes, ciphertext: bytes, key, aad: bytes) -> bytes: ...
```

A registry maps `alg_id` to its implementation. Adding an algorithm means one new class plus a registry entry, with no other code changes. That is the claim to demonstrate.

### Envelope (device → server)

```json
{"v":1, "device_id":"cam-room-12", "sig_alg":"ed25519", "enc_alg":"aes-256-gcm",
 "key_id":"cam-room-12/2026-11-28a", "nonce":"…b64…", "ciphertext":"…b64…", "sig":"…b64…", "ts":"…"}
```

- Encrypt, then sign over (header fields \+ nonce \+ ciphertext). The header is also passed as AAD.  
- The server rejects any envelope with a missing or invalid signature, an unknown device, or an algorithm outside the current allow-list. Every rejection goes to the audit log.  
- Replay protection *(default)*: reject timestamps more than 60 s old and nonces already seen.

### Hot swap without restart

- `config/crypto.yaml` defines `signing: ed25519`, `encryption: aes-256-gcm` and `grace_period_s: 30`.  
- Server and agents check the file's modification time every 1 s (cross-platform; no file-watcher dependency) and reload on change.  
- After a swap, the server accepts **both old and new** algorithms for `grace_period_s`, then only the new ones. Swap and grace-period expiry are written to the audit log.

### Keys

- `scripts/keygen.py` pre-generates, per device and algorithm, a signing key pair and a symmetric encryption key into `./keys/` (mounted into containers, git-ignored).  
- The server holds device public keys and symmetric keys. Devices hold their own private key and symmetric key.  
- Real provisioning and key rotation are future work. State this as a known limitation.

### Required tests

- Round trip for every signing × encryption combination (2 × 2).  
- Hot swap during a live event stream: no fall event lost; old algorithm accepted inside the grace window and rejected after it.  
- 20 forged events (wrong key, tampered ciphertext, unknown device, replayed nonce) → 20 rejections and 20 audit entries.  
- Adding a dummy third algorithm in a test registry works without touching application code.

## 7\. Data (SQLite)

`rooms`, `residents` (pseudonymous ID ↔ display name; never sent to devices or Telegram), `staff` (name, telegram\_user\_id, on\_shift), `alerts` (room, level, state, timestamps, acknowledged\_by, outcome), `events` (decrypted device events), `audit_log` (append-only: events, alerts, acks, escalations, crypto swaps, rejections).

## 8\. Evaluation

- Record with `--record`, keypoints only. Realistic set for 20 h: **10 falls, 10 deliberate sit-downs on the floor, 5 bends to pick something up, 5 lie-downs on a bed or mat**. Fall slowly onto a mat.  
- `eval/run_eval.py` prints a confusion matrix, precision, recall, F1 and mean time from impact to `PERSON_ON_FLOOR`.  
- Second run: fusion on vs. vision only, using simulated band events paired with the recordings → compare false alarms.  
- Synthetic keypoint generator (`samples/generate.py`) so CI tests run without recordings.

## 9\. Demo plan (6 minutes)

1. Station screen with 10 calm rooms; Telegram group visible on a phone (mirrored on the projector).  
2. **Live:** a teammate falls on a mat in front of the webcam. MEDIUM after about 10 s; the band simulator fires an impact, which upgrades the alert to HIGH. Chime plays, Telegram message arrives, someone taps „Отивам“, the message updates with who took it, the station stops chiming, then the alert is resolved.  
3. **Crypto:** edit `crypto.yaml` live (Ed25519 → ECDSA P-256, AES-GCM → ChaCha20). Events keep flowing; a forged event is shown rejected in the audit log.  
4. **Backup** *(strongly recommended)*: a "Replay fall" button on the demo page in case lighting or the camera fails live.

## 10\. Work split (4 people, \~20 h)

| Person | Component | Hours (approx.) |
| :---- | :---- | :---- |
| A | Vision agent (MediaPipe, rules, record/replay), eval script, recordings | 20 |
| B | Server: ingest, fusion, alert service, escalation, Telegram bot | 20 |
| C | Crypto provider, envelope, hot swap, keygen, crypto tests, band simulator | 20 |
| D | Station screen (grid, chime, accessibility), demo page, Docker Compose, README | 20 |

Integration checkpoints: **h4**: the event envelope format is frozen and agreed. **h10**: end to end with mocks. **h16**: feature freeze, then only fixes, eval runs and the demo rehearsal.

## 11\. Decision journal entries this spec already gives you

1. **Technology:** MediaPipe Pose (single person, runs on every OS) vs. YOLO-Pose (multi-person, heavier install).  
2. **Dropped requirement:** floor plan, bed-exit detection, vitals deviation, privacy schedule; real phone calls and SMS.  
3. **UI:** room grid \+ chime until acknowledged vs. floor plan; text status vs. stick figure (privacy).  
4. **Architecture:** edge processing with a trust boundary at the camera; signed and encrypted envelope vs. TLS only.  
5. **Work organisation:** split by component with a frozen envelope contract at h4.  
6. **Build vs. buy:** buy the sensors (SafelyYou / Vayyar / Kepler exist), build the fusion \+ escalation layer.  
7. **Hot crypto swap with a grace period** vs. immediate rejection (risk of losing a fall event during the swap).  
8. **Suppress vision while acknowledged** vs. multi-person tracking; or **Telegram group \+ allow-list** vs. private messages.

## 12\. Top risks

| Risk | Likelihood / impact | Mitigation |
| :---- | :---- | :---- |
| MediaPipe install fails on a laptop's OS or Python version | M / H | Pin a Python version known to work; test on every team laptop in hour 1; replay mode as fallback |
| Lighting or camera angle breaks the live demo | M / H | Rehearse in the actual room; replay button |
| Hot swap loses events or gets stuck | M / M | Grace period plus a dedicated test |
| No internet at the venue → Telegram fails | M / M | The station screen works offline; show a recorded Telegram clip as backup |
| Scope creep beyond 20 h | H / H | This spec's out-of-scope list; feature freeze at h16 |

## 13\. Definition of done

- [ ] `docker compose up` gives a working demo with replay; live webcam mode works on the demo laptop.  
- [ ] Live fall → MEDIUM → band impact → HIGH → chime \+ Telegram → ack from Telegram stops the chime → resolve.  
- [ ] Unacknowledged alert escalates (re-post at \+60 s, mock call at \+3 min; 10 s / 30 s in the demo profile).  
- [ ] Crypto hot swap works without a restart; all crypto tests pass; forged events are 20/20 rejected.  
- [ ] Eval output (precision/recall/F1/latency \+ fusion comparison) is in the README.  
- [ ] Negative requirements are enforced by tests: no frames stored or sent; no names in Telegram messages; no automatic downgrade or closing of alerts.  
- [ ] `pytest` is green.