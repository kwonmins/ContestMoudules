/* MMM-DailyDiary.js — 가운데 마이크/상태 UX (loginId 전달 추가) */
Module.register("MMM-DailyDiary", {
  defaults: {
    pythonPath: "/usr/bin/python3",
    scriptPath: null,
    recordSeconds: 15,
    audioDevice: "plughw:3,0",
    sampleRate: 16000,
    channels: 1,
    language: "ko-KR",

    dbHost: "211.110.140.202",
    dbUser: "cbnu2025",
    dbPass: "cbnu2025@",
    dbName: "cbnu2025",
    dbCharset: "utf8mb4",
    dbPort: 3306,

    // ▶ 페이지 전환(기존 유지)
    pageAfterDone: 2,

    // ▶ 로그인 ID 저장 키 (MMM-Login과 동일 키)
    storageKey: "MM_USER_ID",

    debug: true,
    showDebugLog: false
  },

  start() {
    this.logBuf = "";
    this.phase = "idle";
    this.statusText = "";
    this._switched = false;

    // 저장된 로그인 ID 로드
    this.loginId = null;
    try { this.loginId = localStorage.getItem(this.config.storageKey) || null; } catch(_) {}

    // 파이썬 실행(+ loginId 동봉)
    this.sendSocketNotification("DAILYDIARY_RUN", {
      ...this.config,
      loginId: this.loginId
    });
  },

  // 로그인 브로드캐스트 수신 시 최신 loginId 반영
  notificationReceived(n, payload) {
    if (n === "USER_LOGIN" && payload && payload.loginId) this.loginId = payload.loginId;
    if ((n === "USER_LOGGED_IN" || n === "MM_USER_CHANGED") && payload && payload.id) this.loginId = payload.id;
  },

  getStyles() { return [ this.file("MMM-DailyDiary.css") ]; },

  /* ===== STDOUT 파싱해서 단계 전환 ===== */
  socketNotificationReceived(noti, payload) {
    if (this.config.debug && (noti === "DAILYDIARY_STDOUT" || noti === "DAILYDIARY_STDERR" || noti === "DAILYDIARY_EXIT")) {
      console.log("[MMM-DailyDiary]", noti, payload);
    }
    if (noti === "DAILYDIARY_STDOUT") {
      const line = String(payload || "").trim();
      if (!line) return;

      if (line.includes("키워드 대기")) { this.phase = "listening"; this.statusText = "“오늘 미션”이라고 말하면 시작합니다"; }
      if (line.includes("핫워드 감지됨")) { this.phase = "recording"; this.statusText = "녹음중… 또박또박 말씀해 주세요"; }
      if (line.includes("이제 말씀하세요") || line.includes("녹음 중")) { this.phase = "recording"; this.statusText = "녹음중…"; }
      if (line.includes("녹음 완료")) { this.phase = "processing"; this.statusText = "처리중… 텍스트 변환 및 일기 생성"; }
      if (line.includes("음을 텍스트로 변환 중")) { this.phase = "processing"; this.statusText = "STT 처리중…"; }
      if (line.includes("일기를 생성 중")) { this.phase = "processing"; this.statusText = "일기 생성중…"; }
      if (line.includes("DB에 저장 중")) { this.phase = "processing"; this.statusText = "DB 저장중…"; }

      // 완료 신호 → 페이지 전환(기존 유지)
      if (!this._switched && line === "next") {
        this._switched = true;
        this.phase = "done";
        this.statusText = "완료";
        this.sendNotification("PAGE_CHANGED", this.config.pageAfterDone);
      }

      // JSON ok도 안전 전환
      try {
        const j = JSON.parse(line);
        if (j && j.ok && !this._switched) {
          this._switched = true;
          this.phase = "done";
          this.statusText = "완료";
          this.sendNotification("PAGE_CHANGED", this.config.pageAfterDone);
        }
      } catch (_) {}

      if (this.config.showDebugLog) this.logBuf += (line + "\n");
      this.updateDom();
    }

    if (noti === "DAILYDIARY_STDERR") {
      if (this.config.showDebugLog) this.logBuf += ("[ERR] " + String(payload || "") + "\n");
      this.updateDom();
    }
  },

  /* ===== 렌더링 ===== */
  getDom() {
    const wrap = document.createElement("div");
    wrap.className = "mmm-diary";

    const center = document.createElement("div");
    center.className = "center";

    const top = document.createElement("div");
    top.className = "hint";
    top.innerHTML = (this.phase === "idle" || this.phase === "listening")
      ? "오늘의 미션을 수행해보세요"
      : (this.phase === "recording" ? "말씀을 계속해주세요" : "잠시만 기다려주세요");
    center.appendChild(top);

    const mic = document.createElement("div");
    mic.className = "mic " + (
      this.phase === "recording" ? "recording" :
      this.phase === "processing" ? "processing" : "idle"
    );
    mic.innerHTML = `<i class="fa-solid fa-microphone"></i>`;
    center.appendChild(mic);

    const status = document.createElement("div");
    status.className = "status";
    status.textContent = this.statusText || (
      (this.phase === "idle" || this.phase === "listening")
        ? "“오늘 미션”이라고 말하면 시작합니다"
        : (this.phase === "recording" ? "녹음중…" : (this.phase === "processing" ? "처리중…" : ""))
    );
    center.appendChild(status);

    wrap.appendChild(center);

    if (this.config.showDebugLog && this.logBuf) {
      const pre = document.createElement("pre");
      pre.className = "log";
      pre.innerText = this.logBuf;
      wrap.appendChild(pre);
    }
    return wrap;
  }
});
