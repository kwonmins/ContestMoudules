#!/usr/bin/env python3
# -*- coding: utf-8 -*-

import os, sys, json, time, tempfile, subprocess
from datetime import date

# deps:
#   sudo apt-get install -y alsa-utils flac
#   pip install --upgrade speechrecognition openai pymysql
import speech_recognition as sr
import pymysql
from openai import OpenAI

# ===== [OpenAI] =====
API_KEY = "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"
OPENAI_MODEL = "gpt-4o-mini"
client = OpenAI(api_key=API_KEY)

# ===== 로그인 ID (MMM-Login → JS → node_helper env) =====
LOGIN_ID = os.getenv("LOGIN_ID", "").strip() or None

# ===== 오디오 =====
AUDIO_DEVICE   = os.getenv("AUDIO_DEVICE", "plughw:3,0")
RECORD_SECONDS = int(os.getenv("RECORD_SECONDS", "15"))
AUDIO_RATE     = int(os.getenv("AUDIO_RATE", "16000"))
AUDIO_CHANNELS = int(os.getenv("AUDIO_CHANNELS", "1"))
LANG           = os.getenv("LANGUAGE", "ko-KR")

# ===== DB =====
DB_HOST    = os.getenv("DB_HOST", "211.110.140.202")
DB_USER    = os.getenv("DB_USER", "cbnu2025")
DB_PASS    = os.getenv("DB_PASS", "cbnu2025@")
DB_NAME    = os.getenv("DB_NAME", "cbnu2025")
DB_CHARSET = os.getenv("DB_CHARSET", "utf8mb4")
TABLE_NAME = "diary_entries"

DDL_TABLE = f"""
CREATE TABLE IF NOT EXISTS `{TABLE_NAME}` (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  entry_date DATE NOT NULL,
  login_id VARCHAR(128) NULL,
  input_text TEXT,
  diary_text MEDIUMTEXT,
  model_name VARCHAR(64),
  prompt_tokens INT,
  completion_tokens INT,
  total_tokens INT,
  latency_ms INT,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_entry_date (entry_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
"""

# 기존 테이블에 login_id가 없을 수 있으니 보강
DDL_ADD_LOGIN = f"ALTER TABLE `{TABLE_NAME}` ADD COLUMN login_id VARCHAR(128) NULL;"

UPSERT_SQL = f"""
INSERT INTO `{TABLE_NAME}`
(entry_date, login_id, input_text, diary_text, model_name,
 prompt_tokens, completion_tokens, total_tokens, latency_ms)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
ON DUPLICATE KEY UPDATE
  login_id = VALUES(login_id),
  input_text = VALUES(input_text),
  diary_text = VALUES(diary_text),
  model_name = VALUES(model_name),
  prompt_tokens = VALUES(prompt_tokens),
  completion_tokens = VALUES(completion_tokens),
  total_tokens = VALUES(total_tokens),
  latency_ms = VALUES(latency_ms),
  updated_at = CURRENT_TIMESTAMP
"""

def status(msg: str):
  print(f"::status:: {msg}", flush=True)

def run_arecord(wav_path: str, seconds: int):
  cmd = [
    "arecord",
    "-D", AUDIO_DEVICE,
    "-f", "S16_LE",
    "-c", str(AUDIO_CHANNELS),
    "-r", str(AUDIO_RATE),
    "-d", str(seconds),
    "-t", "wav", wav_path
  ]
  return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

def stt_google(wav_path: str):
  r = sr.Recognizer()
  with sr.AudioFile(wav_path) as source:
    audio = r.record(source)
  return r.recognize_google(audio, language=LANG)

HOTWORDS = ["오늘 미션", "오늘의 미션", "오늘 미션은", "오늘의 미션은", "오늘 미션 알려줘", "오늘의 미션 알려줘"]
HOTWORD_SNIPPET_SEC = int(os.getenv("HOTWORD_SNIPPET_SEC", "3"))
HOTWORD_MAX_WAIT_SEC = int(os.getenv("HOTWORD_MAX_WAIT_SEC", "0"))  # 0 = 무한대기

def _norm(s): return (s or "").strip().lower().replace("  ", " ")
def _has_hotword(t):
  t = _norm(t)
  return any(_norm(w) in t for w in HOTWORDS)

def wait_for_hotword():
  status("키워드 대기: '오늘 미션'이라고 말하세요")
  t0 = time.time()
  while True:
    tmp = os.path.join(tempfile.gettempdir(), f"mm-hotword-{int(time.time()*1000)}.wav")
    _ = run_arecord(tmp, HOTWORD_SNIPPET_SEC)
    try:
      try:
        text = stt_google(tmp).strip()
      except sr.UnknownValueError:
        text = ""
      except Exception:
        text = ""
      finally:
        try: os.remove(tmp)
        except: pass

      if text:
        print(f"::heard:: {text}", flush=True)
        if _has_hotword(text):
          status("핫워드 감지됨. 이제 전체 음성을 녹음합니다.")
          return
      if HOTWORD_MAX_WAIT_SEC > 0 and (time.time() - t0) > HOTWORD_MAX_WAIT_SEC:
        status("핫워드가 감지되지 않아 대기를 종료합니다.")
        return
    except Exception:
      pass
    time.sleep(0.2)

