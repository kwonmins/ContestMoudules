# -*- coding: utf-8 -*-
# gesture_pi_headtap_on_head.py – HeadTap on HEAD + True Turn + Mission(3)
# Raspberry Pi + USB Cam
# Requires: opencv-python, mediapipe-rpi4==0.8.8, pymysql

import os
import cv2
import math
import time
import argparse
import json
from collections import deque

# ===== DB =====
import pymysql

DB_HOST    = os.getenv("DB_HOST", "211.110.140.202")
DB_USER    = os.getenv("DB_USER", "cbnu2025")
DB_PASS    = os.getenv("DB_PASS", "cbnu2025@")
DB_NAME    = os.getenv("DB_NAME", "cbnu2025")
DB_CHARSET = os.getenv("DB_CHARSET", "utf8mb4")
TABLE_NAME = "headtap_missions"

LOGIN_ID_ENV = os.getenv("LOGIN_ID", "").strip() or None  # 비로그인 시 NULL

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
    return pymysql.connect(
        host=DB_HOST, user=DB_USER, password=DB_PASS,
        database=DB_NAME, charset=DB_CHARSET, use_unicode=True
    )

def ensure_table(conn):
    with conn.cursor() as cur:
        cur.execute(DDL_TABLE)
    conn.commit()

def save_mission(login_id, mission_name, counts, target_count):
    """미션 완료 1회 기록 (중복 호출 금지 – 호출하는 쪽에서 1회만)"""
    conn = db_connect()
    try:
        ensure_table(conn)
        with conn.cursor() as cur:
            cur.execute(
                INSERT_SQL,
                (
                    login_id,
                    mission_name,
                    int(counts.get("CLAP", 0)),
                    int(counts.get("HEAD TAP", 0)),
                    int(counts.get("HEAD TURN", 0)),
                    int(target_count),
                ),
            )
        conn.commit()
        rid = cur.lastrowid
    finally:
        conn.close()
    return rid

# ===== MediaPipe / Vision =====
try:
    import mediapipe as mp
    from mediapipe.python.solutions.hands import HandLandmark as H
except ImportError:
    raise SystemExit(
        "mediapipe not installed.\n"
        "On Raspberry Pi:\n"
        "  python3 -m pip install mediapipe-rpi4==0.8.8 --user"
    )

# ---------- utils ----------
def l2(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])

def norm_dist(a, b, scale):
    return 0.0 if not scale or scale <= 1e-6 else l2(a, b) / scale

def get_xy(lms, idx, w, h):
    p = lms[idx]
    return (p.x * w, p.y * h)

def safe_xy_from(hand_lms, idx, w, h):
    try:
        p = hand_lms.landmark[idx]
        return (p.x * w, p.y * h)
    except Exception:
        return None

def unit(vx, vy):
    n = math.hypot(vx, vy)
    return (0.0, 0.0) if n < 1e-9 else (vx / n, vy / n)

def dot(ax, ay, bx, by):
    return ax * bx + ay * by

# ---------- config ----------
DEVICE_INDEX = 0
WIDTH, HEIGHT, FPS = 640, 480, 24

# Face landmarks
IDX_NOSE = 1
IDX_FOREHEAD_SET = [10, 338, 297, 332, 284]
IDX_EYE_L, IDX_EYE_R = 33, 263
IDX_EAR_L, IDX_EAR_R = 234, 454

# Clap
CLAP_DIST = 0.12
CLAP_APPROACH_DV = 0.05
CLAP_FACE_AVOID = 0.20
CLAP_COOLDOWN = 0.6

# HeadTap-on-Head
HEAD_Y_OFFSET = 0.65
HEAD_R_EAR_RATIO = 0.58
HEAD_BAND = 0.10
TAP_APPROACH_DV = 0.020
TAP_DIR_COS = 0.25
TAP_DWELL_FR = 1
TAP_FACE_SEP = 0.18
TAP_COOLDOWN = 0.6
FINGERTIPS = [H.INDEX_FINGER_TIP, H.MIDDLE_FINGER_TIP, H.THUMB_TIP]

# True Head Turn
TURN_YAW_THRESH = 0.22
TURN_HOLD_FR = 4
TURN_COOLDOWN = 0.8

# Mission
TARGET_COUNT = 3
MISSION_NAME = "HeadTap3"

