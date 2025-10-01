/* MMM-Result: 결과 표시 + 결과 준비시각 기반 30초 카운트다운 → 다음 페이지 이동 */
Module.register("MMM-Result", {
  defaults: {
    storageKey: "MM_USER_ID",
    pollInterval: 5000,     // node_helper는 이제 1회만 실행하니 무시됨
    maxWidth: "900px",
    title: "AI 종합 건강리포트",
    openaiModel: "gpt-4o-mini",
    outputHTML: false,
    autoNextSeconds: 30
  },

  start() {
    this.state = { status: "pending", body: "", created_at: "", is_html: false, img_url: null };
    this._currentLoginId = null;
    this._autoTimer = null;
    this._remainSec = null;       // 남은 시간
    this._readyAt = null;         // ISO (node_helper가 준 result_ready_ts)

    this.sendSocketNotification("RESULT_INIT", Object.assign({}, this.config));
    this._watchLocalStorage();
  },

  _watchLocalStorage() {
    const check = () => {
      let id = null;
      try { id = window.localStorage.getItem(this.config.storageKey); } catch (_) {}
      if (!id) return;
      if (id !== this._currentLoginId) {
        this._currentLoginId = id;
        this.state = { status: "pending", body: "", img_url: null };
        const payload = Object.assign({}, this.config, { login_id: id });
        this.sendSocketNotification("RESULT_INIT", payload);
        this._clearAuto();
        this.updateDom(0);
      }
    };
    check();
    this._lsTimer = setInterval(check, 1000);
  },

  getDom() {
    const wrap = document.createElement("div");
    wrap.style.width = "100%";
    wrap.style.textAlign = "center";
    wrap.style.color = "#fff";

    const card = document.createElement("div");
    card.style.margin = "20px auto";
    card.style.maxWidth = this.config.maxWidth;
    card.style.background = "rgba(0,0,0,0.7)";
    card.style.borderRadius = "16px";
    card.style.padding = "18px";
    card.style.boxShadow = "0 10px 28px rgba(0,0,0,0.35)";
    wrap.appendChild(card);

    const title = document.createElement("div");
    title.style.fontSize = "20px";
    title.style.fontWeight = "800";
    title.style.marginBottom = "10px";
    title.innerText = this.config.title + (this.state.created_at ? ` · ${this.state.created_at}` : "");
    card.appendChild(title);

    if (this.state.status !== "done") {
      const p = document.createElement("div");
      p.style.opacity = "0.9";
      p.innerText = "리포트를 생성 중입니다…";
      card.appendChild(p);
      return wrap;
    }

    if (this.state.img_url) {
      const img = document.createElement("img");
      img.src = this.state.img_url;
      img.style.maxWidth = "100%";
      img.style.borderRadius = "12px";
      img.style.border = "1px solid rgba(255,255,255,0.15)";
      img.style.marginBottom = "12px";
      img.setAttribute("referrerpolicy", "no-referrer");
      img.crossOrigin = "anonymous";
      card.appendChild(img);
    }

    const body = document.createElement("div");
    body.style.textAlign = "left";
    body.style.lineHeight = "1.5";
    if (this.state.is_html) { body.innerHTML = this.state.body; }
    else { body.style.whiteSpace = "pre-wrap"; body.innerText = this.state.body || ""; }
    card.appendChild(body);

    // ✅ 카운트다운 표시
    if (this._remainSec !== null) {
      const countdown = document.createElement("div");
      countdown.style.marginTop = "12px";
      countdown.style.fontSize = "14px";
      countdown.style.color = "#ffec8a";
      countdown.innerText = `${this.config.autoNextSeconds}초 뒤 다음 화면으로 이동합니다… (${this._remainSec}s 남음)`;
      card.appendChild(countdown);
    }

    return wrap;
  },

  socketNotificationReceived(noti, payload) {
    if (noti !== "RESULT_DATA") return;

    if (!payload || payload.ok === false) {
      this.state = { status: "pending" };
      this._clearAuto();
      this.updateDom(0);
      return;
    }

    if (payload.status === "done") {
      this.state = Object.assign({}, payload, { status: "done" });
      // ✅ 결과 준비 시각 저장(존재 시)
      this._readyAt = payload.result_ready_ts || this._readyAt || new Date().toISOString();
      this._startAutoNextFromReadyTs();
    } else {
      this.state = { status: "pending" };
      this._clearAuto();
    }

    this.updateDom(0);

    // 다른 모듈 브로드캐스트(기존 유지)
    this.sendNotification("RESULT_DATA", payload);
  },

  /* ===== 30초 자동 페이지 이동 (result_ready_ts 기준) ===== */
  _startAutoNextFromReadyTs() {
    const total = this.config.autoNextSeconds || 30;

    // 이미 타이머 돌고 있으면 스킵
    if (this._autoTimer) return;

    // 경과 시간 계산
    let remain = total;
    if (this._readyAt) {
      const ready = Date.parse(this._readyAt);
      if (!Number.isNaN(ready)) {
        const elapsed = Math.floor((Date.now() - ready) / 1000);
        remain = Math.max(0, total - elapsed);
      }
    }

    // 남은 시간이 0이면 즉시 이동
    if (remain <= 0) {
      this._remainSec = null;
      this.updateDom(0);
      this.sendNotification("PAGE_INCREMENT");
      return;
    }

    // 카운트다운 시작
    this._remainSec = remain;
    this._autoTimer = setInterval(() => {
      this._remainSec -= 1;
      if (this._remainSec <= 0) {
        this._clearAuto();
        this._remainSec = null;
        this.updateDom(0);
        this.sendNotification("PAGE_INCREMENT");
      } else {
        this.updateDom(0);
      }
    }, 1000);
  },

  _clearAuto() {
    if (this._autoTimer) { clearInterval(this._autoTimer); this._autoTimer = null; }
    // _remainSec은 표시를 위해 유지/초기화는 호출처에서 결정
  }
});
