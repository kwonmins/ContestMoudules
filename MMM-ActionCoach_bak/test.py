#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 15초 “측정 창(첫 성공 순간부터 시작)” + “무활동 15초면 스킵”
# JSON 이벤트(AC_EVT/AC_CHALLENGE_START/AC_CHALLENGE_RESULT/AC_SUMMARY) + DB 로깅 1회

import os, cv2, math, argparse, json
import time as _time
from collections import deque
import pymysql

_now = _time.perf_counter

# ===== DB =====
DB_HOST    = os.getenv("DB_HOST", "211.110.140.202")
DB_USER    = os.getenv("DB_USER", "cbnu2025")
DB_PASS    = os.getenv("DB_PASS", "cbnu2025@")
DB_NAME    = os.getenv("DB_NAME", "cbnu2025")
DB_CHARSET = "utf8mb4"
TABLE_NAME = "headtap_missions"
LOGIN_ID_ENV = os.getenv("LOGIN_ID", "").strip() or None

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
"""
INSERT_SQL = f"""
INSERT INTO `{TABLE_NAME}`
(login_id, mission_name, clap_count, head_tap_count, head_turn_count, target_count)
VALUES (%s, %s, %s, %s, %s, %s)
"""

def db_connect():
    return pymysql.connect(host=DB_HOST, user=DB_USER, password=DB_PASS,
                           database=DB_NAME, charset=DB_CHARSET, use_unicode=True)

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

# Clap 기존 파라미터
CLAP_DIST = 0.12
CLAP_APPROACH_DV = 0.05
CLAP_FACE_AVOID = 0.20
CLAP_COOLDOWN = 0.8

# >>> MOD: 손바닥 프라임 파라미터
PRIME_HOLD_FRAMES = 4          # 양손 손바닥 ‘펼침’ 상태를 최소 N 프레임 유지
PRIME_TIMEOUT = 4.0            # 프라임 후 N초 내 박수 동작이 들어오면 인정
PALM_Z_THR = -0.03             # 손바닥이 카메라 쪽(음수)으로 향한다고 볼 z 평균 임계
MIN_EXTENDED_FINGERS = 3       # 펼친 손가락 수 기준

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
TARGET_COUNT = 3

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

# ===== 손바닥 판정 유틸 (프라임용) =====
# >>> MOD: 손가락 펴짐/손바닥 정면 판정
def _is_finger_extended(hand_lms, tip, pip, mcp):
    # 벡터 (MCP->PIP)와 (PIP->TIP)의 내적을 사용해 굽힘(curl) 판정 (크게 펴질수록 코사인 유사도 ↑)
    v1 = (
        hand_lms.landmark[pip].x - hand_lms.landmark[mcp].x,
        hand_lms.landmark[pip].y - hand_lms.landmark[mcp].y
    )
    v2 = (
        hand_lms.landmark[tip].x - hand_lms.landmark[pip].x,
        hand_lms.landmark[tip].y - hand_lms.landmark[pip].y
    )
    n1 = math.hypot(*v1); n2 = math.hypot(*v2)
    if n1 < 1e-6 or n2 < 1e-6: return False
    cos = (v1[0]*v2[0] + v1[1]*v2[1]) / (n1*n2)
    return cos > 0.6  # 손가락이 ‘거의 일직선’으로 펴진 상태

def _palm_facing_camera(hand_lms):
    # 손바닥 기반점 WRIST/INDEX_MCP/PINKY_MCP의 z 평균이 음수(카메라 쪽)인지 확인
    base = [H.WRIST, H.INDEX_FINGER_MCP, H.PINKY_MCP]
    z_mean = sum(hand_lms.landmark[i].z for i in base) / 3.0
    return z_mean <= PALM_Z_THR

def _open_palm_score(hand_lms):
    # 엄지/검지/중지/약지/소지의 펴짐 수를 세서 open 판단
    fingers = [
        (H.THUMB_TIP, H.THUMB_IP, H.THUMB_MCP),
        (H.INDEX_FINGER_TIP, H.INDEX_FINGER_PIP, H.INDEX_FINGER_MCP),
        (H.MIDDLE_FINGER_TIP, H.MIDDLE_FINGER_PIP, H.MIDDLE_FINGER_MCP),
        (H.RING_FINGER_TIP, H.RING_FINGER_PIP, H.RING_FINGER_MCP),
        (H.PINKY_TIP, H.PINKY_PIP, H.PINKY_MCP),
    ]
    ext = 0
    for tip, pip, mcp in fingers:
        try:
            if _is_finger_extended(hand_lms, tip, pip, mcp):
                ext += 1
        except Exception:
            pass
    facing = _palm_facing_camera(hand_lms)
    return ext, facing

# ===== HUD =====
def draw_hud(frame, counts, target, mission_done, last_hit, now, phase,
             challenge_started_at, challenge_deadline, challenge_resolved, phase_entered_at, idle_wait_secs, measuring_secs,
             prime_state=None, prime_remain=None):  # >>> MOD: 프라임 상태 표시용 인자 추가
    x0, y0 = 8, 10; pad = 6; line_h = 22
    rows = [("CLAP", counts["CLAP"]), ("HEAD TAP", counts["HEAD TAP"]), ("HEAD TURN", counts["HEAD TURN"])]
    phase_txt = ["▶CLAP", "▶HEAD TAP", "▶HEAD TURN", "▶COMPLETE"][phase if phase <= 3 else 3]
    w = 360; h = pad*2 + line_h*(len(rows)+5) + 8
    cv2.rectangle(frame, (x0-4, y0-6), (x0-4+w, y0-6+h), (0,0,0), -1)
    cv2.rectangle(frame, (x0-4, y0-6), (x0-4+w, y0-6+h), (60,60,60), 1)

    cv2.putText(frame, f"Sequence: CLAP → TAP → TURN", (x0, y0+14),
                cv2.FONT_HERSHEY_SIMPLEX, 0.48, (200,200,255), 1)
    cv2.putText(frame, f"Now: {phase_txt}", (x0, y0+14+line_h),
                cv2.FONT_HERSHEY_SIMPLEX, 0.60, (0,200,255), 2)

    y = y0 + 14 + line_h + pad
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

    # >>> MOD: 프라임 상태 표기
    if phase == 0:
        if prime_state == "arming":
            cv2.putText(frame, "CLAP PRIME: show both palms", (x0, y+line_h),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.55, (180,255,180), 2)
        elif prime_state == "primed":
            txt = f"CLAP PRIMED: {prime_remain:4.1f}s left"
            cv2.putText(frame, txt, (x0, y+line_h),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.55, (120,255,255), 2)
        else:
            cv2.putText(frame, "CLAP PRIME: -", (x0, y+line_h),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.55, (120,120,120), 1)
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

    # 15초 측정/대기 시간
    ap.add_argument("--clap-sec", type=float, default=DEFAULT_CHALLENGE_SECONDS["CLAP"])
    ap.add_argument("--tap-sec", type=float, default=DEFAULT_CHALLENGE_SECONDS["HEAD TAP"])
    ap.add_argument("--turn-sec", type=float, default=DEFAULT_CHALLENGE_SECONDS["HEAD TURN"])
    ap.add_argument("--clap-wait", type=float, default=DEFAULT_IDLE_WAIT_SECONDS["CLAP"])
    ap.add_argument("--tap-wait", type=float, default=DEFAULT_IDLE_WAIT_SECONDS["HEAD TAP"])
    ap.add_argument("--turn-wait", type=float, default=DEFAULT_IDLE_WAIT_SECONDS["HEAD TURN"])

    # 쿨다운
    ap.add_argument("--clap-cd", type=float, default=CLAP_COOLDOWN)
    ap.add_argument("--tap-cd", type=float, default=TAP_COOLDOWN)
    ap.add_argument("--turn-cd", type=float, default=TURN_COOLDOWN)

    # >>> MOD: 프라임 파라미터 CLI
    ap.add_argument("--prime-hold", type=int, default=PRIME_HOLD_FRAMES)
    ap.add_argument("--prime-timeout", type=float, default=PRIME_TIMEOUT)

    args = ap.parse_args()

    src = int(args.src) if str(args.src).isdigit() else args.src
    cap = open_cam(src, args.width, args.height, args.fps)
    if not cap or not cap.isOpened():
        raise SystemExit("Cannot open camera. Check --src")

    clap_cooldown = float(args.clap_cd)
    tap_cooldown  = float(args.tap_cd)
    turn_cooldown = float(args.turn_cd)

    MEASURE_SECONDS = {"CLAP": float(args.clap_sec), "HEAD TAP": float(args.tap_sec), "HEAD TURN": float(args.turn_sec)}
    IDLE_WAIT_SECONDS = {"CLAP": float(args.clap_wait), "HEAD TAP": float(args.tap_wait), "HEAD TURN": float(args.turn_wait)}

    # Holistic (얼굴+손)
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

    # 측정창(측정/대기)
    challenge_started_at = None
    challenge_deadline = None
    challenge_resolved = True
    phase_entered_at = _now()

    # >>> MOD: Clap 프라임 FSM 상태
    clap_prime_hold = 0
    clap_primed_at = None  # 프라임 성공 시각
    prime_hold_need = max(1, int(args.prime_hold))
    prime_timeout_sec = float(args.prime_timeout)

    def log_challenge_start(now_ts):
        pname = PHASE_NAME[phase]
        secs = MEASURE_SECONDS[pname]
        print(json.dumps({
            "type":"AC_CHALLENGE_START",
            "phase": pname,
            "deadline_sec": secs,
            "ts": now_ts
        }, ensure_ascii=False), flush=True)

    def log_challenge_result(now_ts, passed, reason, elapsed=None):
        pname = PHASE_NAME[phase]
        print(json.dumps({
            "type":"AC_CHALLENGE_RESULT",
            "phase": pname,
            "passed": bool(passed),
            "reason": reason,
            "elapsed": elapsed,
            "ts": now_ts
        }, ensure_ascii=False), flush=True)

    def start_measure_window(now_ts):
        nonlocal challenge_started_at, challenge_deadline, challenge_resolved
        if phase >= 3: return
        challenge_started_at = now_ts
        challenge_deadline = now_ts + MEASURE_SECONDS[PHASE_NAME[phase]]
        challenge_resolved = False
        log_challenge_start(now_ts)

    def close_measure_window_and_advance(now_ts, reason="window_closed"):
        nonlocal phase, mission_done, challenge_started_at, challenge_deadline, challenge_resolved, phase_entered_at
        elapsed = None if challenge_started_at is None else round(now_ts - challenge_started_at, 3)
        log_challenge_result(now_ts, True, reason, elapsed)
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
            print("✅MISSION COMPLETE! Sequence done.", flush=True)

    def skip_phase_no_activity(now_ts):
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
            print("✅MISSION COMPLETE! Sequence done.", flush=True)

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
            left_hand = right_hand = None  # >>> MOD: hand 객체 보존
            if res.left_hand_landmarks:
                left_hand = res.left_hand_landmarks
                for idx in FINGERTIPS:
                    lt = safe_xy_from(left_hand, idx, w, h)
                    if lt: break
            if res.right_hand_landmarks:
                right_hand = res.right_hand_landmarks
                for idx in FINGERTIPS:
                    rt = safe_xy_from(right_hand, idx, w, h)
                    if rt: break

            # ================= CLAP (프라임+클랩) =================
            clap = False
            prime_state = None
            prime_remain = None

            # >>> MOD: 프라임 판정 (양손 손바닥+펼침)
            if phase == 0:
                both_hands = (left_hand is not None) and (right_hand is not None)
                palms_ok = False
                if both_hands:
                    extL, faceL = _open_palm_score(left_hand)
                    extR, faceR = _open_palm_score(right_hand)
                    palms_ok = (extL >= MIN_EXTENDED_FINGERS and faceL) and (extR >= MIN_EXTENDED_FINGERS and faceR)

                # 프라임 홀드 누적/리셋
                if palms_ok:
                    clap_prime_hold += 1
                else:
                    clap_prime_hold = 0
                    # 프라임 중간이라도 손이 사라지면 primed 취소
                    if clap_primed_at is not None:
                        clap_primed_at = None

                # 홀드 충족 시 primed
                if clap_primed_at is None and clap_prime_hold >= prime_hold_need:
                    clap_primed_at = now
                    print(json.dumps({"type":"AC_EVT","event":"CLAP_PRIMED","ts":now}, ensure_ascii=False), flush=True)

                # 상태 표시
                if clap_primed_at is None:
                    prime_state = "arming" if clap_prime_hold > 0 else None
                else:
                    remain = max(0.0, (clap_primed_at + prime_timeout_sec) - now)
                    prime_remain = remain
                    prime_state = "primed"
                    if remain <= 0.0:
                        clap_primed_at = None
                        clap_prime_hold = 0  # 타임아웃

            # >>> MOD: 실제 박수 감지(primed 상태에서만)
            if phase == 0 and lt and rt and scale and (clap_primed_at is not None):
                dist = norm_dist(lt, rt, scale)
                dv = 0.0 if not hasattr(main, "_prev_dist") else (main._prev_dist - dist)
                main._prev_dist = dist
                far_from_face = True
                if nose and forehead:
                    for tip in (lt, rt):
                        if min(norm_dist(tip, nose, scale), norm_dist(tip, forehead, scale)) < CLAP_FACE_AVOID:
                            far_from_face = False; break
                if (dist < CLAP_DIST and dv > CLAP_APPROACH_DV and far_from_face
                        and (now - getattr(main, "_last_clap_t", 0.0)) > clap_cooldown):
                    clap = True; main._last_clap_t = now
                    # 한 번 성공하면 프라임 해제 (다음 박수는 다시 프라임 요구)
                    clap_primed_at = None
                    clap_prime_hold = 0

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
                    if (near_surface and fast and toward and face_ok and (now - last_tap_t) > tap_cooldown):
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
                if (turn_hold >= TURN_HOLD_FR and (now - last_turn_t) > turn_cooldown and not turn_active):
                    turn_event = True; turn_active = True; last_turn_t = now
                cv2.putText(frame, f"YAW:{yaw:+.2f}", (10, 68),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.6, (230,230,230), 2)

            # ===== 측정창 종료/무활동 스킵 체크 =====
            if (phase < 3) and (challenge_started_at is not None) and (not challenge_resolved) and challenge_deadline:
                if now > challenge_deadline:
                    close_measure_window_and_advance(now, reason="window_closed")

            if (phase < 3) and (challenge_started_at is None):
                if now - phase_entered_at > IDLE_WAIT_SECONDS[PHASE_NAME[phase]]:
                    skip_phase_no_activity(now)

            # ===== 동작 처리 =====
            if not mission_done:
                # CLAP
                if phase == 0 and clap:
                    if challenge_started_at is None:
                        start_measure_window(now)
                    if (challenge_started_at is not None) and (not challenge_resolved) and (now <= challenge_deadline):
                        counts["CLAP"] += 1; last_hit["CLAP"] = now
                        print(json.dumps({"type":"AC_EVT","event":"CLAP","count":counts["CLAP"],
                                          "ts":now}, ensure_ascii=False), flush=True)

                # HEAD TAP
                elif phase == 1 and tap:
                    if challenge_started_at is None:
                        start_measure_window(now)
                    if (challenge_started_at is not None) and (not challenge_resolved) and (now <= challenge_deadline):
                        counts["HEAD TAP"] += 1; last_hit["HEAD TAP"] = now
                        print(json.dumps({"type":"AC_EVT","event":"HEAD_TAP","count":counts["HEAD TAP"],
                                          "ts":now}, ensure_ascii=False), flush=True)

                # HEAD TURN
                elif phase == 2 and turn_event:
                    if challenge_started_at is None:
                        start_measure_window(now)
                    if (challenge_started_at is not None) and (not challenge_resolved) and (now <= challenge_deadline):
                        counts["HEAD TURN"] += 1; last_hit["HEAD TURN"] = now
                        print(json.dumps({"type":"AC_EVT","event":"HEAD_TURN","count":counts["HEAD TURN"],
                                          "ts":now}, ensure_ascii=False), flush=True)

            # ===== HUD =====
            cur_name = PHASE_NAME[phase] if phase < 3 else "DONE"
            draw_hud(frame, counts, TARGET_COUNT, mission_done, last_hit, now, phase,
                     challenge_started_at, challenge_deadline, challenge_resolved,
                     phase_entered_at, IDLE_WAIT_SECONDS.get(cur_name, 15.0), MEASURE_SECONDS.get(cur_name, 15.0),
                     prime_state=prime_state, prime_remain=prime_remain)

            # ===== 완료시 DB 저장 =====
            if mission_done and not mission_saved:
                try:
                    rid = save_mission(LOGIN_ID_ENV, MISSION_NAME, counts, TARGET_COUNT)
                    mission_saved = True
                    print(json.dumps({
                        "type": "AC_SUMMARY",
                        "ok": True, "saved": True, "row_id": int(rid),
                        "table": TABLE_NAME, "login_id": LOGIN_ID_ENV,
                        "mission_name": MISSION_NAME, "counts": counts
                    }, ensure_ascii=False), flush=True)
                except Exception as e:
                    mission_saved = True
                    print(json.dumps({"type":"AC_SUMMARY","ok": False, "error": f"DB save failed: {e}"},
                                     ensure_ascii=False), flush=True)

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