def open_cam(src, w, h, fps):
    cap = cv2.VideoCapture(src, cv2.CAP_V4L2)
    if not cap.isOpened():
        cap = cv2.VideoCapture(src)
    if cap.isOpened():
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, w)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, h)
        cap.set(cv2.CAP_PROP_FPS, fps)
        try:
            cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
        except Exception:
            pass
        try:
            cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        except Exception:
            pass
    return cap

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=str(DEVICE_INDEX))
    ap.add_argument("--width", type=int, default=WIDTH)
    ap.add_argument("--height", type=int, default=HEIGHT)
    ap.add_argument("--fps", type=int, default=FPS)
    ap.add_argument("--flip", action="store_true")
    ap.add_argument("--no-window", action="store_true")
    args = ap.parse_args()

    src = int(args.src) if str(args.src).isdigit() else args.src
    cap = open_cam(src, args.width, args.height, args.fps)
    if not cap or not cap.isOpened():
        raise SystemExit("Cannot open camera. Check --src")

    mp_h = mp.solutions.holistic
    hol = mp_h.Holistic(
        static_image_mode=False,
        model_complexity=0,
        smooth_landmarks=True,
        enable_segmentation=False,
        refine_face_landmarks=False,
        min_detection_confidence=0.5,
        min_tracking_confidence=0.5,
    )

    # states
    prev_hands_dist = None
    last_clap_t = 0.0
    hist_len = 5
    left_hist = deque(maxlen=hist_len)
    right_hist = deque(maxlen=hist_len)
    tap_contact = 0
    last_tap_t = 0.0
    last_turn_t = 0.0
    turn_hold = 0
    turn_active = False

    counts = {"CLAP": 0, "HEAD TAP": 0, "HEAD TURN": 0}
    mission_done = False
    mission_saved = False  # DB 중복 방지

    print("Running (HeadTap on HEAD).")

    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                continue

            if args.flip:
                frame = cv2.flip(frame, 1)

            h, w = frame.shape[:2]
            now = time.time()

            res = hol.process(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))

            # ----- face & scale -----
            scale = None
            nose = None
            forehead = None
            ear_l = None
            ear_r = None
            if res.face_landmarks:
                lms = res.face_landmarks.landmark
                try:
                    eye_l = get_xy(lms, IDX_EYE_L, w, h)
                    eye_r = get_xy(lms, IDX_EYE_R, w, h)
                    scale = l2(eye_l, eye_r)
                    nose = get_xy(lms, IDX_NOSE, w, h)
                    fpts = [get_xy(lms, i, w, h) for i in IDX_FOREHEAD_SET]
                    fx = sum(p[0] for p in fpts) / len(fpts)
                    fy = sum(p[1] for p in fpts) / len(fpts)
                    forehead = (fx, fy)
                    ear_l = get_xy(lms, IDX_EAR_L, w, h)
                    ear_r = get_xy(lms, IDX_EAR_R, w, h)
                except Exception:
                    pass

            # ----- hands -----
            lt = None
            rt = None
            if res.left_hand_landmarks:
                for idx in FINGERTIPS:
                    lt = safe_xy_from(res.left_hand_landmarks, idx, w, h)
                    if lt:
                        break
            if res.right_hand_landmarks:
                for idx in FINGERTIPS:
                    rt = safe_xy_from(res.right_hand_landmarks, idx, w, h)
                    if rt:
                        break

            # ================= CLAP =================
            clap = False
            if lt and rt and scale:
                dist = norm_dist(lt, rt, scale)
                dv = 0.0 if prev_hands_dist is None else (prev_hands_dist - dist)
                prev_hands_dist = dist

                far_from_face = True
                if nose and forehead:
                    for tip in (lt, rt):
                        if min(
                            norm_dist(tip, nose, scale),
                            norm_dist(tip, forehead, scale),
                        ) < CLAP_FACE_AVOID:
                            far_from_face = False
                            break

                if (
                    dist < CLAP_DIST
                    and dv > CLAP_APPROACH_DV
                    and far_from_face
                    and (now - last_clap_t) > CLAP_COOLDOWN
                ):
                    clap = True
                    last_clap_t = now

                cv2.putText(
                    frame,
                    f"Hands:{dist:.2f} dv:{dv:+.2f}",
                    (10, 24),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.6,
                    (230, 230, 230),
                    2,
                )

            # ================= HEAD TAP (HEAD surface) =================
            tap = False

            def upd(hist, tip_xy, d):
                hist.append((now, d, tip_xy))
                return hist

            def speed_dir(hist, center):
                if len(hist) < 2:
                    return 0.0, 0.0, (0, 0)
                (_, d1, p1) = hist[-2]
                (_, d2, p2) = hist[-1]
                dv_local = (d1 - d2)
                mvx, mvy = (p2[0] - p1[0], p2[1] - p1[1])
                nx, ny = (p2[0] - center[0], p2[1] - center[1])
                ux, uy = unit(mvx, mvy)
                vx, vy = unit(nx, ny)
                return dv_local, dot(ux, uy, vx, vy), (nx, ny)

            if scale and forehead and ear_l and ear_r:
                ear_mid = ((ear_l[0] + ear_r[0]) / 2, (ear_l[1] + ear_r[1]) / 2)
                eye_dist = scale
                C = (ear_mid[0], forehead[1] - HEAD_Y_OFFSET * eye_dist)
                R = HEAD_R_EAR_RATIO * l2(ear_l, ear_r)

                if lt:
                    upd(left_hist, lt, abs(l2(lt, C) - R) / eye_dist)
                else:
                    left_hist.clear()

                if rt:
                    upd(right_hist, rt, abs(l2(rt, C) - R) / eye_dist)
                else:
                    right_hist.clear()

                cand = []
                if len(left_hist) >= 2:
                    dvL, cosL, _ = speed_dir(left_hist, C)
                    dL = left_hist[-1][1]
                    cand.append(("L", dL, dvL, cosL, lt))
                if len(right_hist) >= 2:
                    dvR, cosR, _ = speed_dir(right_hist, C)
                    dR = right_hist[-1][1]
                    cand.append(("R", dR, dvR, cosR, rt))

                def away_from_face(pt):
                    if not pt or not (nose and forehead):
                        return True
                    return (
                        min(norm_dist(pt, nose, scale), norm_dist(pt, forehead, scale))
                        >= TAP_FACE_SEP
                    )

                if cand:
                    # d 오름차순, dv 내림차순
                    cand.sort(key=lambda x: (x[1], -x[2]))
                    side, d, dv_best, cos_dir, tip = cand[0]

                    near_surface = d < HEAD_BAND
                    fast = dv_best > TAP_APPROACH_DV
                    toward = cos_dir >= TAP_DIR_COS
                    face_ok = away_from_face(tip)

                    if (
                        near_surface
                        and fast
                        and toward
                        and face_ok
                        and (now - last_tap_t) > TAP_COOLDOWN
                    ):
                        tap_contact += 1
                        if tap_contact >= TAP_DWELL_FR:
                            tap = True
                            last_tap_t = now
                            tap_contact = 0
                    else:
                        if not near_surface:
                            tap_contact = 0

                    cv2.circle(
                        frame,
                        (int(C[0]), int(C[1])),
                        max(1, int(R)),
                        (0, 255, 0),
                        1,
                    )
                    cv2.putText(
                        frame,
                        f"HeadTap[{side}] d:{d:.2f} dv:{dv_best:+.2f} cos:{cos_dir:+.2f}",
                        (10, 46),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        0.6,
                        (230, 230, 230),
                        2,
                    )

            # ================= TRUE HEAD TURN =================
            turn_event = False
            if nose and ear_l and ear_r:
                dl = l2(nose, ear_l)
                dr = l2(nose, ear_r)
                yaw = (dr - dl) / (dr + dl) if (dl + dr) > 1e-6 else 0.0
                if abs(yaw) >= TURN_YAW_THRESH:
                    turn_hold += 1
                else:
                    turn_hold = 0
                    turn_active = False
                if (
                    turn_hold >= TURN_HOLD_FR
                    and (now - last_turn_t) > TURN_COOLDOWN
                    and not turn_active
                ):
                    turn_event = True
                    turn_active = True
                    last_turn_t = now
                cv2.putText(
                    frame,
                    f"YAW:{yaw:+.2f}",
                    (10, 68),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.6,
                    (230, 230, 230),
                    2,
                )

            # 동시 발생 방지
            if clap and tap:
                tap = False

            # ===== Mission & overlay =====
            if not mission_done:
                if clap:
                    counts["CLAP"] += 1
                    print(f"[CLAP] {counts['CLAP']}/{TARGET_COUNT}")
                if tap:
                    counts["HEAD TAP"] += 1
                    print(f"[HEAD TAP] {counts['HEAD TAP']}/{TARGET_COUNT}")
                if turn_event:
                    counts["HEAD TURN"] += 1
                    print(f"[HEAD TURN] {counts['HEAD TURN']}/{TARGET_COUNT}")
                if all(v >= TARGET_COUNT for v in counts.values()):
                    mission_done = True
                    print("✅ MISSION COMPLETE! All gestures done.")

            # === DB 저장 (완료 순간 1회) ===
            if mission_done and not mission_saved:
                try:
                    rid = save_mission(LOGIN_ID_ENV, MISSION_NAME, counts, TARGET_COUNT)
                    mission_saved = True
                    print(
                        json.dumps(
                            {
                                "ok": True,
                                "saved": True,
                                "row_id": int(rid),
                                "table": TABLE_NAME,
                                "login_id": LOGIN_ID_ENV,  # None이면 DB에 NULL
                                "mission_name": MISSION_NAME,
                                "counts": counts,
                                "target": TARGET_COUNT,
                            },
                            ensure_ascii=False,
                        )
                    )
                except Exception as e:
                    mission_saved = True  # 반복 저장 방지
                    print(json.dumps({"ok": False, "error": f"DB save failed: {e}"}, ensure_ascii=False))

            # ===== 화면 표시 (선택) =====
            if not args.no_window:
                cv2.putText(
                    frame,
                    "running...",
                    (10, h - 8),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.5,
                    (180, 180, 180),
                    1,
                )
                cv2.imshow("Gesture Detector (HeadTap on HEAD)", frame)
                _ = cv2.waitKey(1) & 0xFF  # 이벤트 펌프만

    finally:
        # 리소스 정리
        try:
            hol.close()
        except Exception:
            pass
        try:
            cap.release()
        except Exception:
            pass
        try:
            cv2.destroyAllWindows()
        except Exception:
            pass

if __name__ == "__main__":
    main()
