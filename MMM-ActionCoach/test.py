#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 15초 윈도우 카운트(첫 감지부터 시작) + 대기 타임아웃(첫 감지 없으면 15초 후 스킵)
# JSON 이벤트(AC_EVT/AC_CHALLENGE_START/AC_CHALLENGE_RESULT/AC_SUMMARY) + DB 저장 1회

import os, cv2, math, argparse, json
import time as _time
from collections import deque
import pymysql

_now = _time.perf_counter

# ===== DB (환경변수에서 수신; node_helper가 주입) =====
DB_HOST    = os.getenv("DB_HOST", "211.110.140.202")
DB_USER    = os.getenv("DB_USER", "cbnu2025")
DB_PASS    = os.getenv("DB_PASS", "cbnu2025@")
DB_NAME    = os.getenv("DB_NAME", "cbnu2025")
DB_CHARSET = os.getenv("DB_CHARSET", "utf8mb4")
DB_PORT    = int(os.getenv("DB_PORT", "3306"))
TABLE_NAME = os.getenv("AC_TABLE", "headtap_missions")

# LOGIN_ID: --login-id > env(LOGIN_ID)
LOGIN_ID_ENV = (os.getenv("LOGIN_ID", "") or "").strip() or None

DDL_TABLE = f"""
CREATE TABLE IF NOT EXISTS `{TABLE_NAME}` (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  login_id VARCHAR(128) NULL,
  mission_name VARCHAR(64) NOT NULL,
  clap_count INT NOT NULL,
  head_tap_count INT NOT NULL,
  head_turn_count INT NOT NULL,
  target_count INT NOT NULL,
  completed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET={DB_CHARSET};
"""
INSERT_SQL = f"""
INSERT INTO `{TABLE_NAME}`
(login_id, mission_name, clap_count, head_tap_count, head_turn_count, target_count)
VALUES (%s, %s, %s, %s, %s, %s)
"""

def db_connect():
    return pymysql.connect(
        host=DB_HOST,
        user=DB_USER,
        password=DB_PASS,
        database=DB_NAME,
        charset=DB_CHARSET,
        port=DB_PORT,
        use_unicode=True
    )

def ensure_table(conn):
    with conn.cursor() as cur:
        cur.execute(DDL_TABLE)
    conn.commit()

def save_mission(login_id, mission_name, counts, target_count):
    conn = db_connect()
    try:
        ensure_table(conn)
        with conn.cursor() as cur:
            cur.execute(INSERT_SQL, (
                login_id, mission_name,
                int(counts.get("CLAP", 0)),
                int(counts.get("HEAD TAP", 0)),
                int(counts.get("HEAD TURN", 0)),
                int(target_count),
            ))
        conn.commit()
        rid = cur.lastrowid
    finally:
        conn.close()
    return rid

# ===== MediaPipe =====
try:
    import mediapipe as mp
    from mediapipe.python.solutions.hands import HandLandmark as H
except ImportError:
    raise SystemExit("mediapipe not installed. Install mediapipe-rpi4==0.8.8")

# ---------- utils ----------
def l2(a, b): return math.hypot(a[0]-b[0], a[1]-b[1])
def norm_dist(a, b, scale): return 0.0 if not scale or scale <= 1e-6 else l2(a, b)/scale
def get_xy(lms, idx, w, h): p = lms[idx]; return (p.x*w, p.y*h)
def safe_xy_from(hand_lms, idx, w, h):
    try: p = hand_lms.landmark[idx]; return (p.x*w, p.y*h)
    except Exception: return None
def unit(vx, vy):
    n = math.hypot(vx, vy); return (0.0, 0.0) if n < 1e-9 else (vx/n, vy/n)
def dot(ax, ay, bx, by): return ax*bx + ay*by

# ---------- 기본 설정 ----------
DEVICE_INDEX = 0
WIDTH, HEIGHT, FPS = 640, 360, 24

# Face landmarks
IDX_NOSE = 1
IDX_FOREHEAD_SET = [10, 338, 297, 332, 284]
IDX_EYE_L, IDX_EYE_R = 33, 263
IDX_EAR_L, IDX_EAR_R = 234, 454

# 파라미터
CLAP_DIST = 0.12
CLAP_APPROACH_DV = 0.05
CLAP_FACE_AVOID = 0.20
CLAP_COOLDOWN = 0.8