def make_diary_text(text: str):
  prompt = f"""
다음 사용자의 말하기 내용을 간단한 '오늘의 미션' 일기로 정리해 주세요.
요구사항:
- 핵심 할일 목록을 번호로 정리
- 시간/장소 등 들어있으면 함께 요약
- 마지막 줄에 짧은 응원 한마디
사용자 발화:
{text}
""".strip()
  t0 = time.perf_counter_ns()
  resp = client.chat.completions.create(
    model=OPENAI_MODEL,
    messages=[
      {"role": "system", "content": "너는 한국어 비서야. 간결하고 실용적으로 정리해."},
      {"role": "user", "content": prompt}
    ]
  )
  latency_ms = int((time.perf_counter_ns() - t0) / 1_000_000)
  diary = (resp.choices[0].message.content or "").strip()
  usage = getattr(resp, "usage", None) or {}
  try:
    p_tok = int(getattr(usage, "prompt_tokens", 0) or usage.get("prompt_tokens", 0) or 0)
    c_tok = int(getattr(usage, "completion_tokens", 0) or usage.get("completion_tokens", 0) or 0)
  except Exception:
    p_tok, c_tok = 0, 0
  return diary, latency_ms, p_tok, c_tok

def ensure_table(conn):
  with conn.cursor() as cur:
    cur.execute(DDL_TABLE)
    # login_id 컬럼이 없던 경우 대비
    try:
      cur.execute(f"SELECT `login_id` FROM `{TABLE_NAME}` LIMIT 0")
    except Exception:
      cur.execute(DDL_ADD_LOGIN)
  conn.commit()

def save_db(input_text: str, diary_text: str, model_name: str, p_tok: int, c_tok: int, latency_ms: int):
  conn = pymysql.connect(host=DB_HOST, user=DB_USER, password=DB_PASS,
                         database=DB_NAME, charset=DB_CHARSET, use_unicode=True)
  ensure_table(conn)
  today = date.today()
  total_tokens = p_tok + c_tok
  with conn.cursor() as cur:
    cur.execute(UPSERT_SQL, (
      today, LOGIN_ID, input_text, diary_text, model_name,
      p_tok, c_tok, total_tokens, latency_ms
    ))
    conn.commit()
    rid = cur.lastrowid
    if not rid:
      cur.execute(f"SELECT id FROM `{TABLE_NAME}` WHERE entry_date=%s", (today,))
      r = cur.fetchone()
      rid = r[0] if r else None
  conn.close()
  return rid, total_tokens

def main():
  try:
    # 1) 핫워드 대기 → 본 녹음
    wait_for_hotword()
    status("이제 말씀하세요. 녹음 중…")
    wav = os.path.join(tempfile.gettempdir(), f"mm-diary-{int(time.time()*1000)}.wav")
    p = run_arecord(wav, RECORD_SECONDS)
    if p.returncode != 0:
      print(json.dumps({"ok": False, "error": f"arecord failed({p.returncode})", "stderr": p.stderr}, ensure_ascii=False), flush=True)
      return
    status("녹음 완료")

    # 2) STT
    status("음을 텍스트로 변환 중…")
    try:
      text = stt_google(wav).strip()
    except sr.UnknownValueError:
      text = ""
    except Exception as e:
      print(json.dumps({"ok": False, "error": f"STT error: {e}"}, ensure_ascii=False), flush=True)
      try: os.remove(wav)
      except: pass
      return
    finally:
      try: os.remove(wav)
      except: pass
    print(f"::heard:: {text}", flush=True)

    # 3) 일기 생성
    status("일기를 생성 중…")
    diary_text, latency_ms, p_tok, c_tok = make_diary_text(text)

    # 4) DB 저장
    status("DB에 저장 중…")
    row_id, total_tokens = save_db(text, diary_text, OPENAI_MODEL, p_tok, c_tok, latency_ms)

    # 5) 결과 JSON
    print(json.dumps({
      "ok": True,
      "row_id": row_id,
      "login_id": LOGIN_ID,
      "input_text": text,
      "diary_text": diary_text,
      "model_name": OPENAI_MODEL,
      "prompt_tokens": p_tok,
      "completion_tokens": c_tok,
      "total_tokens": total_tokens,
      "latency_ms": latency_ms
    }, ensure_ascii=False), flush=True)

    # 6) 페이지 전환 신호(기존 유지)
    print("next", flush=True)

  except KeyboardInterrupt:
    print(json.dumps({"ok": False, "error": "Interrupted"}, ensure_ascii=False), flush=True)
  except Exception as e:
    print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False), flush=True)

if __name__ == "__main__":
  main()
