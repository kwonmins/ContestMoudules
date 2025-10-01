/* node_helper.js ? 파이썬 stdout을 신뢰성 있게 파싱(-u), AC 이벤트/단계 전파(감소/후퇴 금지) */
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
    let target = 3;
    // 0=CLAP,1=HEAD TAP,2=HEAD TURN,3=DONE
    let phaseIdx = 0;
    let missionDone = false;

    const phaseNameToIdx = (name) => {
      const m = { "CLAP": 0, "HEAD TAP": 1, "HEAD TURN": 2, "DONE": 3 };
      return m[name] ?? null;
    };
    const inferPhase = () => {
      if (counts.CLAP < target) return 0;
      if (counts["HEAD TAP"] < target) return 1;
      if (counts["HEAD TURN"] < target) return 2;
      return 3;
    };
    const sendUpdate = (lastEvent = null) => {
      this.sendSocketNotification("AC_UPDATE", {
        counts, target, phase: phaseIdx, missionDone, lastEvent
      });
    };

    // 파이썬 unbuffered 실행(-u) → stdout 딜레이 제거
    try {
      this.proc = spawn(python, ["-u", resolved, ...args], { cwd: path.dirname(resolved) });
    } catch (e) {
      this.sendSocketNotification("AC_ERROR", { message: String(e) });
      return;
    }

    const handleJSON = (obj) => {
      if (typeof obj !== "object" || !obj) return false;

      if (obj.target) {
        const t = parseInt(obj.target, 10);
        if (Number.isFinite(t) && t > 0) target = t;
      }

      // {"type":"AC_EVT","event":"CLAP|HEAD_TAP|HEAD_TURN","count":n,...}
      if (obj.type === "AC_EVT" && obj.event) {
        const map = { CLAP: "CLAP", HEAD_TAP: "HEAD TAP", HEAD_TURN: "HEAD TURN" };
        const key = map[obj.event] || obj.event;
        if (counts.hasOwnProperty(key)) {
          const n = parseInt(obj.count, 10);
          if (Number.isFinite(n)) counts[key] = Math.max(counts[key], n); // 감소 금지
          phaseIdx = Math.max(phaseIdx, inferPhase()); // 후퇴 금지
          sendUpdate(key);
          return true;
        }
      }

      // {"type":"AC_CHALLENGE_START","phase":"CLAP|HEAD TAP|HEAD TURN", ...}
      if (obj.type === "AC_CHALLENGE_START" && obj.phase) {
        const idx = phaseNameToIdx(obj.phase);
        if (idx !== null) {
          phaseIdx = Math.max(phaseIdx, idx); // 후퇴 금지
          sendUpdate("CHALLENGE_START");      // 프론트는 이걸 받아 로컬 타이머 시작
          return true;
        }
      }

      // {"type":"AC_CHALLENGE_RESULT", ...} → 필요시 로그만
      if (obj.type === "AC_CHALLENGE_RESULT") {
        return true;
      }

      // {"type":"AC_SUMMARY",...} or {"ok":true,"saved":true,...}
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

      // 1) JSON 먼저
      try {
        const obj = JSON.parse(line);
        if (handleJSON(obj)) return;
      } catch (e) {}

      // 2) 레거시 패턴들
      // [CLAP] 2/3
      const m = line.match(/^\[(CLAP|HEAD TAP|HEAD TURN)\]\s*(\d+)\s*\/\s*(\d+)/);
      if (m) {
        const label = m[1];
        counts[label] = Math.max(counts[label] || 0, parseInt(m[2], 10) || 0);
        target = parseInt(m[3], 10) || target;
        phaseIdx = Math.max(phaseIdx, inferPhase());
        sendUpdate(label);
        return;
      }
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
