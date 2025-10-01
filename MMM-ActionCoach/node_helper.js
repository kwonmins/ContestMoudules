/* node_helper.js — MMM-ActionCoach
 * Python stdout JSON 라인 → 프론트 전달
 */
const NodeHelper = require("node_helper");
const { spawn } = require("child_process");
const path = require("path");

module.exports = NodeHelper.create({
  start() {
    this.proc = null;
    this.buffer = "";
    this.cfg = null;
    console.log("[MMM-ActionCoach] node_helper started");
  },

  stop() { this._killProc(); },

  socketNotificationReceived(notification, payload) {
    if (notification === "AC_START") {
      this.cfg = payload || {};
      this._spawnPython();
    } else if (notification === "AC_STOP") {
      this._killProc();
    }
  },

  _killProc() {
    if (this.proc) {
      try { this.proc.kill("SIGTERM"); } catch (_) {}
      this.proc = null;
    }
  },

  _spawnPython() {
    this._killProc();

    const python = this.cfg.python || "/usr/bin/python3";
    const scriptPath = this._resolveScript(this.cfg.scriptPath);
    const args = Array.isArray(this.cfg.args) ? this.cfg.args : [];

    const loginId = String(this.cfg.loginId || "").trim();
    if (!loginId) {
      this.sendSocketNotification("AC_LOG", "[node_helper] loginId empty — wait for USER_LOGIN");
      return;
    }

    const env = {
      ...process.env,
      LOGIN_ID: loginId,
      DB_HOST: this.cfg.dbHost || "211.110.140.202",
      DB_USER: this.cfg.dbUser || "cbnu2025",
      DB_PASS: this.cfg.dbPass || "cbnu2025@",
      DB_NAME: this.cfg.dbName || "cbnu2025",
      DB_CHARSET: this.cfg.dbCharset || "utf8mb4",
      DB_PORT: String(this.cfg.dbPort || 3306),
      PYTHONUNBUFFERED: "1"
    };

    const argv = ["-u", scriptPath, ...args];
    this.proc = spawn(python, argv, { env });
    this.buffer = "";

    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk) => {
      this.buffer += String(chunk);
      let idx;
      while ((idx = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        this._handleLine(line);
      }
    });

    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (d) => {
      this.sendSocketNotification("AC_LOG", `[stderr] ${String(d).trim()}`);
    });

    this.proc.on("close", (code) => {
      this.sendSocketNotification("AC_LOG", `python exited: ${code}`);
      this.proc = null;
    });
  },

  _resolveScript(p) {
    if (!p) return path.join(__dirname, "test.py");
    if (path.isAbsolute(p)) return p;
    return path.join(__dirname, p);
  },

  _safeJSON(line) { try { return JSON.parse(line); } catch { return null; } },
  _norm(s){ return String(s||"").toUpperCase().replace(/_/g," "); },

  _handleLine(line) {
    // JSON 라인 우선
    let obj = this._safeJSON(line);

    // JSON이 아니면 "NEXT STEP: XXX" 형태를 파싱
    if (!obj) {
      const m = /NEXT\s+STEP\s*:\s*([A-Z _]+)/i.exec(line);
      if (m) {
        const next = this._norm(m[1]);
        const map = { "CLAP":0, "HEAD TAP":1, "HEAD TURN":2 };
        const phase = map[next];
        const payload = { lastEvent: "AC_NEXT_STEP", phase };
        this.sendSocketNotification("AC_UPDATE", payload);
        return;
      }
      this.sendSocketNotification("AC_LOG", line);
      return;
    }

    const lastEvent = this._norm(obj.event || obj.type);

    // phase 정규화 (HEAD_TAP ↔ HEAD TAP)
    let phaseIdx;
    if (Number.isInteger(obj.phase)) {
      phaseIdx = obj.phase;
    } else if (typeof obj.phase === "string") {
      const m = { "CLAP":0, "HEAD TAP":1, "HEAD TURN":2, "DONE":3 };
      const key = this._norm(obj.phase);
      if (key in m) phaseIdx = m[key];
    }

    // counts 키들도 정규화해서 보냄
    let counts;
    if (obj.counts && typeof obj.counts === "object") {
      counts = {};
      for (const k of Object.keys(obj.counts)) counts[this._norm(k)] = obj.counts[k];
    }

    const payload = {
      lastEvent,
      phase: phaseIdx,
      count: Number.isFinite(obj.count) ? obj.count : undefined,
      counts,
      deadlineSec: Number.isFinite(obj.deadline_sec) ? obj.deadline_sec : undefined
    };

    this.sendSocketNotification("AC_UPDATE", payload);
  },
});