HEAD_Y_OFFSET = 0.65
HEAD_R_EAR_RATIO = 0.58
HEAD_BAND = 0.10
TAP_APPROACH_DV = 0.020
TAP_DIR_COS = 0.25
TAP_DWELL_FR = 1
TAP_FACE_SEP = 0.18
TAP_COOLDOWN = 0.8

FINGERTIPS = [H.INDEX_FINGER_TIP, H.MIDDLE_FINGER_TIP, H.THUMB_TIP]

TURN_YAW_THRESH = 0.22
TURN_HOLD_FR = 4
TURN_COOLDOWN = 0.8

MISSION_NAME = "ActionCoach-Sequential"
TARGET_COUNT = 3  # UI 표시에만 사용

# 15초 측정(윈도우) + 15초 대기(첫 감지 없으면 스킵)
DEFAULT_CHALLENGE_SECONDS = {"CLAP": 15.0, "HEAD TAP": 15.0, "HEAD TURN": 15.0}
DEFAULT_IDLE_WAIT_SECONDS = {"CLAP": 15.0, "HEAD TAP": 15.0, "HEAD TURN": 15.0}

# ===== Camera =====
def open_cam(src, w, h, fps):
    cap = cv2.VideoCapture(src, cv2.CAP_V4L2)
    if not cap.isOpened(): cap = cv2.VideoCapture(src)
    if cap.isOpened():
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, w);  cap.set(cv2.CAP_PROP_FRAME_HEIGHT, h)
        cap.set(cv2.CAP_PROP_FPS, fps)
        try: cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
        except Exception: pass
        try: cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        except Exception: pass
    return cap

# ===== HUD =====
def draw_hud(frame, counts, target, mission_done, last_hit, now, phase,
             challenge_started_at, challenge_deadline, challenge_resolved, phase_entered_at, idle_wait_secs, measuring_secs):
    x0, y0 = 8, 10; pad = 6; line_h = 22
    rows = [("CLAP", counts["CLAP"]), ("HEAD TAP", counts["HEAD TAP"]), ("HEAD TURN", counts["HEAD TURN"])]
    phase_txt = ["▶ CLAP", "▶ HEAD TAP", "▶ HEAD TURN", "✓ COMPLETE"][phase if phase <= 3 else 3]
    w = 330; h = pad*2 + line_h*(len(rows)+4) + 8
    cv2.rectangle(frame, (x0-4, y0-6), (x0-4+w, y0-6+h), (0,0,0), -1)
    cv2.rectangle(frame, (x0-4, y0-6), (x0-4+w, y0-6+h), (60,60,60), 1)

    cv2.putText(frame, f"Sequence: CLAP → TAP → TURN", (x0, y0+14),
                cv2.FONT_HERSHEY_SIMPLEX, 0.48, (200,200,255), 1)
    cv2.putText(frame, f"Now: {phase_txt}", (x0, y0+14+line_h),
                cv2.FONT_HERSHEY_SIMPLEX, 0.60, (0,200,255), 2)

    y = y0 + 14 + line_h + pad
    # 타이머 표시: 측정 or 대기
    if phase < 3:
        if (challenge_started_at is not None) and (not challenge_resolved) and challenge_deadline:
            remain = max(0.0, challenge_deadline - now)
            cv2.putText(frame, f"Measuring: {remain:4.1f}s left (win {measuring_secs}s)", (x0, y+line_h),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.54, (255,200,120), 2)
        else:
            idle_rem = max(0.0, (phase_entered_at + idle_wait_secs) - now)
            cv2.putText(frame, f"Waiting first action: {idle_rem:4.1f}s", (x0, y+line_h),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.54, (180,180,180), 1)
    else:
        cv2.putText(frame, f"Challenge: -", (x0, y+line_h),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.6, (160,160,160), 1)
    y += line_h

    for name, val in rows:
        txt = f"{name}: {val}"
        highlight = (now - last_hit.get(name, 0.0) <= 0.8)
        color = (0,255,255) if highlight else (0,255,0)
        cv2.putText(frame, txt, (x0, y+line_h), cv2.FONT_HERSHEY_SIMPLEX, 0.6, color, 2)
        y += line_h

    if mission_done:
        cv2.putText(frame, "MISSION COMPLETE (saved)", (x0, y+line_h),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.65, (0,150,255), 2)

