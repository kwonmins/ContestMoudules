/* node_helper.js for MMM-DailyDiary
 * - diary_voice.py 실행 + stdout/stderr 라인 중계
 */

const NodeHelper = require("node_helper");
const { spawn } = require("child_process");
const path = require("path");

module.exports = NodeHelper.create({
  start() {
    console.log("[MMM-DailyDiary] node_helper started");
    this.proc = null;
  },

  stop() {
    if (this.proc) {
      try { this.proc.kill(); } catch (e) {}
      this.proc = null;
    }
  },

  socketNotificationReceived(noti, payload) {
    if (noti === "DAILYDIARY_RUN") {
      this.runDiary(payload || {});
    }
  },

  runDiary(cfg) {
    const script = cfg.scriptPath && cfg.scriptPath.trim()
      ? cfg.scriptPath
      : path.join(__dirname, "diary_voice.py");

    const env = {
      ...process.env,
      AUDIO_DEVICE: cfg.audioDevice || "plughw:3,0",
      RECORD_SECONDS: String(cfg.recordSeconds || 15),
      AUDIO_RATE: String(cfg.sampleRate || 16000),
      AUDIO_CHANNELS: String(cfg.channels || 1),
      LANGUAGE: cfg.language || "ko-KR",

      DB_HOST: cfg.dbHost || "211.110.140.202",
      DB_USER: cfg.dbUser || "cbnu2025",
      DB_PASS: cfg.dbPass || "cbnu2025@",
      DB_NAME: cfg.dbName || "cbnu2025",
      DB_CHARSET: cfg.dbCharset || "utf8mb4",
      DB_PORT: String(cfg.dbPort || 3306),

      // ▶ 로그인 ID 환경변수로 전달
      LOGIN_ID: cfg.loginId || "",

      // 파이썬 출력 버퍼 제거
      PYTHONUNBUFFERED: "1"
    };

    const python = cfg.pythonPath || "python3";
    console.log("[MMM-DailyDiary] spawn", python, script, "LOGIN_ID=", env.LOGIN_ID || "(empty)");

    this.proc = spawn(python, [script], {
      cwd: path.dirname(script),
      env
    });

    const sendLines = (buf, channel) => {
      String(buf).split(/\r?\n/).forEach(line => {
        if (!line) return;
        this.sendSocketNotification(channel, line);
      });
    };

    this.proc.stdout.on("data", (d) => sendLines(d, "DAILYDIARY_STDOUT"));
    this.proc.stderr.on("data", (d) => {
      sendLines(d, "DAILYDIARY_STDERR");
      console.error("[MMM-DailyDiary][stderr]", String(d).trim());
    });

    this.proc.on("close", (code) => {
      this.sendSocketNotification("DAILYDIARY_EXIT", { code });
      console.log("[MMM-DailyDiary] python exited with", code);
      this.proc = null;
    });
  }
});
