/* MMM-ActionCoach.js – 깜빡임 없는 타이머 + 실시간 카운트 갱신
   + 단계/카운트 회귀 방지 + lastEvent 폴백
   + CHALLENGE_START 수신 시 즉시 타이머 시작(파이썬: '첫 성공'에서 발행) */

Module.register("MMM-ActionCoach", {
  defaults: {
    title: "Action Coach",
    python: "/usr/bin/python3",
    scriptPath: null,
    args: ["--no-window", "--fps", "24", "--flip"],
    missionTarget: 3,
    showIcons: true,
    debug: false,
    gifs: {
      "CLAP": "gifs/clap.gif",
      "HEAD TAP": "gifs/headtap.gif",
      "HEAD TURN": "gifs/headturn.gif"
    }
  },

  start() {
    this.state = {
      counts: { CLAP: 0, "HEAD TAP": 0, "HEAD TURN": 0 },
      target: this.config.missionTarget,
      missionDone: false,
      lastEvent: null,
      phase: 0,
      phaseDurationMs: 15000,  // 프론트 기준(15s)
      phaseStartTs: null,
      phaseDeadlineTs: null,
      phaseRemainMs: null
    };

    this.refs = {
      timerFill: null, timerText: null,
      statusFill: null, statusText: null,
      gifImg: null,
      countVals: { CLAP: null, "HEAD TAP": null, "HEAD TURN": null }
    };

    this._timer = null;
    this._lastGifPhase = null;

    if (!this.config.scriptPath) {
      this.sendNotification("SHOW_ALERT", {
        type: "notification",
        title: "MMM-ActionCoach",
        message: "config.scriptPath 가 비어있습니다."
      });
      return;
    }

    this.sendSocketNotification("AC_START", {
      python: this.config.python,
      scriptPath: this.config.scriptPath,
      args: this.config.args,
      debug: this.config.debug
    });
  },

  getStyles() { return ["MMM-ActionCoach.css"]; },

  _phase() { return Number.isInteger(this.state.phase) ? this.state.phase : 0; },

  _completedSteps() {
    const t = this.state.target || 1;
    let d = 0;
    if (this.state.counts.CLAP >= t) d++;
    if (this.state.counts["HEAD TAP"] >= t) d++;
    if (this.state.counts["HEAD TURN"] >= t) d++;
    return d;
  },

  _progressPct() { return Math.max(0, Math.min(100, Math.round(100 * this._completedSteps() / 3))); },

  /* ===== 타이머 ===== */
  _startLocalTimer() {
    this._clearLocalTimer();
    const now = Date.now();
    const dur = this.state.phaseDurationMs || 15000;
    this.state.phaseStartTs = now;
    this.state.phaseDeadlineTs = now + dur;
    this.state.phaseRemainMs = dur;
    this._updateTimerUI();
    this._timer = setInterval(() => {
      const remain = Math.max(0, (this.state.phaseDeadlineTs || now) - Date.now());
      this.state.phaseRemainMs = remain;
      this._updateTimerUI();
      if (remain <= 0) this._clearLocalTimer();
    }, 100);
  },

  _clearLocalTimer() { if (this._timer) clearInterval(this._timer); this._timer = null; },

  _ensureTimerOnPhaseStart(prevPhase, newPhase, prevCounts, newCounts) {
    if (newPhase !== prevPhase) { this._startLocalTimer(); return; }
    const label = ["CLAP", "HEAD TAP", "HEAD TURN"][newPhase];
    if (!label) return;
    const before = (prevCounts?.[label] ?? 0);
    const after  = (newCounts?.[label] ?? 0);
    if (before === 0 && after > 0 && !this._timer) this._startLocalTimer();
  },

  _updateTimerUI() {
    const dur = this.state.phaseDurationMs || 15000;
    const remain = (typeof this.state.phaseRemainMs === "number")
      ? this.state.phaseRemainMs
      : (this.state.phaseDeadlineTs ? Math.max(0, this.state.phaseDeadlineTs - Date.now()) : dur);
    const pct = Math.max(0, Math.min(1, remain / dur));
    if (this.refs.timerFill) this.refs.timerFill.style.width = `${pct * 100}%`;
    if (this.refs.timerText) this.refs.timerText.textContent = `남은 시간: ${(remain / 1000).toFixed(1)}s`;
  },

  /* ===== UI helpers ===== */
  _makeCard(label, val, icon) {
    const card = document.createElement("div");
    card.className = "ac-card";

    const phase = this._phase();
    const order = { "CLAP": 0, "HEAD TAP": 1, "HEAD TURN": 2 }[label];
    if (order > phase) card.classList.add("dim");
    if (order === phase) card.classList.add("focus");

    if (this.config.showIcons) {
      const img = document.createElement("img");
      img.src = this.file(`icons/${icon}.svg`);
      img.className = "ac-icon";
      card.appendChild(img);
    }

    const t = document.createElement("div");
    t.className = "ac-text";

    const lbl = document.createElement("div");
    lbl.className = "ac-label";
    lbl.textContent = label;

    const cnt = document.createElement("div");
    cnt.className = "ac-count";
    const valSpan = document.createElement("span");
    valSpan.className = "ac-count-val";
    valSpan.textContent = String(val);
    const tgtSpan = document.createElement("span");
    tgtSpan.className = "ac-count-target";
    tgtSpan.textContent = String(this.state.target);

    cnt.appendChild(valSpan);
    cnt.appendChild(document.createTextNode("/"));
    cnt.appendChild(tgtSpan);

    t.appendChild(lbl);
    t.appendChild(cnt);
    card.appendChild(t);

    // 숫자 참조 저장 → 재렌더 없이 갱신
    this.refs.countVals[label] = valSpan;

    return card;
  },

  _currentGifPath() {
    const phase = this._phase();
    const map = this.config.gifs || {};
    const fallback = this.file("gifs/head.gif");
    if (phase === 0) return this.file(map["CLAP"] || fallback);
    if (phase === 1) return this.file(map["HEAD TAP"] || fallback);
    if (phase === 2) return this.file(map["HEAD TURN"] || fallback);
    return null;
  },

  _updateCountsUI() {
    for (const key of ["CLAP", "HEAD TAP", "HEAD TURN"]) {
      const el = this.refs.countVals[key];
      if (el) el.textContent = String(this.state.counts[key] || 0);
    }
    if (this.refs.statusFill) this.refs.statusFill.style.width = `${this._progressPct()}%`;
    if (this.refs.statusText) this.refs.statusText.textContent = `${this._completedSteps()}/3`;
  },

  getDom() {
    const root = document.createElement("div");
    root.className = "ac-wrap";

    const title = document.createElement("div");
    title.className = "ac-title";
    title.innerText = this.config.title || "Action Coach";
    root.appendChild(title);

    // 전체 진행 상태바
    const status = document.createElement("div");
    status.className = "ac-status";
    const sFill = document.createElement("div");
    sFill.className = "ac-status-fill";
    sFill.style.width = `${this._progressPct()}%`;
    const sText = document.createElement("div");
    sText.className = "ac-status-text";
    sText.textContent = `${this._completedSteps()}/3`;
    status.appendChild(sFill); status.appendChild(sText);
    root.appendChild(status);
    this.refs.statusFill = sFill; this.refs.statusText = sText;

    // 안내
    const phase = this._phase();
    const info = document.createElement("div");
    info.className = "ac-info";
    const stepText = ["박수치기","머리두드리기","머리흔들기","완료"][phase];
    info.innerHTML = `<div class="ac-info-title">오늘의 미션 (순서형)</div>
                      <div class="ac-info-sub">순서: 박수 → 머리두드리기 → 머리흔들기 · <b>현재 단계: ${stepText}</b></div>`;
    root.appendChild(info);

    // 가이드 GIF (phase 변경시에만 교체)
    const anim = document.createElement("div");
    anim.className = "ac-anim";
    const img = document.createElement("img");
    const wantGif = this._currentGifPath();
    if (this._lastGifPhase !== phase) { img.src = wantGif || ""; this._lastGifPhase = phase; }
    else { if (this.refs.gifImg?.src) img.src = this.refs.gifImg.src; else img.src = wantGif || ""; }
    anim.appendChild(img); root.appendChild(anim);
    this.refs.gifImg = img;

    // 15초 타이머
    if (phase < 3) {
      const timerWrap = document.createElement("div");
      timerWrap.className = "ac-timer-wrap";
      const track = document.createElement("div");
      track.className = "ac-timer-track";
      const fill = document.createElement("div");
      fill.className = "ac-timer-fill";
      track.appendChild(fill);
      const text = document.createElement("div");
      text.className = "ac-timer-text";
      text.textContent = "남은 시간: 15.0s";
      timerWrap.appendChild(track); timerWrap.appendChild(text);
      root.appendChild(timerWrap);
      this.refs.timerFill = fill; this.refs.timerText = text;
      this._updateTimerUI();
    } else {
      this.refs.timerFill = null; this.refs.timerText = null;
    }

    // 가로 카드
    const row = document.createElement("div");
    row.className = "ac-row";
    row.appendChild(this._makeCard("CLAP", this.state.counts.CLAP, "clap"));
    row.appendChild(this._makeCard("HEAD TAP", this.state.counts["HEAD TAP"], "headtap"));
    row.appendChild(this._makeCard("HEAD TURN", this.state.counts["HEAD TURN"], "headturn"));
    root.appendChild(row);

    // 응원 문구
    if (this.state.cheerMsg) {
      const cheer = document.createElement("div");
      cheer.className = "ac-cheer";
      cheer.innerText = this.state.cheerMsg;
      root.appendChild(cheer);
    }

    // 푸터
    const foot = document.createElement("div");
    foot.className = "ac-footer";
    foot.innerText = (phase < 3)
      ? `현재 해야 할 동작: ${["CLAP","HEAD TAP","HEAD TURN"][phase]}`
      : "✅ MISSION COMPLETE!";
    root.appendChild(foot);

    return root;
  },

  /* ===== 소켓 ===== */
  socketNotificationReceived(n, p) {
    if (n !== "AC_UPDATE") return;

    const prevPhase  = this._phase();
    const prevCounts = { ...this.state.counts };

    // target
    if (typeof p.target === "number" && p.target > 0) this.state.target = p.target;

    // phase (후퇴 금지)
    if (Number.isInteger(p.phase)) {
      this.state.phase = Math.max(this.state.phase ?? 0, Math.min(3, p.phase));
    }

    // counts (감소 금지 병합)
    const incoming = p.counts;
    if (incoming && typeof incoming === "object") {
      for (const key of ["CLAP","HEAD TAP","HEAD TURN"]) {
        const cur = this.state.counts[key] || 0;
        const inc = Number.isFinite(incoming[key]) ? incoming[key] : cur;
        if (inc > cur) this.state.counts[key] = inc; // 증가만 허용
      }
    }

    // lastEvent만 온 경우 낙관적 +1 (목표치까지만)
    if ((!incoming || Object.keys(incoming).length === 0) && p.lastEvent) {
      const map = { "CLAP":"CLAP", "HEAD TAP":"HEAD TAP", "HEAD_TAP":"HEAD TAP", "HEAD TURN":"HEAD TURN", "HEAD_TURN":"HEAD TURN" };
      const key = map[p.lastEvent];
      if (key && this.state.counts[key] < this.state.target) {
        this.state.counts[key] += 1;
      }
    }

    // counts 기준 phase 상향 보정(후퇴 금지)
    const t = this.state.target || 1;
    let inferred = 0;
    if (this.state.counts.CLAP >= t) inferred = 1;
    if (this.state.counts["HEAD TAP"] >= t) inferred = 2;
    if (this.state.counts["HEAD TURN"] >= t) inferred = 3;
    this.state.phase = Math.max(this.state.phase ?? 0, inferred);

    // 완료
    if (p.missionDone || this.state.phase >= 3) this.state.missionDone = true;

    // 응원 문구
    if (["CLAP","HEAD TAP","HEAD_TAP","HEAD TURN","HEAD_TURN"].includes(p.lastEvent)) {
      const norm = (p.lastEvent === "HEAD_TAP") ? "HEAD TAP"
                : (p.lastEvent === "HEAD_TURN") ? "HEAD TURN" : p.lastEvent;
      const cheers = {
        "CLAP": "힘찬 박수! 잘하고 있어요 👏",
        "HEAD TAP": "정확한 터치! 좋아요 ✨",
        "HEAD TURN": "목 운동 굿! 부드럽게 👍"
      };
      this.state.cheerMsg = cheers[norm] || "잘하고 있습니다! 오늘도 화이팅 💪";
      clearTimeout(this._cheerTimer);
      this._cheerTimer = setTimeout(() => { this.state.cheerMsg = null; }, 2000);
    }

    // 🔔 파이썬이 '첫 성공 시' 보내는 이벤트 → 즉시 로컬 타이머 시작
    if (p.lastEvent === "CHALLENGE_START") {
      this._startLocalTimer();
    }

    // 타이머 시작/리셋(페이즈/카운트 기준 안전망)
    const newPhase = this._phase();
    this._ensureTimerOnPhaseStart(prevPhase, newPhase, prevCounts, this.state.counts);

    // 완료 시 다음 페이지
    if (this.state.missionDone) {
      this._clearLocalTimer();
      this.sendNotification("PAGE_INCREMENT");
    }

    // 렌더링/미세 갱신
    const changed =
      newPhase !== prevPhase ||
      this.state.counts.CLAP !== prevCounts.CLAP ||
      this.state.counts["HEAD TAP"] !== prevCounts["HEAD TAP"] ||
      this.state.counts["HEAD TURN"] !== prevCounts["HEAD TURN"] ||
      this.state.missionDone !== false;

    if (changed) {
      this.updateDom(80);
      setTimeout(() => { this._updateTimerUI(); this._updateCountsUI(); }, 0);
    } else {
      this._updateCountsUI();
      this._updateTimerUI();
    }
  },

  suspend() { this._clearLocalTimer(); this.sendSocketNotification("AC_STOP"); },
  resume()  {
    if (!this.config.scriptPath) return;
    this.sendSocketNotification("AC_START", {
      python: this.config.python,
      scriptPath: this.config.scriptPath,
      args: this.config.args,
      debug: this.config.debug
    });
  }
});