# ===== main =====
def main():
    try:
        cv2.setUseOptimized(True)
        cv2.setNumThreads(2)
    except Exception:
        pass

    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=str(DEVICE_INDEX))
    ap.add_argument("--width", type=int, default=WIDTH)
    ap.add_argument("--height", type=int, default=HEIGHT)
    ap.add_argument("--fps", type=int, default=FPS)
    ap.add_argument("--flip", action="store_true")
    ap.add_argument("--no-window", action="store_true")

    ap.add_argument("--mp-scale", type=float, default=0.75)

    # 15초 윈도우/대기 시간(필요시 변경 가능)
    ap.add_argument("--clap-sec", type=float, default=DEFAULT_CHALLENGE_SECONDS["CLAP"])
    ap.add_argument("--tap-sec", type=float, default=DEFAULT_CHALLENGE_SECONDS["HEAD TAP"])
    ap.add_argument("--turn-sec", type=float, default=DEFAULT_CHALLENGE_SECONDS["HEAD TURN"])
    ap.add_argument("--clap-wait", type=float, default=DEFAULT_IDLE_WAIT_SECONDS["CLAP"])
    ap.add_argument("--tap-wait", type=float, default=DEFAULT_IDLE_WAIT_SECONDS["HEAD TAP"])
    ap.add_argument("--turn-wait", type=float, default=DEFAULT_IDLE_WAIT_SECONDS["HEAD TURN"])

    # 민감도/쿨다운
    ap.add_argument("--clap-cd", type=float, default=CLAP_COOLDOWN)
    ap.add_argument("--tap-cd", type=float, default=TAP_COOLDOWN)
    ap.add_argument("--turn-cd", type=float, default=TURN_COOLDOWN)

    # ✅ 로그인 ID CLI 인자 (node_helper가 --login-id 넘겨줄 수 있음)
    ap.add_argument("--login-id", type=str, default=None)

    args = ap.parse_args()

    # ── 로그인 ID 합치기: CLI 우선 → ENV ─────────────────────────────────────
    login_id = (args.login_id or LOGIN_ID_ENV or "").strip() or None

    # ── 부팅 로그 (JSON) ──────────────────────────────────────────────────────
    print(json.dumps({
        "type": "AC_BOOT",
        "login_id": login_id,
        "db": {"host": DB_HOST, "user": DB_USER, "name": DB_NAME, "charset": DB_CHARSET, "port": DB_PORT, "table": TABLE_NAME}
    }, ensure_ascii=False), flush=True)

    # ── DB 접속/테이블 보장 체크 ───────────────────────────────────────────────
    try:
        conn = db_connect()
        ensure_table(conn)
        conn.close()
        print(json.dumps({"type":"AC_DB_READY","ok":True}, ensure_ascii=False), flush=True)
    except Exception as e:
        print(json.dumps({"type":"AC_DB_READY","ok":False,"error":str(e)}, ensure_ascii=False), flush=True)

    src = int(args.src) if str(args.src).isdigit() else args.src
    cap = open_cam(src, args.width, args.height, args.fps)
    if not cap or not cap.isOpened():
        print(json.dumps({"type":"AC_FATAL","error":"Cannot open camera"}, ensure_ascii=False), flush=True)
        raise SystemExit("Cannot open camera. Check --src")

    clap_cooldown = float(args.clap_cd)
    tap_cooldown  = float(args.tap_cd)
    turn_cooldown = float(args.turn_cd)

    MEASURE_SECONDS = {"CLAP": float(args.clap_sec), "HEAD TAP": float(args.tap_sec), "HEAD TURN": float(args.turn_sec)}
    IDLE_WAIT_SECONDS = {"CLAP": float(args.clap_wait), "HEAD TAP": float(args.tap_wait), "HEAD TURN": float(args.turn_wait)}

    mp_h = mp.solutions.holistic
    hol = mp_h.Holistic(
        static_image_mode=False, model_complexity=0, smooth_landmarks=True,
        enable_segmentation=False, refine_face_landmarks=False,
        min_detection_confidence=0.5, min_tracking_confidence=0.5,
    )

    # ===== states =====
    hist_len = 5
    left_hist, right_hist = deque(maxlen=hist_len), deque(maxlen=hist_len)
    tap_contact = 0
    last_tap_t = 0.0
    last_turn_t = 0.0
    turn_hold = 0
    turn_active = False

    counts = {"CLAP": 0, "HEAD TAP": 0, "HEAD TURN": 0}
    mission_done = False
    mission_saved = False
    last_hit = {"CLAP": 0.0, "HEAD TAP": 0.0, "HEAD TURN": 0.0}

    # phase: 0=CLAP, 1=HEAD TAP, 2=HEAD TURN, 3=DONE
    phase = 0
    PHASE_NAME = {0:"CLAP", 1:"HEAD TAP", 2:"HEAD TURN", 3:"DONE"}

    # 타이머(측정/대기)
    challenge_started_at = None
    challenge_deadline = None
    challenge_resolved = True  # 측정 전에는 True
    phase_entered_at = _now()  # 각 phase 진입 시각

    def log_challenge_start(now_ts):
        pname = PHASE_NAME[phase]
        secs = MEASURE_SECONDS[pname]
        print(json.dumps({
            "type":"AC_CHALLENGE_START",
            "phase": pname,
            "deadline_sec": secs,
            "ts": now_ts,
            "login_id": login_id
        }, ensure_ascii=False), flush=True)

    def log_challenge_result(now_ts, passed, reason, elapsed=None):
        pname = PHASE_NAME[phase]
        print(json.dumps({
            "type":"AC_CHALLENGE_RESULT",
            "phase": pname,
            "passed": bool(passed),
            "reason": reason,
            "elapsed": elapsed,
            "ts": now_ts,
            "login_id": login_id
        }, ensure_ascii=False), flush=True)

    def start_measure_window(now_ts):
        nonlocal challenge_started_at, challenge_deadline, challenge_resolved
        if phase >= 3: return
        challenge_started_at = now_ts
        challenge_deadline = now_ts + MEASURE_SECONDS[PHASE_NAME[phase]]
        challenge_resolved = False
        log_challenge_start(now_ts)

    def close_measure_window_and_advance(now_ts, reason="window_closed"):
        """15초 윈도우 종료 → 결과 로그 → 다음 단계"""
        nonlocal phase, mission_done, challenge_started_at, challenge_deadline, challenge_resolved, phase_entered_at
        elapsed = None if challenge_started_at is None else round(now_ts - challenge_started_at, 3)
        log_challenge_result(now_ts, True, reason, elapsed)
        challenge_started_at = None
        challenge_deadline = None
        challenge_resolved = True

        # 다음 단계로
        if phase < 2:
            phase += 1
            phase_entered_at = now_ts
            print(f"[EVENT] NEXT STEP: {PHASE_NAME[phase]}", flush=True)
        else:
            mission_done = True
            phase = 3
            print("✅ MISSION COMPLETE! Sequence done.", flush=True)

    def skip_phase_no_activity(now_ts):
        """첫 감지 없이 대기 타임아웃 → 0회로 스킵"""
        nonlocal phase, mission_done, challenge_started_at, challenge_deadline, challenge_resolved, phase_entered_at
        log_challenge_result(now_ts, False, "no_activity", elapsed=0.0)
        challenge_started_at = None
        challenge_deadline = None
        challenge_resolved = True
        if phase < 2:
            phase += 1
            phase_entered_at = now_ts
            print(f"[EVENT] NEXT STEP: {PHASE_NAME[phase]}", flush=True)
        else:
            mission_done = True
            phase = 3
            print("✅ MISSION COMPLETE! Sequence done.", flush=True)

    print("Running (15s window per phase; counts are within-window only)")

    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                continue

            if args.flip:
                frame = cv2.flip(frame, 1)
            h, w = frame.shape[:2]
            now = _now()

            # Mediapipe
            rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            scale_mp = float(args.mp_scale)
            if 0.1 < scale_mp < 1.0:
                small = cv2.resize(rgb, (int(w*scale_mp), int(h*scale_mp)), interpolation=cv2.INTER_LINEAR)
                res = hol.process(small)
            else:
                res = hol.process(rgb)

            # ----- face & scale -----
            scale = nose = forehead = ear_l = ear_r = None
            if res.face_landmarks:
                lms = res.face_landmarks.landmark
                try:
                    eye_l = get_xy(lms, IDX_EYE_L, w, h)
                    eye_r = get_xy(lms, IDX_EYE_R, w, h)
                    scale = l2(eye_l, eye_r)
                    nose = get_xy(lms, IDX_NOSE, w, h)
                    fpts = [get_xy(lms, i, w, h) for i in IDX_FOREHEAD_SET]
                    forehead = (sum(p[0] for p in fpts)/len(fpts), sum(p[1] for p in fpts)/len(fpts))
                    ear_l = get_xy(lms, IDX_EAR_L, w, h)
                    ear_r = get_xy(lms, IDX_EAR_R, w, h)
                except Exception:
                    pass

            # ----- hands tips -----
            lt = rt = None
            if res.left_hand_landmarks:
                for idx in FINGERTIPS:
                    lt = safe_xy_from(res.left_hand_landmarks, idx, w, h)
                    if lt: break
            if res.right_hand_landmarks:
                for idx in FINGERTIPS:
                    rt = safe_xy_from(res.right_hand_landmarks, idx, w, h)
                    if rt: break

            # ================= CLAP =================
            clap = False
            if phase == 0 and lt and rt and scale:
                dist = norm_dist(lt, rt, scale)
                dv = 0.0 if not hasattr(main, "_prev_dist") else (main._prev_dist - dist)
                main._prev_dist = dist
                far_from_face = True
                if nose and forehead:
                    for tip in (lt, rt):
                        if min(norm_dist(tip, nose, scale), norm_dist(tip, forehead, scale)) < CLAP_FACE_AVOID:
                            far_from_face = False; break
                if (dist < CLAP_DIST and dv > CLAP_APPROACH_DV and far_from_face
                        and (now - getattr(main, "_last_clap_t", 0.0)) > CLAP_COOLDOWN):
                    clap = True; main._last_clap_t = now
                cv2.putText(frame, f"Hands:{dist:.2f} dv:{dv:+.2f}", (10, 24),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.6, (230,230,230), 2)

            # ================= HEAD TAP =================
            tap = False
            def upd(hist, tip_xy, d): hist.append((now, d, tip_xy)); return hist
            def speed_dir(hist, center):
                if len(hist) < 2: return 0.0, 0.0, (0,0)
                (_, d1, p1) = hist[-2]; (_, d2, p2) = hist[-1]
                dv_local = (d1 - d2); mvx, mvy = (p2[0]-p1[0], p2[1]-p1[1])
                nx, ny = (p2[0]-center[0], p2[1]-center[1])
                ux, uy = unit(mvx, mvy); vx, vy = unit(nx, ny)
                return dv_local, dot(ux, uy, vx, vy), (nx, ny)

            if scale and forehead and ear_l and ear_r:
                ear_mid = ((ear_l[0]+ear_r[0])/2, (ear_l[1]+ear_r[1])/2)
                eye_dist = scale
                C = (ear_mid[0], forehead[1] - HEAD_Y_OFFSET*eye_dist)
                R = HEAD_R_EAR_RATIO * l2(ear_l, ear_r)

                if lt: upd(left_hist, lt, abs(l2(lt, C)-R)/eye_dist)
                else: left_hist.clear()
                if rt: upd(right_hist, rt, abs(l2(rt, C)-R)/eye_dist)
                else: right_hist.clear()

                cand = []
                if len(left_hist) >= 2:
                    dvL, cosL, _ = speed_dir(left_hist, C); dL = left_hist[-1][1]
                    cand.append(("L", dL, dvL, cosL, lt))
                if len(right_hist) >= 2:
                    dvR, cosR, _ = speed_dir(right_hist, C); dR = right_hist[-1][1]
                    cand.append(("R", dR, dvR, cosR, rt))

                def away_from_face(pt):
                    if not pt or not (nose and forehead): return True
                    return min(norm_dist(pt, nose, scale), norm_dist(pt, forehead, scale)) >= TAP_FACE_SEP

                if cand and phase == 1:
                    cand.sort(key=lambda x: (x[1], -x[2]))
                    _, d, dv_best, cos_dir, tip = cand[0]
                    near_surface = d < HEAD_BAND
                    fast = dv_best > TAP_APPROACH_DV
                    toward = cos_dir >= TAP_DIR_COS
                    face_ok = away_from_face(tip)
                    if (near_surface and fast and toward and face_ok and (now - last_tap_t) > TAP_COOLDOWN):
                        tap_contact = getattr(main, "_tap_contact", 0) + 1
                        main._tap_contact = tap_contact
                        if tap_contact >= TAP_DWELL_FR:
                            tap = True; last_tap_t = now; main._tap_contact = 0
                    else:
                        if not near_surface:
                            main._tap_contact = 0

                    cv2.circle(frame, (int(C[0]), int(C[1])), max(1, int(R)), (0,255,0), 1)
                    cv2.putText(frame, f"HeadTap d:{d:.2f} dv:{dv_best:+.2f} cos:{cos_dir:+.2f}",
                                (10, 46), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (230,230,230), 2)

            # ================= HEAD TURN =================
            turn_event = False
            if phase == 2 and nose and ear_l and ear_r:
                dl = l2(nose, ear_l); dr = l2(nose, ear_r)
                yaw = (dr - dl) / (dr + dl) if (dl + dr) > 1e-6 else 0.0
                if abs(yaw) >= TURN_YAW_THRESH:
                    turn_hold += 1
                else:
                    turn_hold = 0; turn_active = False
                if (turn_hold >= TURN_HOLD_FR and (now - last_turn_t) > TURN_COOLDOWN and not turn_active):
                    turn_event = True; turn_active = True; last_turn_t = now
                cv2.putText(frame, f"YAW:{yaw:+.2f}", (10, 68),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.6, (230,230,230), 2)

            # ===== 윈도우 종료/대기 스킵 체크 =====
            if (phase < 3) and (challenge_started_at is not None) and (not challenge_resolved) and challenge_deadline:
                if now > challenge_deadline:
                    close_measure_window_and_advance(now, reason="window_closed")

            if (phase < 3) and (challenge_started_at is None):
                if now - phase_entered_at > DEFAULT_IDLE_WAIT_SECONDS[PHASE_NAME[phase]]:
                    skip_phase_no_activity(now)

            # ===== 미션(카운트는 '윈도우 안에서만' 증가) =====
            if not mission_done:
                # CLAP
                if phase == 0 and clap:
                    if challenge_started_at is None:
                        start_measure_window(now)  # 첫 감지 → 윈도우 시작
                    if (challenge_started_at is not None) and (not challenge_resolved) and (now <= challenge_deadline):
                        counts["CLAP"] += 1; last_hit["CLAP"] = now
                        print(json.dumps({"type":"AC_EVT","event":"CLAP","count":counts["CLAP"],
                                          "ts":now, "login_id":login_id}, ensure_ascii=False), flush=True)

                # HEAD TAP
                elif phase == 1 and tap:
                    if challenge_started_at is None:
                        start_measure_window(now)
                    if (challenge_started_at is not None) and (not challenge_resolved) and (now <= challenge_deadline):
                        counts["HEAD TAP"] += 1; last_hit["HEAD TAP"] = now
                        print(json.dumps({"type":"AC_EVT","event":"HEAD_TAP","count":counts["HEAD TAP"],
                                          "ts":now, "login_id":login_id}, ensure_ascii=False), flush=True)

                # HEAD TURN
                elif phase == 2 and turn_event:
                    if challenge_started_at is None:
                        start_measure_window(now)
                    if (challenge_started_at is not None) and (not challenge_resolved) and (now <= challenge_deadline):
                        counts["HEAD TURN"] += 1; last_hit["HEAD TURN"] = now
                        print(json.dumps({"type":"AC_EVT","event":"HEAD_TURN","count":counts["HEAD TURN"],
                                          "ts":now, "login_id":login_id}, ensure_ascii=False), flush=True)

            # ===== HUD =====
            cur_name = PHASE_NAME[phase] if phase < 3 else "DONE"
            draw_hud(frame, counts, TARGET_COUNT, mission_done, last_hit, now, phase,
                     challenge_started_at, challenge_deadline, challenge_resolved,
                     phase_entered_at, DEFAULT_IDLE_WAIT_SECONDS.get(cur_name, 15.0), MEASURE_SECONDS.get(cur_name, 15.0))

            # ===== 종료시 DB 저장 =====
            if mission_done and not mission_saved:
                try:
                    rid = save_mission(login_id, MISSION_NAME, counts, TARGET_COUNT)
                    mission_saved = True
                    print(json.dumps({
                        "type": "AC_SUMMARY",
                        "ok": True, "saved": True, "row_id": int(rid),
                        "table": TABLE_NAME, "login_id": login_id,
                        "mission_name": MISSION_NAME, "counts": counts
                    }, ensure_ascii=False), flush=True)
                except Exception as e:
                    mission_saved = True
                    print(json.dumps({"type":"AC_SUMMARY","ok": False, "error": f"DB save failed: {e}",
                                      "login_id": login_id, "counts": counts}, ensure_ascii=False), flush=True)

            # ===== 화면 표시 =====
            if not args.no_window:
                cv2.imshow("Gesture Detector (15s-window)", frame)
                _ = cv2.waitKey(1) & 0xFF

    finally:
        try: hol.close()
        except Exception: pass
        try: cap.release()
        except Exception: pass
        try: cv2.destroyAllWindows()
        except Exception: pass

if __name__ == "__main__":
    main()
