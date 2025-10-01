/* node_helper.js ? 15초 윈도우 플로우 대응:
   - Python을 -u(unbuffered)로 실행
   - JSON 라인 파싱: AC_EVT / AC_CHALLENGE_START / AC_CHALLENGE_RESULT / AC_SUMMARY / [EVENT] NEXT STEP
   - counts는 증가만 허용, phase는 이벤트로만 전진(후퇴 금지)
*/
const NodeHelper = require("node_helper");
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");

module.exports = NodeHelper.create({
  start() {
    this.proc = null;
    this.buffer = "";
    this.cfg = null;
  },

  socketNotificationReceived(notif, payload) {
    if (notif === "AC_START") {
      this.cfg = payload;
      this.startPython();
    } else if (notif === "AC_STOP") {
      this.stopPython();
    }
  },

  stopPython() {
    try { if (this.proc) this.proc.kill("SIGTERM"); } catch (e) {}
    this.proc = null;
  },

  startPython() {
    this.stopPython();

    const { python, scriptPath, args = [], debug = false } = this.cfg || {};
    if (!python || !scriptPath) {
      this.sendSocketNotification("AC_ERROR", { message: "python or scriptPath missing" });
      return;
    }

    const resolved = path.isAbsolute(scriptPath) ? scriptPath : path.join(__dirname, scriptPath);
    if (!fs.existsSync(resolved)) {
      this.sendSocketNotification("AC_ERROR", { message: `script not found: ${resolved}` });
      return;
    }

    // ---- 미러링 상태 ----
    let counts = { CLAP: 0, "HEAD TAP": 0, "HEAD TURN": 0 };
    // 0=CLAP,1=HEAD TAP,2=HEAD TURN,3=DONE
    let phaseIdx = 0;
    let missionDone = false;

    const phaseNameToIdx = (name) => {
      const m = { "CLAP": 0, "HEAD TAP": 1, "HEAD TURN": 2, "DONE": 3 };
      return m[name] ?? null;
    };
    const sendUpdate = (lastEvent = null) => {
      this.sendSocketNotification("AC_UPDATE", {
        counts, phase: phaseIdx, missionDone, lastEvent
      });
    };

    // 파이썬 unbuffered 실행(-u)
    try {
      this.proc = spawn(python, ["-u", resolved, ...args], { cwd: path.dirname(resolved) });
    } catch (e) {
      this.sendSocketNotification("AC_ERROR", { message: String(e) });
      return;
    }

    const handleJSON = (obj) => {
      if (typeof obj !== "object" || !obj) return false;

      // {"type":"AC_EVT","event":"CLAP|HEAD_TAP|HEAD_TURN","count":n}
      if (obj.type === "AC_EVT" && obj.event) {
        const map = { CLAP: "CLAP", HEAD_TAP: "HEAD TAP", HEAD_TURN: "HEAD TURN" };
        const key = map[obj.event] || obj.event;
        if (counts.hasOwnProperty(key)) {
          const n = parseInt(obj.count, 10);
          if (Number.isFinite(n)) counts[key] = Math.max(counts[key], n); // 감소 금지
          sendUpdate(key);
          return true;
        }
      }

      // {"type":"AC_CHALLENGE_START","phase":"CLAP|HEAD TAP|HEAD TURN", ...}
      if (obj.type === "AC_CHALLENGE_START" && obj.phase) {
        const idx = phaseNameToIdx(obj.phase);
        if (idx !== null) {
          phaseIdx = Math.max(phaseIdx, idx); // 후퇴 금지
          sendUpdate("CHALLENGE_START");
          return true;
        }
      }

      // {"type":"AC_CHALLENGE_RESULT", ...} → 프론트에 알림만(페이즈 이동은 NEXT STEP에서)
      if (obj.type === "AC_CHALLENGE_RESULT") {
        sendUpdate("CHALLENGE_RESULT");
        return true;
      }

      // {"type":"AC_SUMMARY", ok:true, saved:true, ...} → 미션 완료
      if (obj.type === "AC_SUMMARY" || obj.ok === true || obj.saved === true) {
        missionDone = true;
        phaseIdx = 3;
        sendUpdate("MISSION_COMPLETE");
        return true;
      }
      return false;
    };

    const handleLine = (line) => {
      if (debug) this.sendSocketNotification("AC_LOG", line);

      // 1) JSON 라인 먼저
      try {
        const obj = JSON.parse(line);
        if (handleJSON(obj)) return;
      } catch (e) {}

      // 2) 레거시 패턴들
      // [EVENT] NEXT STEP: HEAD TAP
      const n = line.match(/\[EVENT\]\s+NEXT STEP:\s+(CLAP|HEAD TAP|HEAD TURN)/i);
      if (n) {
        const idx = phaseNameToIdx(n[1].toUpperCase());
        if (idx !== null) {
          phaseIdx = Math.max(phaseIdx, idx);
          sendUpdate("NEXT_STEP");
        }
        return;
      }
      // MISSION COMPLETE
      if (/MISSION COMPLETE/i.test(line)) {
        missionDone = true;
        phaseIdx = 3;
        sendUpdate("MISSION_COMPLETE");
      }
    };

    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk) => {
      this.buffer += chunk;
      let i;
      while ((i = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, i).trim();
        this.buffer = this.buffer.slice(i + 1);
        if (line) handleLine(line);
      }
    });

    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (d) => {
      if (debug) this.sendSocketNotification("AC_LOG", `[stderr] ${d}`);
    });

    this.proc.on("close", (code) => {
      if (debug) this.sendSocketNotification("AC_LOG", `python exited: ${code}`);
    });

    sendUpdate("READY");
  }
});
